# Functions of the seven-day rehearsal (plan item E-2, part E2-a) that decide things: guards, schedule,
# resume after a reboot and verdicts. They read no service, database or network, so rehearsal.Tests.ps1
# can test them. Dot-source: . (Join-Path $PSScriptRoot 'lib.ps1')

Set-StrictMode -Version 2.0

$script:Ci = [Globalization.CultureInfo]::InvariantCulture

# Only these database names may be used. Deliberately not a parameter.
$script:AllowedDbPattern = '^ems_rehearsal(_[a-z0-9_]+)?$'
$script:FirstUnit = 10
$script:MinMeters = 10
$script:MaxMeters = 20

# ------------------------------------------------------------------- limits
# Pass limits. Owner answer 67 (24 December 2026, provisional) sets the four aims: no unexplained gap, no
# doubled reading, memory growth of at most 10 %, and energy equal to what the simulated meters produced.
# The other numbers are not owner decisions; see docs/ops/rehearsal.md for where each comes from.
# "Suggestion" = orchestrator suggestion, to be confirmed by the owner.
function Get-DefaultLimits {
    [ordered]@{
        GapLimitSeconds         = 90    # soak test 2a: at most 1.5 x the 60 s counter interval
        MaxDuplicates           = 0     # owner answer 67
        MemoryGrowthPct         = 10    # owner answer 67 (and soak test 2a F8a)
        EnergyToleranceWh       = 0     # owner answer 67: equal. The counters are whole Wh, so 0 is possible
        CommFailLimitSeconds    = 30    # suggestion: one meter off is noticed within this (a healthy system needed 22.6 s)
        LineDownLimitSeconds    = 300   # suggestion, for 12 meters: all meters silent raise "line down" within this. See docs/ops/rehearsal.md
        PowerCutLimitMinutes    = 30    # suggestion: a power cut lasts at most this long, from the last saved second to the resume
        DrillOverrunSeconds     = 180   # NEW: any other drill may last this much longer than planned
        MinSamplesPct           = 90    # NEW: with fewer of the expected samples, health is NOT CHECKED
        BufferDrainSeconds      = 600   # soak test 2a 6.3: buffer empty within 10 min of the database returning
        RecoverySeconds         = 180   # soak test 2a 6.5: healthy within 3 min
        MemoryWarmupMinutes     = 60    # soak test 2a F8a: compare with the value after 1 h of uptime
        MemoryMinLifetimeMinutes = 90   # soak test 2a F8a: only judge processes that lived longer
        MaxCounterResets        = 0     # soak test 2a: simulator counters persist, so no reset is expected
        MaxBadQualityRows       = 0     # soak test 2a 3b: no bad_value / config_error
        MaxDroppedBufferRows    = 0     # soak test 2a: no eviction
        SettleMinutes           = 30    # NEW: wait for the energy jobs before the final comparison
        EnergyTries             = 5     # NEW: the energy question at the end is asked this many times
        EnergyRetrySeconds      = 60    # NEW: with this long between the tries
        AlarmSlackSeconds       = 120   # suggestion: an alarm may be raised or cleared this long after the meters stop or answer again
        SampleHoleMinutes       = 5     # suggestion: a longer hole in the samples, outside the power drill, is NOT CHECKED
        ClosePairSeconds        = 5     # suggestion: readings closer than this, at different times, are named in a note
        SampleSeconds           = 60    # how often health and memory are recorded
        HandStepWaitMinutes     = 1440  # NEW: a hand step nobody confirms within this is skipped (NOT CHECKED), so a run cannot wait for ever
    }
}

function Merge-Limits {
    param([hashtable]$Override)
    $l = Get-DefaultLimits
    if ($Override) {
        foreach ($k in $Override.Keys) {
            if (-not $l.Contains($k)) { throw "unknown limit '$k' (known: $($l.Keys -join ', '))" }
            $l[$k] = [double]$Override[$k]
        }
    }
    return $l
}

# ------------------------------------------------------------- site config
# The collector config of a rehearsal. The guard compares the installed file with this text, so a file
# with any other meter, address or serial line is refused without having to interpret YAML.
function New-SiteConfigText {
    param(
        [Parameter(Mandatory = $true)][string]$InstallFolder,
        [Parameter(Mandatory = $true)][string]$Database,
        [string]$DbHost = '127.0.0.1',
        [int]$DbPort = 5432,
        [string]$DbUser = 'ems',
        [string]$DbPasswordFile,
        [int]$Meters = 12,
        [int]$SimPort = 5020,
        [int]$HealthPort = 9108
    )
    if (-not $DbPasswordFile) { $DbPasswordFile = Join-Path $InstallFolder 'secrets\db-password.txt' }
    $f = { param($p) "'" + ($p -replace '\\', '/' -replace "'", "''") + "'" }
    $lines = @(
        '# Rehearsal site: simulated meters on this PC only. Written by tools\rehearsal\rehearsal.ps1.',
        '# Do not edit: the rehearsal refuses to run with a changed file.',
        'site:',
        '  id: rehearsal-01',
        '  name: Rehearsal site',
        '  timezone: Asia/Karachi',
        'database:',
        "  host: $DbHost",
        "  port: $DbPort",
        "  name: $Database",
        "  user: $DbUser",
        "  password_file: $(& $f $DbPasswordFile)",
        '  sslmode: disable',
        "templates_dir: $(& $f (Join-Path $InstallFolder 'templates'))",
        'buffer:',
        "  path: $(& $f (Join-Path $InstallFolder 'data\buffer.db'))",
        'health:',
        "  listen: 127.0.0.1:$HealthPort",
        'logging:',
        '  level: info',
        "  file: $(& $f (Join-Path $InstallFolder 'logs\collector.log'))",
        'connections:',
        "  - {id: sim-gw1, type: modbus_tcp, host: 127.0.0.1, port: $SimPort}",
        'devices:'
    )
    for ($i = 0; $i -lt $Meters; $i++) {
        $u = $script:FirstUnit + $i
        $lines += "  - {id: mtr-$u, name: Simulated meter $u, connection: sim-gw1, unit_id: $u, template: schneider_pm5500}"
    }
    return ($lines -join "`r`n") + "`r`n"
}

function ConvertTo-ComparableText {
    param([string]$Text)
    if ($null -eq $Text) { return '' }
    $keep = $Text.TrimStart([char]0xFEFF) -split "`r?`n" | ForEach-Object { $_.TrimEnd() } |
        Where-Object { $_ -ne '' -and $_ -notmatch '^\s*#' }
    return (@($keep) -join "`n")
}

function Get-UnitIds {
    param([int]$Meters)
    return @($script:FirstUnit..($script:FirstUnit + $Meters - 1))
}

# ------------------------------------------------------------------- guards
# All checks before anything is started or written. Returns the list of reasons to refuse (empty = allowed).
#   -Mode  DryRun | Real | Simulated
function Get-GuardProblems {
    param(
        [Parameter(Mandatory = $true)][ValidateSet('DryRun', 'Real', 'Simulated')][string]$Mode,
        [Parameter(Mandatory = $true)][hashtable]$Settings,  # Database, Meters, Days, ApiPort, InstallFolder, DbHost, DbPort, DbUser, DbPasswordFile, SimPort, HealthPort
        [AllowNull()][string]$SiteYaml,
        [AllowNull()][string]$ApiEnv,
        [string]$ComputerName,
        [AllowNull()][string]$TypedName,
        [bool]$Elevated,
        [AllowNull()][string]$SimPortOwner,      # process name listening on the simulator port, $null when free
        [AllowNull()][string]$ControlPortOwner,  # the same for the simulator's control port
        [AllowNull()][string]$CollectorCommand,  # command line of the installed collector service
        [AllowNull()][string]$DbServiceProblem,  # from Get-DbServiceProblem
        [switch]$Resuming
    )
    $p = New-Object System.Collections.ArrayList
    $db = [string]$Settings.Database
    if ($db -eq 'ems_demo') { [void]$p.Add('the database ems_demo is never used for a rehearsal') }
    elseif ($db -cnotmatch $script:AllowedDbPattern) { [void]$p.Add("database '$db' is not on the allow list (ems_rehearsal or ems_rehearsal_<name>, lower case)") }
    if ($Settings.Meters -lt $script:MinMeters -or $Settings.Meters -gt $script:MaxMeters) { [void]$p.Add("meters must be $($script:MinMeters) to $($script:MaxMeters), not $($Settings.Meters)") }
    if ($Settings.Days -lt 2 -or $Settings.Days -gt 31) { [void]$p.Add("days must be 2 to 31 (drills repeat on different days), not $($Settings.Days)") }

    if (-not $SiteYaml) {
        [void]$p.Add('no collector config (config\site.yaml) was found in the install folder, so it cannot be shown that no real meter is configured')
    } else {
        $expected = New-SiteConfigText -InstallFolder $Settings.InstallFolder -Database $db -DbHost $Settings.DbHost -DbPort $Settings.DbPort `
            -DbUser $Settings.DbUser -DbPasswordFile $Settings.DbPasswordFile -Meters $Settings.Meters -SimPort $Settings.SimPort -HealthPort $Settings.HealthPort
        if ((ConvertTo-ComparableText $SiteYaml) -cne (ConvertTo-ComparableText $expected)) {
            [void]$p.Add('config\site.yaml is not the simulator-only rehearsal file for these settings (real meters may be configured). Write it with -WriteSiteConfig and install it.')
        }
    }

    if (-not $ApiEnv) { [void]$p.Add('config\api.env was not found, so the API database is unknown') }
    else {
        $url = [regex]::Match($ApiEnv, '(?m)^\s*DATABASE_URL\s*=\s*(\S+)').Groups[1].Value
        $apiDb = [regex]::Match($url, '^postgres(?:ql)?://[^/]+/([^?]+)').Groups[1].Value
        if ($apiDb -cne $db) { [void]$p.Add("the API (config\api.env) does not use database '$db'") }
        $portText = [regex]::Match($ApiEnv, '(?m)^\s*API_PORT\s*=\s*(\d+)').Groups[1].Value
        if (-not $portText) { $portText = '3000' }
        if ([int]$portText -ne [int]$Settings.ApiPort) { [void]$p.Add("the API port in config\api.env is $portText, not $($Settings.ApiPort)") }
    }

    # the run starts its own simulator and ends it; one that is already there is not ours to use or to stop
    foreach ($use in @(@($Settings.SimPort, $SimPortOwner), @($Settings.ControlPort, $ControlPortOwner))) {
        if ($use[1]) { [void]$p.Add("port $($use[0]) is already used by '$($use[1])'. Close that program (also a simulator left over from an earlier run); the run starts its own.") }
    }

    if ($Mode -eq 'Real') {
        if (-not $Resuming) {
            if (-not $TypedName) { [void]$p.Add("a real run needs -ConfirmComputerName with this PC's name") }
            elseif ($TypedName -ne $ComputerName) { [void]$p.Add("-ConfirmComputerName '$TypedName' is not this PC's name") }
        }
        if (-not $Elevated) { [void]$p.Add('a real run needs PowerShell opened as Administrator') }
        if (@('127.0.0.1', 'localhost') -notcontains [string]$Settings.DbHost) { [void]$p.Add("the database must be on this PC (-DbHost 127.0.0.1 or localhost), not '$($Settings.DbHost)'") }
        if ($DbServiceProblem) { [void]$p.Add($DbServiceProblem) }
        $wanted = (Join-Path $Settings.InstallFolder 'config\site.yaml')
        if (-not $CollectorCommand) { [void]$p.Add('the collector service is not installed') }
        elseif ($CollectorCommand.ToLower().IndexOf($wanted.ToLower()) -lt 0) { [void]$p.Add("the collector service does not use $wanted") }
    }
    return , @($p)
}

# What a run switches off. Printed before the run starts.
function Get-StopListText {
    param([string]$DbService, [switch]$Simulated)
    if ($Simulated) { return 'SIMULATED RUN: no Windows service is stopped or started.' }
    return "This run stops and starts again: the service QtechEmsCollector, the service QtechEmsApi and the database service $DbService (every database on this PC stops with it)."
}

# The command a person types to confirm a hand step. It works in any PowerShell window, in any folder.
function Get-ConfirmCommand {
    param([string]$ScriptPath, [string]$RunFolder)
    return "powershell -ExecutionPolicy Bypass -File `"$ScriptPath`" -ConfirmStep -RunFolder `"$RunFolder`""
}

# Readings and events that are there twice. Quality 2 rows are "no data" markers, not readings: the collector
# writes two of them a millisecond apart.
# The readings of counters and analog values in the run; "no data" markers (quality 2) are not readings.
function Get-RunReadings {
    param([string]$InRun)  # SQL condition on "time"
    return "SELECT tag_id, time FROM counter_reading WHERE $InRun AND quality <> 2 UNION ALL SELECT tag_id, time FROM sample WHERE $InRun AND quality <> 2"
}
# Doubled (provisional): two readings of the same meter and value name with the same time; an event twice.
function Get-DuplicateQuery {
    param([string]$InRun)
    return @"
SELECT (SELECT count(*) FROM (SELECT 1 FROM ($(Get-RunReadings $InRun)) r JOIN tag t ON t.id = r.tag_id GROUP BY t.device_id, t.key, r.time HAVING count(*) > 1) a)
     + (SELECT count(*) FROM (SELECT 1 FROM event WHERE $InRun GROUP BY device_id, kind, time HAVING count(*) > 1) c);
"@
}
# Readings of one value close together but not at the same time, each with the number of all of them.
function Get-ClosePairQuery {
    param([string]$InRun, [int]$Seconds)
    return @"
SELECT t.device_id, t.key, extract(epoch FROM p), extract(epoch FROM time - p), count(*) OVER () FROM (
  SELECT tag_id, time, lag(time) OVER (PARTITION BY tag_id ORDER BY time) AS p FROM ($(Get-RunReadings $InRun)) r) g
  JOIN tag t ON t.id = g.tag_id
 WHERE time > p AND time - p < interval '$Seconds seconds' ORDER BY p, t.device_id, t.key LIMIT 10000;
"@
}
function New-DuplicateCheck {
    # pairs: @(device, key, epoch, seconds, total). "Far from any drill": not between the start and the recovery of a
    # drill of that meter, widened by the gap limit. The count is only told, it changes no verdict.
    param([long]$Doubled, [AllowEmptyCollection()][object[]]$Pairs, [AllowEmptyCollection()][object[]]$Drills, [datetime]$EndUtc, $Limits)
    $c = Test-Count 'duplicates' 'No duplicate readings or events' $Doubled $Limits.MaxDuplicates
    $rows = @($Pairs | Where-Object { $_ })
    if ($rows.Count) {
        $inv = [Globalization.CultureInfo]::InvariantCulture
        $windows = Get-Windows -Drills $Drills -Kinds @('collector', 'api', 'database', 'network', 'meter', 'power', 'cable') -PadSeconds ([int]$Limits.GapLimitSeconds) -EndUtc $EndUtc
        $far = @(); $near = @()
        foreach ($r in $rows) {
            $at = ([datetime]::new(1970, 1, 1, 0, 0, 0, [DateTimeKind]::Utc)).AddTicks([long]([decimal]::Parse($r[2], $inv) * 10000000))
            $text = "$($r[0]) $($r[1]) at $(Format-Utc $at) ($([math]::Round([double]::Parse($r[3], $inv), 3).ToString($inv)) s)"
            if (Test-InWindows $at $at $windows ($r[0] -replace '^mtr-', '')) { $near += $text } else { $far += $text }
        }
        $total = [long]$rows[0][4]
        $of = if ($total -gt $rows.Count) { " of the first $($rows.Count)" } else { ' of them' }
        $named = @(@($far) + @($near) | Select-Object -First 5)
        $c.detail += ". Note, not a fail: $total pair(s) of readings less than $($Limits.ClosePairSeconds) s apart (two readings, not a doubled one), $($far.Count)$of far from any drill, for example $($named -join ', ')"
    }
    return $c
}

# Devices and connections found in the database that are not the simulated ones.
function Get-ForeignDevices {
    param([AllowEmptyCollection()][object[]]$Rows, [int]$Meters)  # rows: @(id, connection, unit_id)
    $ids = @{}
    foreach ($u in (Get-UnitIds $Meters)) { $ids["mtr-$u"] = "$u" }
    $bad = @()
    foreach ($r in @($Rows)) {
        if (-not $r) { continue }
        if (-not $ids.ContainsKey($r[0]) -or $r[1] -ne 'sim-gw1' -or $r[2] -ne $ids[$r[0]]) { $bad += $r[0] }
    }
    return , @($bad)
}

# ----------------------------------------------------------------- schedule
$script:AutoKinds = @('collector', 'api', 'database', 'network', 'meter')
$script:DrillMinutes = @{ collector = 10; api = 10; database = 30; network = 6; meter = 30; power = 5; cable = 5 }

# Every automatic drill twice, on two different days; the two hand drills once each. Offsets are minutes
# from the start. A "day" is MinutesPerDay long (1440 in a real run, a few minutes in a short test).
function New-Schedule {
    param([Parameter(Mandatory = $true)][int]$Days, [double]$MinutesPerDay = 1440, [int]$Meters = 12)
    if ($Days -lt 2) { throw 'days must be at least 2' }
    $slots = @()
    $n = $script:AutoKinds.Count * 2
    for ($i = 0; $i -lt $n; $i++) {
        $slots += , @{ Day = [int][math]::Floor($i * $Days / $n); Kind = $script:AutoKinds[$i % $script:AutoKinds.Count] }
    }
    $mid = [int][math]::Floor($Days / 2)
    $slots += , @{ Day = $mid; Kind = 'power' }
    $slots += , @{ Day = [math]::Min($Days - 1, $mid + 1); Kind = 'cable' }

    $out = @()
    $id = 0
    $meterNo = 0
    for ($d = 0; $d -lt $Days; $d++) {
        $today = @($slots | Where-Object { $_.Day -eq $d })
        if ($today.Count -eq 0) { continue }
        # A hand drill comes 2 hours into its day (a run started in the morning then asks in working hours), a
        # second one an hour later; the other drills of that day are spread over what is left of it.
        $hand = @($today | Where-Object { $_.Kind -eq 'power' -or $_.Kind -eq 'cable' })
        $others = @($today | Where-Object { $_.Kind -ne 'power' -and $_.Kind -ne 'cable' })
        $hour = $MinutesPerDay / 24
        $plan = @()
        $from = 0
        for ($h = 0; $h -lt $hand.Count; $h++) { $from = (2 + $h) * $hour; $plan += , @{ Kind = $hand[$h].Kind; At = $from; Room = $MinutesPerDay - $from } }
        $slotLen = ($MinutesPerDay - $from) / ($others.Count + 1)
        for ($k = 0; $k -lt $others.Count; $k++) { $plan += , @{ Kind = $others[$k].Kind; At = $from + ($k + 1) * $slotLen; Room = $slotLen } }
        foreach ($entry in $plan) {
            $kind = $entry.Kind
            $slotLen = $entry.Room
            $id++
            $unit = $null
            if ($kind -eq 'meter') { $unit = $script:FirstUnit + (($meterNo * 7 + 1) % $Meters); $meterNo++ }
            # [double]: with an int here PowerShell would round a short test's drill to 0 or 1 minute
            $minutes = [math]::Min([double]$script:DrillMinutes[$kind], $slotLen / 2)
            # a silent line is only reported after 3 failed cycles, so a short test needs this drill longer
            if ($kind -eq 'network') { $minutes = [math]::Max($minutes, [math]::Min(2.5, 0.9 * $slotLen)) }
            $out += [pscustomobject]@{
                id       = $id
                day      = $d + 1
                kind     = $kind
                unit     = $unit
                manual   = ($kind -eq 'power' -or $kind -eq 'cable')
                offsetMin   = [math]::Round($d * $MinutesPerDay + $entry.At, 3)
                durationMin = [math]::Round($minutes, 3)
                status   = 'pending'      # pending, active, waiting, recovering, done, skipped
                startedUtc  = $null
                restoredUtc = $null
                recoveredUtc = $null
                recovered   = $null
                restarts    = 0
                powerCut    = $null        # power drill only: did Windows record an unexpected shutdown
                note        = ''
            }
        }
    }
    return , $out
}

# One line of samples.csv. A missing value keeps its place, so the columns never shift.
function ConvertTo-SampleRow {
    param([object[]]$Values)
    return (@(foreach ($v in $Values) { if ($null -eq $v) { '' } else { [string]::Format($script:Ci, '{0}', $v) } }) -join ',')
}

function Get-DrillText {
    param($Drill)
    switch ($Drill.kind) {
        'collector' { 'collector service stopped' }
        'api'       { 'API service stopped' }
        'database'  { 'database service stopped' }
        'network'   { 'network to the meters lost (all simulated meters silent)' }
        'meter'     { "one meter off (mtr-$($Drill.unit))" }
        'power'     { 'power pulled out of the PC (by a person)' }
        'cable'     { 'network cable unplugged (by a person)' }
    }
}

# --------------------------------------------------------------------- time
function ConvertTo-Utc {
    param($Value)
    if ($null -eq $Value -or "$Value" -eq '') { return $null }
    if ($Value -is [datetime]) { return $Value.ToUniversalTime() }
    return [datetime]::Parse("$Value", $script:Ci, [Globalization.DateTimeStyles]::RoundtripKind).ToUniversalTime()
}
function Format-Utc { param([datetime]$Value) $Value.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ', $script:Ci) }

# ---------------------------------------------------------------- state file
# Writes a text file and waits until it is on the disk, so a power cut cannot leave it empty.
function Write-Flushed {
    param([Parameter(Mandatory = $true)][string]$File, [Parameter(Mandatory = $true)][string]$Text)
    $bytes = (New-Object Text.UTF8Encoding($false)).GetBytes($Text)
    $fs = New-Object IO.FileStream($File, [IO.FileMode]::Create, [IO.FileAccess]::Write, [IO.FileShare]::None)
    try { $fs.Write($bytes, 0, $bytes.Length); $fs.Flush($true) } finally { $fs.Dispose() }
}

# Written so that a power cut cannot lose it: flushed to the disk, and the copy before is kept beside it.
function Save-RunState {
    param([Parameter(Mandatory = $true)]$State, [Parameter(Mandatory = $true)][string]$File)
    $tmp = "$File.tmp"
    Write-Flushed $tmp ($State | ConvertTo-Json -Depth 6)
    for ($try = 1; ; $try++) {
        try {
            if ([IO.File]::Exists($File)) { [IO.File]::Replace($tmp, $File, "$File.bak") } else { [IO.File]::Move($tmp, $File) }
            return
        } catch {
            # a virus scanner can hold the file for a moment
            if ($try -ge 5) { throw }
            Start-Sleep -Milliseconds 200
        }
    }
}

function Read-RunState {
    param([Parameter(Mandatory = $true)][string]$File)
    foreach ($f in $File, "$File.bak") {
        $s = $null
        try { $s = Get-Content -LiteralPath $f -Raw -Encoding UTF8 -ErrorAction Stop | ConvertFrom-Json } catch { }
        if ($s -and $s.PSObject.Properties['finished']) {
            # put it back, so the next save does not keep the broken file as the copy before
            if ($f -ne $File) { Copy-Item -LiteralPath $f -Destination $File -Force }
            return $s
        }
    }
    throw "the state of the run cannot be read: $File (nor the copy beside it)"
}

# ------------------------------------------------------------------- resume
# Called once when a run continues after the PC restarted or the script window was closed.
# Changes the state in place and returns what has to be told or done.
function Resolve-Resume {
    param([Parameter(Mandatory = $true)]$State, [datetime]$NowUtc, [datetime]$BootUtc, [bool]$UnexpectedShutdown = $false)
    $messages = @()
    $restore = @()
    $last = ConvertTo-Utc $State.lastHeartbeatUtc
    $rebooted = ($null -ne $last -and $BootUtc -gt $last)
    $powerExplains = $false
    foreach ($d in @($State.drills)) {
        if ($d.status -eq 'waiting' -and $d.kind -eq 'power') {
            if ((ConvertTo-Utc $d.startedUtc) -lt $BootUtc) {
                $d.status = 'recovering'; $d.restoredUtc = Format-Utc $NowUtc
                # the outage began when the run last wrote its state, not when the instruction appeared
                if ($null -ne $last) { $d.startedUtc = Format-Utc $last }
                $d.note = 'the PC restarted while the drill was waiting'
                $d | Add-Member -NotePropertyName powerCut -NotePropertyValue $UnexpectedShutdown -Force
                $powerExplains = $true
                $messages += 'power drill: the restart of the PC was seen'
            }
        } elseif ($d.status -eq 'active' -or ($d.status -eq 'recovering' -and $d.kind -ne 'power')) {
            # A drill cut off in the middle proves nothing: restore, then run it once more.
            $restore += $d
            if ($d.restarts -lt 1) {
                $d.restarts = 1; $d.status = 'pending'; $d.startedUtc = $null; $d.restoredUtc = $null
                $d.note = 'interrupted once, run again'
                $messages += "drill $($d.id) ($($d.kind)) was interrupted and will run again"
            } else {
                $d.status = 'done'; $d.recovered = $false; $d.note = 'interrupted twice'
                $messages += "drill $($d.id) ($($d.kind)) was interrupted twice"
            }
        }
    }
    # the run is over once its end is written down: a restart after that spoils nothing
    $over = [bool]($State.PSObject.Properties['endUtc'] -and $State.endUtc)
    $before = @()
    if ($State.PSObject.Properties['resumes']) { $before = @($State.resumes | Where-Object { $_ }) }
    $away = 0; if ($null -ne $last) { $away = [int][math]::Round(($NowUtc - $last).TotalSeconds) }
    $State | Add-Member -NotePropertyName resumes -NotePropertyValue @($before + [pscustomobject]@{ utc = (Format-Utc $NowUtc); awaySeconds = $away; afterEnd = $over }) -Force
    if ($rebooted -and -not $powerExplains -and -not $over) {
        $State.unplannedRestarts = @($State.unplannedRestarts) + @(Format-Utc $BootUtc)
        $messages += 'the PC restarted without a power drill: recorded as an unplanned restart'
    }
    $State.lastHeartbeatUtc = Format-Utc $NowUtc
    return @{ Messages = @($messages); Restore = @($restore); Rebooted = $rebooted }
}

# ------------------------------------------------------- verdict functions
function New-Check {
    param([string]$Id, [string]$Name, [ValidateSet('PASS', 'FAIL', 'NOT CHECKED')][string]$Verdict, [string]$Detail = '')
    [pscustomobject]@{ id = $Id; name = $Name; verdict = $Verdict; detail = $Detail }
}

# Time ranges in which a meter is allowed to have no readings or a service to be down.
function Get-Windows {
    param([object[]]$Drills, [string[]]$Kinds, [int]$PadSeconds, [datetime]$EndUtc)
    $w = @()
    foreach ($d in @($Drills)) {
        # a hand drill nobody has done yet, or a skipped drill, excuses nothing
        if (-not $d -or $Kinds -notcontains $d.kind -or -not $d.startedUtc -or $d.status -eq 'waiting' -or $d.status -eq 'skipped') { continue }
        $from = (ConvertTo-Utc $d.startedUtc).AddSeconds(-$PadSeconds)
        $to = ConvertTo-Utc $d.recoveredUtc
        if ($null -eq $to) { $to = ConvertTo-Utc $d.restoredUtc }
        if ($null -eq $to) { $to = $EndUtc }
        $w += [pscustomobject]@{ from = $from; to = $to.AddSeconds($PadSeconds); unit = $(if ($d.kind -eq 'meter') { $d.unit } else { $null }) }
    }
    return , $w
}

function Test-InWindows {
    param([datetime]$FromUtc, [datetime]$ToUtc, [object[]]$Windows, $Unit)
    # windows that overlap count as one: a stretch may run through two drills that follow each other
    $end = $null
    foreach ($w in @($Windows | Where-Object { $_ -and ($null -eq $_.unit -or "$($_.unit)" -eq "$Unit") } | Sort-Object from)) {
        if ($null -eq $end -or $w.from -gt $end) {
            if ($w.from -gt $FromUtc) { continue }
            $end = $w.to
        } elseif ($w.to -gt $end) { $end = $w.to }
        if ($end -ge $ToUtc) { return $true }
    }
    return $false
}

# Gaps: {device, from, to}. PerDevice: {device, first, last}. Times are UTC datetimes.
function Test-Gaps {
    param([string]$Id = 'gaps', [string]$Name = 'No gaps in the readings outside the drills', [object[]]$Gaps, [object[]]$PerDevice, [object[]]$Drills, [int]$Meters, [datetime]$StartUtc, [datetime]$EndUtc, $Limits)
    $pad = [int]$Limits.GapLimitSeconds
    $windows = Get-Windows -Drills $Drills -Kinds @('collector', 'power', 'network', 'meter') -PadSeconds $pad -EndUtc $EndUtc
    $bad = @()
    foreach ($g in @($Gaps)) {
        if (-not $g) { continue }
        $unit = ($g.device -replace '^mtr-', '')
        if (-not (Test-InWindows $g.from $g.to $windows $unit)) {
            $bad += "$($g.device) $(Format-Utc $g.from) to $(Format-Utc $g.to)"
        }
    }
    # Missing altogether, or nothing at the start or the end.
    $seen = @{}
    foreach ($d in @($PerDevice)) { if ($d) { $seen[$d.device] = $d } }
    foreach ($u in (Get-UnitIds $Meters)) {
        $meter = "mtr-$u"
        if (-not $seen.ContainsKey($meter)) { $bad += "$meter has no readings"; continue }
        if (($seen[$meter].first - $StartUtc).TotalSeconds -gt 3 * $pad) { $bad += "$meter starts late: $(Format-Utc $seen[$meter].first)" }
        if (($EndUtc - $seen[$meter].last).TotalSeconds -gt 2 * $pad) { $bad += "$meter stopped reading at $(Format-Utc $seen[$meter].last)" }
    }
    if ($bad.Count) { return New-Check $Id $Name 'FAIL' (($bad | Select-Object -First 10) -join '; ') }
    return New-Check $Id $Name 'PASS' "limit $($Limits.GapLimitSeconds) s"
}

# The good readings of one value of every meter. InRun is an SQL condition on "time".
function Get-ReadingsQuery {
    param([ValidateSet('counter_reading', 'sample')][string]$Table, [string]$Key, [string]$InRun)
    $when = $InRun -replace '\btime\b', 'c.time'
    return "SELECT t.device_id, c.tag_id, c.time FROM $Table c JOIN tag t ON t.id = c.tag_id WHERE t.key = '$Key' AND c.quality = 0 AND $when"
}

function Test-Count {
    param([string]$Id, [string]$Name, [long]$Count, [long]$Max)
    New-Check $Id $Name $(if ($Count -le $Max) { 'PASS' } else { 'FAIL' }) "found $Count, allowed $Max"
}

# The energy comparison is exact because the simulated meters are held at zero load for a few minutes at both
# ends of the compared time: their counters stand still, so it does not matter in which second they were read.
$script:QuietMinutes = 3

# A moment at which the counters are written down. A real run uses whole hours (the API adds up whole hours);
# a short test uses the start and the end of the run. -Hold keeps the meters still afterwards.
function New-EnergyMark {
    param([datetime]$NowUtc, [bool]$Short, [switch]$Hold)
    $q = $script:QuietMinutes
    if ($Short) { $from = $NowUtc; $at = $NowUtc.AddMinutes($q); $until = $at }
    else {
        $t = $NowUtc.AddMinutes($q)
        $at = (New-Object DateTime($t.Year, $t.Month, $t.Day, $t.Hour, 0, 0, [DateTimeKind]::Utc)).AddHours(1)
        $from = $at.AddMinutes(-$q); $until = $at.AddMinutes($q)
    }
    [pscustomobject]@{ quietFrom = (Format-Utc $from); at = (Format-Utc $at); until = (Format-Utc $until); hold = [bool]$Hold; wh = $null; done = $false }
}

# The simulator's status reply as unit -> Wh.
function ConvertFrom-SimStatus {
    param([string]$Reply)
    $v = @{}
    foreach ($m in [regex]::Matches($Reply, 'unit (\d+) .*?e_act_del=(\d+) Wh')) { $v["$($m.Groups[1].Value)"] = [long]$m.Groups[2].Value }
    return $v
}

# From, To: the counters at the two marks (unit -> Wh). Api: device -> kWh. Returns the check and one row per meter.
function Test-Energy {
    param($From, $To, [hashtable]$Api, [int]$Meters, $Limits)
    $name = "Energy from the API equals what the simulators counted"
    $rows = @(); $bad = @(); $unknown = @(); $worst = 0.0
    foreach ($u in (Get-UnitIds $Meters)) {
        $id = "mtr-$u"
        $a = $null; $b = $null
        if ($From) { $a = $From."$u" }
        if ($To) { $b = $To."$u" }
        if ($null -eq $a -or $null -eq $b) { $unknown += "$id (simulator counter not written down)"; continue }
        $sim = [double]$b - [double]$a
        $got = $null
        if ($Api.ContainsKey($id) -and $null -ne $Api[$id]) { $got = [math]::Round([double]$Api[$id] * 1000, 3) }
        $diff = $null
        if ($null -ne $got) { $diff = [math]::Round($got - $sim, 3) }
        $rows += [pscustomobject]@{ device = $id; simulatorWh = $sim; apiWh = $got; differenceWh = $diff }
        if ($sim -lt 0) { $bad += "$id the simulator counter went back (it was reset)"; continue }
        if ($sim -eq 0) { $unknown += "$id (simulator counter did not move)"; continue }
        if ($null -eq $got) { $bad += "$id the API reports no energy"; continue }
        if ([math]::Abs($diff) -gt $worst) { $worst = [math]::Abs($diff) }
        if ([math]::Abs($diff) -gt $Limits.EnergyToleranceWh) { $bad += "$id differs by $diff Wh" }
    }
    $check = if ($bad.Count) { New-Check 'energy' $name 'FAIL' (($bad | Select-Object -First 20) -join '; ') }
    elseif ($unknown.Count) { New-Check 'energy' $name 'NOT CHECKED' (($unknown | Select-Object -First 20) -join '; ') }
    else { New-Check 'energy' $name 'PASS' "largest difference $worst Wh, allowed $($Limits.EnergyToleranceWh) Wh" }
    return @{ Check = $check; Rows = @($rows) }
}

# Lifetimes: samples {utc, start (process id/start), bytes}.
function Test-Memory {
    param([string]$Id, [string]$Name, [object[]]$Samples, $Limits)
    $judged = 0; $bad = @()
    foreach ($g in @(@($Samples) | Where-Object { $_ -and $null -ne $_.bytes } | Group-Object start)) {
        $s = @($g.Group | Sort-Object utc)
        $first = $s[0].utc
        if (($s[-1].utc - $first).TotalMinutes -lt $Limits.MemoryMinLifetimeMinutes) { continue }
        $base = @($s | Where-Object { ($_.utc - $first).TotalMinutes -ge $Limits.MemoryWarmupMinutes }) | Select-Object -First 1
        if (-not $base) { continue }
        # average of the last five samples, so one busy moment does not decide
        $tail = @($s | Select-Object -Last 5 | ForEach-Object { [double]$_.bytes })
        $end = ($tail | Measure-Object -Average).Average
        $growth = 100.0 * ($end / [double]$base.bytes - 1)
        $judged++
        if ($growth -gt $Limits.MemoryGrowthPct) { $bad += ('grew {0:F1} % ({1:F0} to {2:F0} MB)' -f $growth, ($base.bytes / 1MB), ($end / 1MB)) }
    }
    if ($bad.Count) { return New-Check $Id $Name 'FAIL' ($bad -join '; ') }
    if ($judged -eq 0) { return New-Check $Id $Name 'NOT CHECKED' "no process ran long enough ($($Limits.MemoryMinLifetimeMinutes) min)" }
    return New-Check $Id $Name 'PASS' "$judged process lifetime(s), growth limit $($Limits.MemoryGrowthPct) %"
}

# Samples {utc, ok}: not ok is allowed only inside the windows of the drills that take the service down.
function Test-Health {
    param([string]$Id, [string]$Name, [object[]]$Samples, [object[]]$Drills, [string[]]$Kinds, [datetime]$EndUtc, $Limits, $StartUtc)
    if (-not @($Samples | Where-Object { $_ }).Count) { return New-Check $Id $Name 'NOT CHECKED' 'no samples' }
    $windows = Get-Windows -Drills $Drills -Kinds $Kinds -PadSeconds ([int]$Limits.SampleSeconds) -EndUtc $EndUtc
    $bad = @($Samples | Where-Object { $_ -and -not $_.ok -and -not (Test-InWindows $_.utc $_.utc $windows $null) })
    if ($bad.Count) { return New-Check $Id $Name 'FAIL' "$($bad.Count) bad sample(s) outside drills, first at $(Format-Utc $bad[0].utc)" }
    if ($StartUtc) {
        $expected = [math]::Floor(($EndUtc - $StartUtc).TotalSeconds / $Limits.SampleSeconds)
        if (@($Samples).Count -lt $expected * $Limits.MinSamplesPct / 100) {
            return New-Check $Id $Name 'NOT CHECKED' "only $(@($Samples).Count) of $expected expected samples were recorded"
        }
    }
    return New-Check $Id $Name 'PASS' "$(@($Samples).Count) samples"
}

# samples.csv after a power cut can hold a block of zeros or half a row. A row that is not a whole sample is
# skipped and counted; the checks judge what is missing.
function Read-Samples {
    param([Parameter(Mandatory = $true)][string]$File)
    $samples = @(); $skipped = 0
    $number = '-?\d+(\.\d+)?([eE][+-]?\d+)?'
    $row = "^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z,[01],($number)?,($number)?,($number)?,($number)?,($number)?,($number)?,[01],(\d+)?,(\d+)?,\d*(,\d*)?$"
    foreach ($line in @(Get-Content -LiteralPath $File)) {
        # Length, not -eq '': PowerShell calls a line of zero bytes equal to an empty one
        if ($line.Length -eq 0 -or $line.StartsWith('utc,', [StringComparison]::Ordinal)) { continue }
        if ($line -cnotmatch $row) { $skipped++; continue }
        $f = $line.Split(',')
        try { $utc = ConvertTo-Utc $f[0] } catch { $skipped++; continue }
        $samples += [pscustomobject]@{ utc = $utc; up = ($f[1] -eq '1'); start = $f[2]; rss = $f[3]; buffer = $f[5]; dropped = $f[6]; api = ($f[8] -eq '1'); apipid = $f[9]; apirss = $f[10]; diskfree = $(if ($f.Count -gt 12) { $f[12] } else { '' }) }
    }
    return @{ Samples = @($samples); Skipped = $skipped }
}

# The timed jobs that db\migrations of this version create, as "job" or "job on table or view". A test compares
# this list with the migrations, so a migration that adds or removes a job turns it red.
function Get-ExpectedJobs {
    'ems_energy_recent_job', 'ems_energy_backfill_job', 'ems_late_data_job', 'ems_shift_recount_job'
    foreach ($view in 'sample_1h', 'sample_1d', 'energy_1h', 'energy_1d') { "policy_refresh_continuous_aggregate on $view" }
    foreach ($table in 'sample', 'sample_1m', 'counter_reading', 'energy_1m') { "policy_compression on $table" }
    foreach ($table in 'sample', 'sample_1m') { "policy_retention on $table" }
}

# The timed jobs of the database (energy figures, roll-ups, clean-up). They have to run by themselves: a job
# somebody starts by hand is not recorded. Jobs: {id, name, table, intervalSeconds, scheduled, status, lastSuccessUtc}.
function Test-Jobs {
    param([AllowEmptyCollection()][object[]]$Jobs, [datetime]$StartUtc, [datetime]$NowUtc)
    $title = 'The database ran its timed jobs by itself'
    $bad = @(); $seen = @(); $judged = 0
    $keyOf = { param($j) if ($j.table) { "$($j.name) on $($j.table)" } else { "$($j.name)" } }
    $present = @($Jobs | Where-Object { $_ } | ForEach-Object { & $keyOf $_ })
    foreach ($n in Get-ExpectedJobs) {
        if ($present -notcontains $n) { $bad += "$n is missing" }
    }
    foreach ($j in @($Jobs)) {
        if (-not $j) { continue }
        $key = & $keyOf $j
        $who = "$key (job $($j.id))"
        $when = if ($j.lastSuccessUtc) { Format-Utc $j.lastSuccessUtc } else { 'never' }
        # a job that runs less often than the run is long need not have run
        $due = $j.intervalSeconds -lt ($NowUtc - $StartUtc).TotalSeconds
        $seen += if (-not $due -and -not $j.lastSuccessUtc) { "$key not due in this run" } else { "$key last ran $when$(if ($j.status) { " ($($j.status))" })" }
        if (-not $j.scheduled) { $bad += "$who is switched off"; continue }
        if ($j.status -eq 'Failed') { $bad += "$who failed on its last run"; continue }
        if (-not $due) { continue }
        $judged++
        if (-not $j.lastSuccessUtc -or $j.lastSuccessUtc -lt $StartUtc) { $bad += "$who never ran during the run" }
        elseif (($NowUtc - $j.lastSuccessUtc).TotalSeconds -gt [math]::Max(3600, 2 * $j.intervalSeconds)) { $bad += "$who has not run since $when" }
    }
    if ($bad.Count) { return New-Check 'jobs' $title 'FAIL' ($bad -join '; ') }
    if (-not $judged) { return New-Check 'jobs' $title 'NOT CHECKED' 'no timed job was due in a run this short' }
    return New-Check 'jobs' $title 'PASS' ($seen -join '; ')
}

# How the timed jobs of a database differ from those of this version. Present: "job" or "job on table".
function Get-JobDifference {
    param([AllowEmptyCollection()][string[]]$Present)
    $expected = @(Get-ExpectedJobs)
    foreach ($n in $expected) { if ($Present -notcontains $n) { "$n is missing" } }
    foreach ($n in @($Present)) { if ($n -and $expected -notcontains $n) { "$n is not expected" } }
}

# Stopping the database service stops every database of that server, so there may be no other one on it.
function Get-OtherDatabaseProblem {
    param([string[]]$Names, [string]$Database)  # databases of the server without the templates
    $other = @($Names | Where-Object { $_ -and $_ -cne $Database -and $_ -cne 'postgres' })
    if ($other.Count) { return "the database server also holds $($other -join ', '). The rehearsal stops the whole server, so use a PC whose server holds only $Database." }
}

# The rehearsal stops the service -DbService, so it must be the server behind -DbPort: the process that listens
# there has that service's process among its parents. Only reads. ParentOf: process id -> parent's id.
function Get-DbServiceProblem {
    param([string]$Name, [int]$Port, [int]$ServiceProcessId, [AllowEmptyCollection()][int[]]$ListenerIds, [scriptblock]$ParentOf)
    if (-not $ServiceProcessId) { return "there is no running Windows service '$Name' (give the database server's service with -DbService)" }
    if (-not @($ListenerIds).Count) { return "nothing listens on port $Port, so it cannot be shown that '$Name' is the database server there" }
    $other = $false
    foreach ($listener in $ListenerIds) {
        $id = $listener
        for ($i = 0; $i -lt 8 -and $id -and $id -ne $ServiceProcessId; $i++) { $id = [int](& $ParentOf $id) }
        if ($id -ne $ServiceProcessId) { $other = $true }
    }
    if (-not $other) { return }
    return "the service '$Name' is not the database server on port $Port. The rehearsal stops that service, so -DbService and -DbPort must be the same server."
}

# What -Resume asks again before it may stop a service: only in a real run that has not ended, and only once the
# database answers (tried up to Tries times; then the error is passed on). Names: the databases of the server.
function Get-ResumeServerProblem {
    param([string]$Mode, [bool]$Ended, [string]$Database, [scriptblock]$Names, [scriptblock]$ServiceProblem, [int]$Tries, [double]$WaitSeconds, [scriptblock]$OnWait)
    if ($Mode -ne 'Real' -or $Ended) { return }
    if ($OnWait) { & $OnWait 0 }
    $found = @(Invoke-Retry -Action $Names -Tries $Tries -WaitSeconds $WaitSeconds -OnError $OnWait)
    $other = Get-OtherDatabaseProblem $found $Database
    if ($other) { return $other }
    return (& $ServiceProblem)
}

# Runs Action until it does not throw, at most Tries times.
function Invoke-Retry {
    param([scriptblock]$Action, [int]$Tries, [double]$WaitSeconds, [scriptblock]$OnError)
    for ($try = 1; ; $try++) {
        try { return & $Action }
        catch {
            if ($try -ge $Tries) { throw }
            if ($OnError) { & $OnError $try $_ }
            Start-Sleep -Seconds $WaitSeconds
        }
    }
}

# The id the API stores for one of its built-in alarm rules (apps\api\src\alarms\engine-map.ts).
function Get-SystemRuleUuid {
    param([string]$RuleId)
    $sha = [Security.Cryptography.SHA1]::Create()
    try { $h = $sha.ComputeHash([Text.Encoding]::UTF8.GetBytes("qtech-ems:alarm-rule:$RuleId")) } finally { $sha.Dispose() }
    $h[6] = ($h[6] -band 0x0f) -bor 0x50
    $h[8] = ($h[8] -band 0x3f) -bor 0x80
    $x = -join @($h[0..15] | ForEach-Object { $_.ToString('x2') })
    return "$($x.Substring(0, 8))-$($x.Substring(8, 4))-$($x.Substring(12, 4))-$($x.Substring(16, 4))-$($x.Substring(20, 12))"
}

# The alarm a meter drill or the network drill must leave behind. Alarms: {ruleId, kind, device, startedUtc,
# clearedUtc}; $null when they could not be read. Nothing for the other drills.
function Test-DrillAlarm {
    param($Drill, [AllowNull()][AllowEmptyCollection()][object[]]$Alarms, $Limits)
    if ($Drill.kind -ne 'meter' -and $Drill.kind -ne 'network') { return }
    $id = "alarm-$($Drill.id)"
    $what = if ($Drill.kind -eq 'meter') { "`"communication lost`" alarm for mtr-$($Drill.unit)" } else { '"line down" alarm' }
    $name = "Drill $($Drill.id), day $($Drill.day): $what raised and cleared"
    if ($Drill.status -ne 'done' -or -not $Drill.restoredUtc -or -not $Drill.recoveredUtc) { return New-Check $id $name 'NOT CHECKED' 'the drill did not run to its end' }
    if ($null -eq $Alarms) { return New-Check $id $name 'NOT CHECKED' 'the alarms could not be read' }
    $slack = $Limits.AlarmSlackSeconds
    $from = ConvertTo-Utc $Drill.startedUtc
    $back = ConvertTo-Utc $Drill.restoredUtc
    $notice = [int]$(if ($Drill.kind -eq 'meter') { $Limits.CommFailLimitSeconds } else { $Limits.LineDownLimitSeconds }) + [int]$slack
    $until = (ConvertTo-Utc $Drill.recoveredUtc).AddSeconds($slack)
    # "Communication lost" comes from whichever rule of that kind is in force: the built-in one, or the
    # "Communication loss" rule in the database, which replaces it.
    $line = Get-SystemRuleUuid 'sys.line_down'
    $rows = @($Alarms | Where-Object { $_ -and $(if ($Drill.kind -eq 'meter') { $_.kind -eq 'comm_loss' -and $_.device -eq "mtr-$($Drill.unit)" } else { $_.ruleId -eq $line }) -and $_.startedUtc -ge $from -and $_.startedUtc -le $back.AddSeconds($slack) })
    if (-not $rows.Count) {
        if ($Drill.kind -eq 'network' -and ($back - $from).TotalSeconds -lt $Limits.LineDownLimitSeconds) {
            return New-Check $id $name 'NOT CHECKED' 'the meters were silent for less than the "line down" limit'
        }
        return New-Check $id $name 'FAIL' 'no alarm was raised'
    }
    if ($rows.Count -gt 1) { return New-Check $id $name 'FAIL' "$($rows.Count) alarms instead of one" }
    # provisional: raised within the notice limit of the drill plus the slack, and while the meters were silent
    $raised = $rows[0].startedUtc
    if (($raised - $from).TotalSeconds -gt $notice) { return New-Check $id $name 'FAIL' "the alarm was raised only at $(Format-Utc $raised), more than $notice s after the meters stopped answering" }
    if ($raised -gt $back) { return New-Check $id $name 'FAIL' "the alarm was raised at $(Format-Utc $raised), after the meters were answering again" }
    $cleared = $rows[0].clearedUtc
    if ($null -eq $cleared) { return New-Check $id $name 'FAIL' 'the alarm was never cleared' }
    if ($cleared -lt $back) { return New-Check $id $name 'FAIL' "the alarm was cleared at $(Format-Utc $cleared), while the meters were still silent" }
    if ($cleared -gt $until) { return New-Check $id $name 'FAIL' "the alarm was cleared only at $(Format-Utc $cleared)" }
    return New-Check $id $name 'PASS' "raised $(Format-Utc $rows[0].startedUtc), cleared $(Format-Utc $cleared)"
}

# The API's process id may change once per drill that stops it (or the PC), and once more if such a drill was
# interrupted and run again. Samples: {utc, apipid}.
function Test-ApiRestarts {
    param([object[]]$Samples, [object[]]$Drills)
    $name = 'No restart of the API that no drill asked for'
    $seen = @(@($Samples) | Where-Object { $_ -and $_.apipid } | ForEach-Object { $_.apipid } | Select-Object -Unique).Count
    if (-not $seen) { return New-Check 'api-restarts' $name 'NOT CHECKED' 'the API process was never seen' }
    $allowed = 1
    foreach ($d in @($Drills)) {
        if (-not $d -or ($d.kind -ne 'api' -and $d.kind -ne 'power')) { continue }
        if ($d.startedUtc) { $allowed++ }
        if ($d.PSObject.Properties['restarts']) { $allowed += [int]$d.restarts }
    }
    New-Check 'api-restarts' $name $(if ($seen -le $allowed) { 'PASS' } else { 'FAIL' }) "API processes $seen (at most $allowed)"
}

# Stretches without samples: nothing is known about them. Only the power drill explains one.
function Test-SampleHoles {
    param([object[]]$Samples, [object[]]$Drills, [datetime]$StartUtc, [datetime]$EndUtc, $Limits)
    $name = 'Health and memory were recorded all the time'
    $windows = Get-Windows -Drills $Drills -Kinds @('power') -PadSeconds ([int](2 * $Limits.SampleSeconds)) -EndUtc $EndUtc
    $times = @($StartUtc) + @(@($Samples) | Where-Object { $_ } | ForEach-Object { $_.utc } | Sort-Object) + @($EndUtc)
    $bad = @()
    for ($i = 1; $i -lt $times.Count; $i++) {
        $minutes = ($times[$i] - $times[$i - 1]).TotalMinutes
        if ($minutes -gt $Limits.SampleHoleMinutes -and -not (Test-InWindows $times[$i - 1] $times[$i] $windows $null)) {
            $bad += "$([int]$minutes) min from $(Format-Utc $times[$i - 1])"
        }
    }
    if ($bad.Count) { return New-Check 'holes' $name 'NOT CHECKED' "no samples for $($bad -join '; ')" }
    return New-Check 'holes' $name 'PASS' "no hole over $($Limits.SampleHoleMinutes) min"
}

# How fast the disk of the install folder fills. Samples: {utc, diskfree (MB)}.
function Get-DiskText {
    param([AllowEmptyCollection()][object[]]$Samples)
    $s = @(@($Samples) | Where-Object { $_ -and $_.diskfree } | Sort-Object utc)
    if (-not $s.Count) { return 'Free disk space was not recorded.' }
    $first = [double]$s[0].diskfree; $last = [double]$s[-1].diskfree
    $days = ($s[-1].utc - $s[0].utc).TotalDays
    $text = [string]::Format($script:Ci, 'Free disk space: {0:0} MB at the start, {1:0} MB at the end', $first, $last)
    if ($days -ge 1.0 / 24) { $text += [string]::Format($script:Ci, '; used up {0:0} MB per day', ($first - $last) / $days) }
    return "$text."
}

# The most rows the collector held in its buffer while this drill ran. Samples: {utc, buffer}.
function Get-DrillBufferRows {
    param($Drill, [object[]]$Samples)
    $from = ConvertTo-Utc $Drill.startedUtc
    $to = ConvertTo-Utc $Drill.recoveredUtc
    if ($null -eq $from -or $null -eq $to) { return 0 }
    $max = 0
    foreach ($s in @($Samples)) {
        if ($s -and $s.buffer -and $s.utc -ge $from -and $s.utc -le $to -and [double]$s.buffer -gt $max) { $max = [long][double]$s.buffer }
    }
    return $max
}

# Events: {utc, device, kind}.
function Test-DrillResult {
    param($Drill, [object[]]$Events, [long]$MaxBufferRows, $Limits)
    $name = "Drill $($Drill.id), day $($Drill.day): $(Get-DrillText $Drill)"
    $id = "drill-$($Drill.id)"
    if ($Drill.status -eq 'skipped') { return New-Check $id $name 'NOT CHECKED' $Drill.note }
    if ($Drill.status -ne 'done') { return New-Check $id $name 'NOT CHECKED' "not finished ($($Drill.status)) $($Drill.note)".Trim() }
    if (-not $Drill.recovered) { return New-Check $id $name 'FAIL' "did not recover in time. $($Drill.note)".Trim() }
    # an outage that lasted much longer than planned is not excused, whatever made it last
    $max = $null
    if ($Drill.kind -eq 'power') { $max = 60 * $Limits.PowerCutLimitMinutes }
    elseif ($Drill.PSObject.Properties['durationMin']) { $max = 60 * $Drill.durationMin + $Limits.DrillOverrunSeconds }
    if ($null -ne $max -and $Drill.PSObject.Properties['restoredUtc'] -and $Drill.restoredUtc) {
        $lasted = ((ConvertTo-Utc $Drill.restoredUtc) - (ConvertTo-Utc $Drill.startedUtc)).TotalSeconds
        if ($lasted -gt $max) {
            return New-Check $id $name 'FAIL' ([string]::Format($script:Ci, 'the outage lasted {0:0} min, at most {1:0.#} min is allowed', $lasted / 60, $max / 60))
        }
    }
    if ($Drill.kind -eq 'power' -and -not ($Drill.PSObject.Properties['powerCut'] -and $Drill.powerCut -eq $true)) {
        return New-Check $id $name 'NOT CHECKED' 'Windows recorded no unexpected shutdown, so it is not shown that the power was cut'
    }
    if ($Drill.kind -eq 'network') {
        # every meter silent: the collector raises one "line down" for the whole line, not one alarm per meter
        $from = ConvertTo-Utc $Drill.startedUtc
        $to = (ConvertTo-Utc $Drill.recoveredUtc).AddSeconds($Limits.SampleSeconds)
        $down = @(@($Events) | Where-Object { $_ -and $_.kind -eq 'line_down' -and $_.utc -ge $from -and $_.utc -le $to } | Sort-Object utc)
        if (-not $down.Count -and $Drill.PSObject.Properties['restoredUtc'] -and $Drill.restoredUtc) {
            # a short test can end the silence before the limit is over: then nothing is proved either way
            $silent = [int]((ConvertTo-Utc $Drill.restoredUtc) - $from).TotalSeconds
            if ($silent -lt $Limits.LineDownLimitSeconds) {
                return New-Check $id $name 'NOT CHECKED' "no line_down, but the meters were silent for only $silent s, less than the limit of $($Limits.LineDownLimitSeconds) s"
            }
        }
        if (-not $down.Count -or ($down[0].utc - $from).TotalSeconds -gt $Limits.LineDownLimitSeconds) {
            return New-Check $id $name 'FAIL' "no line_down within $($Limits.LineDownLimitSeconds) s"
        }
        if (-not @(@($Events) | Where-Object { $_ -and $_.kind -eq 'line_restored' -and $_.utc -gt $down[0].utc -and $_.utc -le $to }).Count) {
            return New-Check $id $name 'FAIL' 'no line_restored'
        }
    }
    if ($Drill.kind -eq 'meter') {
        $from = ConvertTo-Utc $Drill.startedUtc
        $to = ConvertTo-Utc $Drill.recoveredUtc
        $me = "mtr-$($Drill.unit)"
        $fail = @(@($Events) | Where-Object { $_ -and $_.device -eq $me -and $_.kind -eq 'comm_fail' -and $_.utc -ge $from -and $_.utc -le $to } | Sort-Object utc)
        if (-not $fail.Count -or ($fail[0].utc - $from).TotalSeconds -gt $Limits.CommFailLimitSeconds) { return New-Check $id $name 'FAIL' "no comm_fail within $($Limits.CommFailLimitSeconds) s: $me" }
        if (-not @(@($Events) | Where-Object { $_ -and $_.device -eq $me -and $_.kind -eq 'comm_restored' -and $_.utc -gt $fail[0].utc -and $_.utc -le $to.AddSeconds($Limits.SampleSeconds) }).Count) {
            return New-Check $id $name 'FAIL' "no comm_restored: $me"
        }
        $others = @(@($Events) | Where-Object { $_ -and $_.kind -eq 'comm_fail' -and $_.device -ne $me -and $_.utc -ge $from -and $_.utc -le $to })
        if ($others.Count) { return New-Check $id $name 'FAIL' "other meters also failed: $(@($others | ForEach-Object { $_.device } | Sort-Object -Unique) -join ', ')" }
    }
    $detail = "recovered $($Drill.note)".Trim()
    if ($Drill.kind -eq 'cable') { $detail = 'confirmed by a person, not measured' }
    if ($Drill.kind -eq 'database') {
        if ($MaxBufferRows -le 0) { return New-Check $id $name 'NOT CHECKED' 'the collector buffer held no rows during this drill, so it is not shown that readings were kept' }
        $detail += ", buffer reached $MaxBufferRows rows"
    }
    return New-Check $id $name 'PASS' $detail
}

function Get-OverallVerdict {
    param([object[]]$Checks)
    if (@($Checks | Where-Object { $_.verdict -eq 'FAIL' }).Count) { return 'FAIL' }
    if (-not @($Checks).Count -or @($Checks | Where-Object { $_.verdict -ne 'PASS' }).Count) { return 'INCOMPLETE' }
    return 'PASS'
}

function New-ResultText {
    param([object[]]$Checks, [hashtable]$Info, $Limits, [object[]]$EnergyRows)
    $overall = Get-OverallVerdict $Checks
    $next = @{
        PASS       = 'All checks passed. Keep this folder as the proof of the rehearsal.'
        INCOMPLETE = 'Do not start the pilot until every NOT CHECKED line below is explained. Send this folder to the developer.'
        FAIL       = 'Do not start the pilot. Send this folder to the developer.'
    }
    $t = @("# Rehearsal result: $overall", '', "**What to do next:** $($next[$overall])", '', 'All times are UTC.', '')
    # said in words, because a server without free background workers fails only this, whatever the EMS does
    $failed = @($Checks | Where-Object { $_.verdict -eq 'FAIL' })
    if ($Info.Mode -eq 'Real') {
        if (@($failed | Where-Object { $_.id -eq 'jobs' }).Count) { $t += @('Timed jobs failed. On the rehearsal PC this is a real fault.', '') }
    } elseif ($failed.Count -eq 1 -and $failed[0].id -eq 'jobs' -and -not @($failed[0].detail -split '; ' | Where-Object { $_ -notmatch 'never ran during the run$' }).Count) {
        $t += @('The only FAIL is the timed jobs: the jobs named below never ran during the run. A database server with no free background workers does that (the shared test server of the developers is one). Every other check passed or is marked NOT CHECKED.', '')
    }
    if ($Info.Mode -ne 'Real') { $t += @('**SIMULATED RUN. Services were not touched. This is not evidence for the rehearsal.**', '') }
    foreach ($k in @('Mode', 'Computer', 'Database', 'Meters', 'Days', 'Start', 'End')) { $t += "- ${k}: $($Info[$k])" }
    if ($Info['Version']) { $t += "- EMS version: $($Info['Version'])" }
    if ($Info['Skipped']) { $t += "- Unreadable samples skipped: $($Info['Skipped'])" }
    if ($Info['Disk']) { $t += "- $($Info['Disk'])" }
    $t += @('', '| Result | Check | Detail |', '|---|---|---|')
    foreach ($c in @($Checks)) { $t += "| $($c.verdict) | $($c.name) | $($c.detail -replace '\|', '/') |" }
    $ran = @($Info['Drills'] | Where-Object { $_ })
    if ($ran.Count) {
        $t += @('', '## Drills and hand steps: when each ran', '', '| Drill | What | Started | Put back | Recovered | Note |', '|---|---|---|---|---|---|')
        $when = { param($v) if ($v) { Format-Utc (ConvertTo-Utc $v) } else { '-' } }
        foreach ($d in $ran) { $t += "| $($d.id) | $(Get-DrillText $d) | $(& $when $d.startedUtc) | $(& $when $d.restoredUtc) | $(& $when $d.recoveredUtc) | $($d.note -replace '\|', '/') |" }
    }
    $again = @($Info['Resumes'] | Where-Object { $_ })
    if ($again.Count) {
        $t += @('', '## Continued after a restart or a closed window', '')
        foreach ($r in $again) {
            $min = [int][math]::Round($r.awaySeconds / 60)
            $what = if ($r.PSObject.Properties['afterEnd'] -and $r.afterEnd) { "continued after $min min away, after the end of the run, to work out the result again" } else { "continued after $min min away, during the run" }
            $t += "- $(Format-Utc (ConvertTo-Utc $r.utc)): $what"
        }
    }
    $rows = @($EnergyRows | Where-Object { $_ })
    if ($rows.Count) {
        $t += @('', '## Energy, meter by meter', '', "Allowed difference: $($Limits.EnergyToleranceWh) Wh.", '', '| Meter | Simulator produced (Wh) | API reports (Wh) | Difference (Wh) |', '|---|---|---|---|')
        foreach ($r in $rows) { $t += "| $($r.device) | $($r.simulatorWh) | $($r.apiWh) | $($r.differenceWh) |" }
    }
    $t += @('', 'PASS = all checks passed. FAIL = at least one failed. INCOMPLETE = nothing failed, but something was not checked.')
    $t += @('', '## Limits used', '', '| Limit | Value |', '|---|---|')
    foreach ($k in $Limits.Keys) { $t += "| $k | $($Limits[$k]) |" }
    return ($t -join "`r`n") + "`r`n"
}

# ----------------------------------------------------------- own limits
# The script must end by itself. RehearsalGuard ends this process (exit code 3) from a timer thread when the total
# time, the time of one step or the memory is over, even when the script itself hangs, or when the program that
# started a test run is gone. The Windows job object makes every program the script started end with it,
# however it ends (end of script, crash, closed window, killed).
function Add-RehearsalGuardType {
    if ('RehearsalGuard' -as [type]) { return }
    Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

public static class RehearsalGuard {
    [DllImport("kernel32.dll")] static extern IntPtr CreateJobObject(IntPtr a, string name);
    [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(IntPtr job, int cls, ref ExtendedLimits info, int len);
    [DllImport("kernel32.dll")] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll")] static extern bool TerminateProcess(IntPtr process, uint code);
    [StructLayout(LayoutKind.Sequential)] struct BasicLimits {
        public long PerProcessTime, PerJobTime; public uint LimitFlags; public UIntPtr MinWs, MaxWs;
        public uint ActiveProcesses; public UIntPtr Affinity; public uint Priority, Scheduling; }
    [StructLayout(LayoutKind.Sequential)] struct IoCounters { public ulong a, b, c, d, e, f; }
    [StructLayout(LayoutKind.Sequential)] struct ExtendedLimits {
        public BasicLimits Basic; public IoCounters Io; public UIntPtr ProcessMemory, JobMemory, PeakProcess, PeakJob; }

    static IntPtr job = IntPtr.Zero;
    static Timer timer;
    static readonly object sync = new object();
    static DateTime deadline = DateTime.MaxValue, stepEnd = DateTime.MaxValue;
    static double grace = 60;
    static long maxBytes = long.MaxValue;
    static string step = "", logFile;
    static Process parent;

    // Puts this process, and so every program it starts, in a job that Windows ends when this process ends.
    public static bool KillChildrenWithMe() {
        if (job != IntPtr.Zero) return true;
        IntPtr j = CreateJobObject(IntPtr.Zero, null);
        ExtendedLimits l = new ExtendedLimits();
        l.Basic.LimitFlags = 0x2000; // kill on job close
        if (!SetInformationJobObject(j, 9, ref l, Marshal.SizeOf(typeof(ExtendedLimits)))) return false;
        if (!AssignProcessToJobObject(j, Process.GetCurrentProcess().Handle)) return false;
        job = j;
        return true;
    }

    public static void Start(DateTime deadlineUtc, long memoryBytes, int parentId, string log, int periodMs, double graceSeconds) {
        lock (sync) {
            grace = graceSeconds; deadline = deadlineUtc; maxBytes = memoryBytes; logFile = log; stepEnd = DateTime.MaxValue;
            parent = null;
            if (parentId > 0) { try { parent = Process.GetProcessById(parentId); IntPtr h = parent.Handle; } catch { parent = null; } }
            if (timer == null) timer = new Timer(Tick, null, periodMs, periodMs);
        }
    }
    public static void Stop() { lock (sync) { if (timer != null) { timer.Dispose(); timer = null; } } }
    public static void Step(string name, double seconds) { lock (sync) { step = name; stepEnd = DateTime.UtcNow.AddSeconds(seconds); } }

    // null while all is well; else why the run has to end. The script asks with no tolerance and ends cleanly;
    // the timer allows some more and then ends the process.
    public static string Check(double graceSeconds, double memoryFactor) {
        lock (sync) {
            DateTime now = DateTime.UtcNow;
            long used = Process.GetCurrentProcess().PrivateMemorySize64;
            if (used > (double)maxBytes * memoryFactor) return "memory limit: the script uses " + (used >> 20) + " MB, allowed " + (maxBytes >> 20) + " MB";
            if (deadline != DateTime.MaxValue && now > deadline.AddSeconds(graceSeconds)) return "total time limit reached (" + deadline.ToString("yyyy-MM-dd HH:mm") + " UTC)";
            if (stepEnd != DateTime.MaxValue && now > stepEnd.AddSeconds(graceSeconds)) return "step time limit: '" + step + "' did not finish in time";
            if (parent != null && parent.HasExited) return "the program that started this test run is gone";
            return null;
        }
    }

    static void Tick(object o) {
        string why = Check(grace, 1.25);
        if (why == null) return;
        string line = DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + " ENDED BY THE GUARD: " + why;
        try { Console.WriteLine(line); Console.Out.Flush(); } catch { }
        try { File.AppendAllText(logFile, line + Environment.NewLine); } catch { }
        TerminateProcess(Process.GetCurrentProcess().Handle, 3);
    }
}
'@
}
