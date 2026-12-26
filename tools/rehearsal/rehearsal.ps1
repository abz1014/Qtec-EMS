#Requires -Version 5.1
<#
.SYNOPSIS
  Seven-day rehearsal of an installed Q-Tech EMS on a CLEAN PC with simulated meters (plan item E-2, part E2-a).
  Read docs\ops\rehearsal.md first.

.DESCRIPTION
  Without -Run it is a DRY RUN: it checks and prints the plan and changes nothing.
  With -Run it needs this PC's name and a rehearsal database, starts the meter simulator, stops and starts
  the services on a schedule, records health, memory and meter counters, survives a reboot, and writes
  result.md and result.json with PASS, FAIL or NOT CHECKED for each check.
  Exit code: 0 PASS (or dry run allowed), 1 FAIL or INCOMPLETE, 2 refused or could not start,
  3 ended by its own limits (total time, time of one step, memory).
  The script always ends by itself, and every program it started ends with it.
  No password is put on a command line or written to a log.

.EXAMPLE
  .\rehearsal.ps1 -Database ems_rehearsal -WriteSiteConfig C:\rehearsal\site.yaml      # before installing
  .\rehearsal.ps1 -Database ems_rehearsal -ApiUser admin                               # dry run
  .\rehearsal.ps1 -Database ems_rehearsal -ApiUser admin -Run -ConfirmComputerName NAME-OF-THIS-PC
  .\rehearsal.ps1 -ConfirmStep                                                         # "I did the hand step"
  .\rehearsal.ps1 -Resume                                                              # after a closed window
#>
[CmdletBinding()]
param(
    [string]$Database,
    [string]$InstallFolder = 'C:\ProgramData\QtecEMS',
    [int]$Days = 7,
    [int]$Meters = 12,
    [int]$ApiPort = 3000,
    [int]$HealthPort = 9108,
    [int]$SimPort = 5020,
    [int]$ControlPort = 5021,
    [string]$DbHost = '127.0.0.1',
    [int]$DbPort = 5432,
    [string]$DbUser = 'ems',
    [string]$DbPasswordFile,                       # default <InstallFolder>\secrets\db-password.txt
    [string]$DbService = 'postgresql-x64-17',
    [string]$PsqlPath = 'C:\Program Files\PostgreSQL\17\bin\psql.exe',
    [string]$SimExe,                               # default: emssim.exe next to this script
    [string]$ApiUser,
    [string]$ApiPasswordFile,                      # else asked for, hidden
    [hashtable]$Limits,
    [string]$RunFolder,
    [switch]$Run,
    [string]$ConfirmComputerName,
    [switch]$Resume,
    [switch]$ConfirmStep,
    [string]$WriteSiteConfig,
    # Test only: no Windows service is touched. -ServiceHook is a script called with (stop|start, collector|api|database)
    # that returns $true when it did the action itself.
    [switch]$SimulateServices,
    [string]$ServiceHook,
    [double]$MinutesPerDay = 1440,
    # Own limits. MaxRunMinutes 0 means: the planned days, plus two more days, plus the settle time.
    [double]$MaxRunMinutes = 0,
    [int]$MaxMemoryMB = 1024,
    [int]$StepTimeoutSeconds = 1800
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib.ps1')

$DataRoot = Join-Path $env:ProgramData 'QtecEMS-Rehearsal'
$ResumeTask = 'QtecEmsRehearsalResume'
if (-not $SimExe) { $SimExe = Join-Path $PSScriptRoot 'emssim.exe' }

function Log([string]$m) {
    $line = '{0} {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $m
    Write-Host $line
    if ($script:LogFile) { Add-Content -LiteralPath $script:LogFile -Value $line -Encoding UTF8 }
}
$script:LogFile = $null

function Get-LatestRunFolder {
    $f = Join-Path $DataRoot 'latest.txt'
    if (-not (Test-Path -LiteralPath $f)) { throw "no run found: give -RunFolder" }
    # an empty or damaged file (a power cut) gets one clear answer
    $folder = $null
    try {
        $line = "$(Get-Content -LiteralPath $f -TotalCount 1 -Encoding UTF8)".Trim()
        if ($line -and (Test-Path -LiteralPath $line -PathType Container)) { $folder = $line }
    } catch { }
    if (-not $folder) {
        Write-Host "REFUSED: $f names no run folder (empty or damaged). Give -RunFolder with the folder of the run, under $DataRoot."
        exit 2
    }
    return $folder
}

# ------------------------------------------------------------ small modes
if ($ConfirmStep) {
    if (-not $RunFolder) { $RunFolder = Get-LatestRunFolder }
    if (-not (Test-Path -LiteralPath (Join-Path $RunFolder 'state.json')) -and -not (Test-Path -LiteralPath (Join-Path $RunFolder 'state.json.bak'))) { throw "no run in $RunFolder" }
    Set-Content -LiteralPath (Join-Path $RunFolder 'confirm.flag') -Value (Format-Utc ([datetime]::UtcNow)) -Encoding ascii
    Write-Host 'Noted. The rehearsal picks it up within a few seconds.'
    exit 0
}

$state = $null
if ($Resume) {
    if (-not $RunFolder) { $RunFolder = Get-LatestRunFolder }
    $state = Read-RunState (Join-Path $RunFolder 'state.json')
    if ($state.finished) {
        $overall = $null
        try { $overall = (Get-Content -LiteralPath (Join-Path $RunFolder 'result.json') -Raw -Encoding UTF8 -ErrorAction Stop | ConvertFrom-Json).overall } catch { }
        if ($overall) { Write-Host "That run is finished: $overall. Result: $(Join-Path $RunFolder 'result.md')" }
        else { Write-Host "That run had finished, but result.json is missing or damaged, so its result cannot be shown. Look at result.md and rehearsal.log in $RunFolder" }
        exit $(if ($overall -eq 'PASS') { 0 } else { 1 })
    }
    # the settings of a run never change while it runs
    foreach ($p in $state.settings.PSObject.Properties) { Set-Variable -Name $p.Name -Value $p.Value }
    $Run = $true
    $SimulateServices = ($state.mode -eq 'Simulated')
    $Limits = @{}; foreach ($p in $state.limits.PSObject.Properties) { $Limits[$p.Name] = $p.Value }
}

if (-not $Database) { throw '-Database is required' }
$InstallFolder = $InstallFolder.TrimEnd('\')
if (-not $DbPasswordFile) { $DbPasswordFile = Join-Path $InstallFolder 'secrets\db-password.txt' }
$lim = Merge-Limits $Limits
# in a short test a "day" is shorter, and so is the wait for a person
$handWait = [math]::Max([double]5, [double]$lim.HandStepWaitMinutes * $MinutesPerDay / 1440)
if ($MaxRunMinutes -le 0) { $MaxRunMinutes = ($Days + 2) * $MinutesPerDay + [double]$lim.SettleMinutes + 30 }
$mode = if (-not $Run) { 'DryRun' } elseif ($SimulateServices) { 'Simulated' } else { 'Real' }
if ($mode -eq 'Real' -and ($MinutesPerDay -ne 1440 -or $ServiceHook)) { Write-Host 'REFUSED: -MinutesPerDay and -ServiceHook are for -SimulateServices only.'; exit 2 }

$siteArgs = @{ InstallFolder = $InstallFolder; Database = $Database; DbHost = $DbHost; DbPort = $DbPort; DbUser = $DbUser
    DbPasswordFile = $DbPasswordFile; Meters = $Meters; SimPort = $SimPort; HealthPort = $HealthPort }

if ($WriteSiteConfig) {
    if ($Database -cnotmatch '^ems_rehearsal(_[a-z0-9_]+)?$') { Write-Host "REFUSED: database '$Database' is not on the allow list (ems_rehearsal or ems_rehearsal_<name>)."; exit 2 }
    if (Test-Path -LiteralPath $WriteSiteConfig) { Write-Host "REFUSED: $WriteSiteConfig exists already."; exit 2 }
    [IO.File]::WriteAllText($ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($WriteSiteConfig), (New-SiteConfigText @siteArgs), (New-Object Text.UTF8Encoding($false)))
    Write-Host "Wrote $WriteSiteConfig ($Meters simulated meters). Give it to install.ps1 with -CollectorConfig."
    exit 0
}

# ------------------------------------------------------------------ guards
function Read-IfPresent([string]$p) { try { if (Test-Path -LiteralPath $p) { return Get-Content -LiteralPath $p -Raw -Encoding UTF8 } } catch { }; return $null }
function Get-PortOwner([int]$port) {
    $c = @(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)
    if (-not $c.Count) { return $null }
    $p = Get-Process -Id $c[0].OwningProcess -ErrorAction SilentlyContinue
    if ($p) { return $p }
    return $null
}
# The name of the program listening on a port, $null when the port is free.
function Get-PortUser([int]$port) {
    if (-not @(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue).Count) { return $null }
    $p = Get-PortOwner $port
    if ($p) { return $p.ProcessName }
    return 'another program'
}
function Get-ThisServiceProblem {
    $svc = @(Get-CimInstance Win32_Service -Filter "Name='$DbService'" -ErrorAction SilentlyContinue)
    $servicePid = 0
    if ($svc.Count) { $servicePid = [int]$svc[0].ProcessId }
    $ids = @(Get-NetTCPConnection -LocalPort $DbPort -State Listen -ErrorAction SilentlyContinue | ForEach-Object { [int]$_.OwningProcess })
    Get-DbServiceProblem -Name $DbService -Port $DbPort -ServiceProcessId $servicePid -ListenerIds $ids `
        -ParentOf { param($id) $p = Get-CimInstance Win32_Process -Filter "ProcessId=$id" -ErrorAction SilentlyContinue; if ($p) { $p.ParentProcessId } else { 0 } }
}
function Get-GuardList {
    $cmd = $null
    if ($mode -ne 'Simulated') {
        $svc = Get-CimInstance Win32_Service -Filter "Name='QtechEmsCollector'" -ErrorAction SilentlyContinue
        if ($svc) { $cmd = $svc.PathName }
    }
    $elevated = (New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    $settings = $siteArgs.Clone(); $settings.Days = $Days; $settings.ApiPort = $ApiPort; $settings.ControlPort = $ControlPort
    # on -Resume the database may still be stopped: it is asked after the services are put back
    $service = $null
    if ($mode -eq 'Real' -and -not $Resume) { $service = Get-ThisServiceProblem }
    $a = @{ Mode = $mode; Settings = $settings; DbServiceProblem = $service
        SiteYaml = (Read-IfPresent (Join-Path $InstallFolder 'config\site.yaml'))
        ApiEnv = (Read-IfPresent (Join-Path $InstallFolder 'config\api.env'))
        ComputerName = $env:COMPUTERNAME; TypedName = $ConfirmComputerName; Elevated = $elevated
        SimPortOwner = (Get-PortUser $SimPort); ControlPortOwner = (Get-PortUser $ControlPort); CollectorCommand = $cmd; Resuming = [bool]$Resume }
    $list = Get-GuardProblems @a
    if ($Resume -and $state.computerName -ne $env:COMPUTERNAME) { $list += 'this run was started on another PC' }
    return , $list
}

$problems = Get-GuardList
$schedule = $null
if ($Days -ge 2) { $schedule = New-Schedule -Days $Days -MinutesPerDay $MinutesPerDay -Meters $Meters }

if ($mode -eq 'DryRun') {
    Write-Host 'DRY RUN. Nothing is started, stopped or written.'
    Write-Host "Install folder $InstallFolder, database $Database, $Meters simulated meters, $Days days."
    Write-Host ''
    Write-Host 'Plan (times from the start):'
    foreach ($d in @($schedule)) {
        $t = [timespan]::FromMinutes($d.offsetMin)
        Write-Host ('  day {0}  +{1:00}:{2:00}  {3,6} min  {4}' -f $d.day, [int][math]::Floor($t.TotalHours), $t.Minutes, $d.durationMin, (Get-DrillText $d))
    }
    Write-Host ''
    Write-Host 'Limits:'
    foreach ($k in $lim.Keys) { Write-Host "  $k = $($lim[$k])" }
    Write-Host ''
    if (-not (Test-Path -LiteralPath $SimExe)) { Write-Host "Note: the simulator $SimExe is not there yet." }
    if ($problems.Count) {
        Write-Host 'A real run would be REFUSED:'
        foreach ($p in $problems) { Write-Host "  - $p" }
        exit 2
    }
    Write-Host "Checks passed. A real run also needs: -Run -ConfirmComputerName <this PC's name>, Administrator, the services installed."
    Write-Host 'Not checked in a dry run: the database service, that the database is on this PC, other databases on the server. A real run checks them.'
    exit 0
}

if ($problems.Count) {
    Write-Host 'REFUSED:'
    foreach ($p in $problems) { Write-Host "  - $p" }
    exit 2
}

# ------------------------------------------------------------- run folder
if (-not $RunFolder) {
    $RunFolder = Join-Path $DataRoot (Get-Date -Format 'yyyyMMdd-HHmm')
    $null = New-Item -ItemType Directory -Force -Path $RunFolder
    Write-Flushed (Join-Path $DataRoot 'latest.txt') "$RunFolder`r`n"
} else { $null = New-Item -ItemType Directory -Force -Path $RunFolder }
$RunFolder = (Resolve-Path -LiteralPath $RunFolder).Path
$StateFile = Join-Path $RunFolder 'state.json'
$SamplesFile = Join-Path $RunFolder 'samples.csv'
if (-not $Resume -and (Test-Path -LiteralPath $StateFile)) { Write-Host "REFUSED: $RunFolder already holds a run. Use -Resume, or another folder."; exit 2 }

$mutex = New-Object Threading.Mutex($false, "Global\QtecEmsRehearsal_$SimPort")
if (-not $mutex.WaitOne(0)) { Write-Host 'REFUSED: a rehearsal is already running on this PC.'; exit 2 }
$script:LogFile = Join-Path $RunFolder 'rehearsal.log'

# ----------------------------------------------------------------- own limits
Add-RehearsalGuardType
if (-not [RehearsalGuard]::KillChildrenWithMe()) { Write-Host 'Note: Windows did not take the job object; started programs are stopped at the end of the script only.' }
$runStart = if ($state) { ConvertTo-Utc $state.startUtc } else { [datetime]::UtcNow }
$hardEnd = $runStart.AddMinutes($MaxRunMinutes)
# a run that continues after a long time without power still gets one "day" to finish
if ($Resume) { $again = [datetime]::UtcNow.AddMinutes($MinutesPerDay + [double]$lim.SettleMinutes); if ($again -gt $hardEnd) { $hardEnd = $again } }
# a test run also ends when the program that started it is gone; a real run is started by Windows itself
$parentId = 0
if ($mode -eq 'Simulated') { $parentId = [int](Get-CimInstance Win32_Process -Filter "ProcessId=$PID").ParentProcessId }
[RehearsalGuard]::Start($hardEnd, ([long]$MaxMemoryMB * 1MB), $parentId, $script:LogFile, 2000, 60)
function Set-Step([string]$name, [double]$seconds = $StepTimeoutSeconds) {
    $why = [RehearsalGuard]::Check(0, 1)
    if ($why) { $script:LimitHit = $why; throw $why }
    [RehearsalGuard]::Step($name, $seconds)
}
$script:LimitHit = $null

function Save-State { Save-RunState $state $StateFile }

# ---------------------------------------------------------------- simulator
# Only the simulator this run started is ever commanded.
$script:SimProcess = $null
function Send-Sim([string]$command) {
    if (-not $script:SimProcess -or $script:SimProcess.HasExited) { throw 'simulator: the one this run started is not running' }
    $c = New-Object Net.Sockets.TcpClient
    try {
        if (-not $c.ConnectAsync('127.0.0.1', $ControlPort).Wait(5000)) { throw 'simulator: no answer on the control port' }
        $c.ReceiveTimeout = 5000
        $s = $c.GetStream()
        $w = New-Object IO.StreamWriter($s); $w.NewLine = "`n"; $w.AutoFlush = $true
        $r = New-Object IO.StreamReader($s)
        $w.WriteLine($command)
        $reply = $r.ReadLine()
        if ($reply -notmatch '^ok') { throw "simulator: $reply" }
        return $reply
    } finally { $c.Close() }
}
function Start-Sim {
    foreach ($port in $SimPort, $ControlPort) {
        if (Get-PortUser $port) { throw "port $port is already used: the run starts its own simulator" }
    }
    if (-not (Test-Path -LiteralPath $SimExe)) { throw "the simulator is missing: $SimExe" }
    $units = (Get-UnitIds $Meters) -join ','
    $a = @('-listen', "127.0.0.1:$SimPort", '-units', $units, '-control', "127.0.0.1:$ControlPort", '-state', "`"$(Join-Path $RunFolder 'sim-state.json')`"")
    $p = Start-Process -FilePath $SimExe -ArgumentList $a -WindowStyle Hidden -PassThru `
        -RedirectStandardOutput (Join-Path $RunFolder 'sim.log') -RedirectStandardError (Join-Path $RunFolder 'sim.err.log')
    $script:SimProcess = $p
    Log "started the meter simulator (process $($p.Id), units $units)"
    for ($i = 0; $i -lt 20; $i++) { Start-Sleep -Milliseconds 500; try { $null = Send-Sim 's'; return } catch { } }
    throw 'the simulator did not answer on its control port (see sim.err.log)'
}
function Stop-Sim {
    if (-not $script:SimProcess) { return }
    try { $null = Send-Sim 'q' } catch { }
}
function Set-SimLoad([string]$load) { foreach ($u in (Get-UnitIds $Meters)) { $null = Send-Sim "load $u $load" } }

# Holds the meters still around a mark and writes their counters down.
$script:LastQuiet = [datetime]::MinValue
function Step-Mark($mark) {
    if ($mark.done) { return }
    $now = [datetime]::UtcNow
    if (-not $mark.wh) {
        if (($now - (ConvertTo-Utc $mark.at)).TotalSeconds -gt 60) {
            # the PC was off or the window closed at that moment: take the next one
            $new = New-EnergyMark -NowUtc $now -Short ($MinutesPerDay -ne 1440) -Hold:$mark.hold
            foreach ($p in 'quietFrom', 'at', 'until') { $mark.$p = $new.$p }
            Log "the time for writing down the counters was missed; next one at $($mark.at)"
        }
        if ($now -ge (ConvertTo-Utc $mark.quietFrom) -and ($now - $script:LastQuiet).TotalSeconds -ge 10) { Set-SimLoad '0'; $script:LastQuiet = $now }
        if ($now -ge (ConvertTo-Utc $mark.at)) {
            $v = ConvertFrom-SimStatus (Send-Sim 's')
            if ($v.Count -ne $Meters) { throw "the simulator reported $($v.Count) of $Meters meters" }
            $mark.wh = [pscustomobject]$v
            Log 'wrote down the simulator counters'
            Save-State
        }
    } elseif ($mark.hold -or $now -ge (ConvertTo-Utc $mark.until)) {
        if (-not $mark.hold) { Set-SimLoad 'auto' }
        $mark.done = $true
        $script:LastQuiet = [datetime]::MinValue
        Save-State
    }
}

# --------------------------------------------------- collector, API, database
function Get-Metrics {
    try {
        $t = (Invoke-WebRequest "http://127.0.0.1:$HealthPort/metrics" -UseBasicParsing -TimeoutSec 3).Content
        if ($t -is [byte[]]) { $t = [Text.Encoding]::UTF8.GetString($t) }
    } catch { return $null }
    $sum = { param($re) $s = $null; foreach ($m in [regex]::Matches($t, "(?m)^$re\s+(\S+)")) { $s = [double]$s + [double]::Parse($m.Groups[1].Value, [Globalization.CultureInfo]::InvariantCulture) }; $s }
    [pscustomobject]@{
        start   = & $sum 'process_start_time_seconds'
        rss     = & $sum 'process_resident_memory_bytes'
        dbUp    = & $sum 'ems_db_up'
        buffer  = [double](& $sum 'ems_buffer_rows(?:\{[^}]*\})?')
        dropped = [double](& $sum 'ems_buffer_dropped_rows_total(?:\{[^}]*\})?')
        online  = [double](& $sum 'ems_device_online\{[^}]*\}')
    }
}
function Test-ApiHealth {
    try {
        $r = Invoke-RestMethod "http://127.0.0.1:$ApiPort/api/v1/health" -TimeoutSec 5
        return ($r.status -eq 'ok' -and $r.db -eq 'up')
    } catch { return $false }
}
$script:ApiSession = $null
function Connect-Api {
    $file = Join-Path $RunFolder 'api-login.dat'
    $secure = $null; $saved = $false
    if (Test-Path -LiteralPath $file) {
        try { $secure = (Get-Content -LiteralPath $file -TotalCount 1) | ConvertTo-SecureString -ErrorAction Stop; $saved = [bool]$secure }
        catch { Log 'the saved login cannot be read' }
    }
    if (-not $saved) {
        if ($ApiPasswordFile) { $secure = ConvertTo-SecureString ((Get-Content -LiteralPath $ApiPasswordFile -TotalCount 1).Trim()) -AsPlainText -Force }
        else { $secure = Read-Host -Prompt "Password of the EMS user '$ApiUser'" -AsSecureString }
    }
    $plain = (New-Object Net.NetworkCredential('', $secure)).Password
    try {
        $body = @{ username = $ApiUser; password = $plain } | ConvertTo-Json -Compress
        $null = Invoke-RestMethod "http://127.0.0.1:$ApiPort/api/v1/auth/login" -Method Post -ContentType 'application/json' `
            -Headers @{ 'X-EMS-CSRF' = '1' } -Body ([Text.Encoding]::UTF8.GetBytes($body)) -SessionVariable s -TimeoutSec 15
    } finally { $plain = $null; $body = $null }
    $script:ApiSession = $s
    # kept encrypted for this Windows user on this PC, so the run can continue after a restart
    if (-not $saved) { Write-Flushed $file (ConvertFrom-SecureString $secure) }
}
function Get-Api([string]$path) {
    $url = "http://127.0.0.1:$ApiPort/api/v1$path"
    for ($try = 0; ; $try++) {
        try {
            if ($script:ApiSession) { return Invoke-RestMethod $url -WebSession $script:ApiSession -TimeoutSec 120 }
            return Invoke-RestMethod $url -TimeoutSec 120
        } catch {
            $resp = $_.Exception.Response
            if ($try -eq 0 -and $resp -and [int]$resp.StatusCode -eq 401) {
                if (-not $ApiUser) { throw 'the API needs a sign-in: give -ApiUser' }
                Connect-Api; continue
            }
            throw
        }
    }
}
function Invoke-Sql([string]$sql) {
    $f = Join-Path $RunFolder 'query.sql'
    [IO.File]::WriteAllText($f, $sql, (New-Object Text.UTF8Encoding($false)))
    $env:PGPASSWORD = (Get-Content -LiteralPath $DbPasswordFile -TotalCount 1).Trim()
    # psql ends by itself: it gives up connecting after 15 s, and the server stops a query after 10 min
    $env:PGCONNECT_TIMEOUT = '15'; $env:PGOPTIONS = '-c statement_timeout=600000'
    # PGHOSTADDR would send psql to that address whatever -h says
    $hostAddr = $env:PGHOSTADDR; Remove-Item Env:\PGHOSTADDR -ErrorAction SilentlyContinue
    $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    try {
        $out = @(& $PsqlPath -h $DbHost -p $DbPort -U $DbUser -d $Database -X -w -A -t -F '|' -v ON_ERROR_STOP=1 -f $f 2>&1 | ForEach-Object { "$_" })
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $prev; Remove-Item Env:\PGPASSWORD, Env:\PGCONNECT_TIMEOUT, Env:\PGOPTIONS -ErrorAction SilentlyContinue
        if ($null -ne $hostAddr) { $env:PGHOSTADDR = $hostAddr }
    }
    if ($code -ne 0) { throw "database query failed: $($out -join ' ')" }
    $rows = @()
    foreach ($l in $out) { if ($l.Trim()) { $rows += , @($l.Trim() -split '\|') } }
    return , $rows
}
function Get-ForeignList {
    $rows = Invoke-Sql 'SELECT id, connection, unit_id FROM device;'
    return , (Get-ForeignDevices -Rows $rows -Meters $Meters)
}

# Free space in MB on the disk of the install folder, $null when it cannot be read.
function Get-DiskFreeMB {
    try { return [long]((New-Object IO.DriveInfo([IO.Path]::GetPathRoot($InstallFolder))).AvailableFreeSpace / 1MB) } catch { return $null }
}
function Write-Sample {
    $m = Get-Metrics
    $api = Test-ApiHealth
    $apiProc = Get-PortOwner $ApiPort
    $c = @{ start = $null; rss = $null; dbUp = $null; buffer = $null; dropped = $null; online = $null }
    if ($m) { foreach ($k in @($c.Keys)) { $c[$k] = $m.$k } }
    $procId = $null; $procBytes = $null
    if ($apiProc) { $procId = $apiProc.Id; $procBytes = $apiProc.WorkingSet64 }
    $row = ConvertTo-SampleRow @((Format-Utc ([datetime]::UtcNow)), [int]($null -ne $m), $c.start, $c.rss, $c.dbUp, $c.buffer, $c.dropped, $c.online, [int]$api, $procId, $procBytes, [int]([Diagnostics.Process]::GetCurrentProcess().PrivateMemorySize64 / 1MB), (Get-DiskFreeMB))
    if (-not (Test-Path -LiteralPath $SamplesFile)) { Set-Content -LiteralPath $SamplesFile -Value 'utc,up,start,rss,dbup,buffer,dropped,online,api,apipid,apirss,scriptmb,diskfree' -Encoding ascii }
    Add-Content -LiteralPath $SamplesFile -Value $row -Encoding ascii
}

# The timed jobs of the database as it is now.
function Get-TimedJobs {
    $rows = Invoke-Sql @"
SELECT j.job_id, j.proc_name, coalesce(j.hypertable_name, ''), extract(epoch FROM j.schedule_interval), j.scheduled, coalesce(s.last_run_status, ''),
       CASE WHEN isfinite(s.last_successful_finish) THEN extract(epoch FROM s.last_successful_finish) END
  FROM timescaledb_information.jobs j LEFT JOIN timescaledb_information.job_stats s USING (job_id)
 WHERE j.job_id >= 1000 ORDER BY j.job_id;
"@
    return , @($rows | ForEach-Object { [pscustomobject]@{ id = $_[0]; name = $_[1]; table = $_[2]; intervalSeconds = [double]::Parse($_[3], [Globalization.CultureInfo]::InvariantCulture)
                scheduled = ($_[4] -eq 't'); status = $_[5]; lastSuccessUtc = $(if ($_[6]) { ConvertFrom-Epoch $_[6] } else { $null }) } })
}

# ------------------------------------------------------------------- drills
$serviceName = @{ collector = 'QtechEmsCollector'; api = 'QtechEmsApi'; database = $DbService }
function Invoke-DrillAction($drill, [ValidateSet('stop', 'start')][string]$what) {
    switch ($drill.kind) {
        'network' { $null = Send-Sim $(if ($what -eq 'stop') { 'alloff' } else { 'allon' }); return $true }
        'meter' { $null = Send-Sim "$(if ($what -eq 'stop') { 'off' } else { 'on' }) $($drill.unit)"; return $true }
    }
    if ($mode -eq 'Simulated') {
        if (-not $ServiceHook) { return $false }
        return [bool](& $ServiceHook $what $drill.kind | Select-Object -Last 1)
    }
    if ($what -eq 'stop') { Stop-Service -Name $serviceName[$drill.kind] -Force } else { Start-Service -Name $serviceName[$drill.kind] }
    return $true
}
# Puts back everything a drill takes away. Safe to call at any time.
function Restore-All($drills) {
    foreach ($d in @($drills)) {
        if (-not $d -or $d.manual) { continue }
        try { $null = Invoke-DrillAction $d 'start' } catch { Log "could not restore drill $($d.id): $($_.Exception.Message)" }
    }
}

function Test-Recovered($drill) {
    $m = Get-Metrics
    $online = ($m -and $m.online -eq $Meters)
    switch ($drill.kind) {
        'api' { return (Test-ApiHealth) }
        'collector' { return ($online -and $m.dbUp -eq 1) }
        'network' { return $online }
        'meter' { return $online }
        default { return ($online -and $m.dbUp -eq 1 -and $m.buffer -eq 0 -and (Test-ApiHealth)) }
    }
}

function Step-Drills {
    $now = [datetime]::UtcNow
    $start = ConvertTo-Utc $state.startUtc
    $flag = Join-Path $RunFolder 'confirm.flag'
    foreach ($d in @($state.drills)) {
        if ($d.status -eq 'active') {
            if ($now -ge (ConvertTo-Utc $d.startedUtc).AddMinutes($d.durationMin)) {
                $null = Invoke-DrillAction $d 'start'
                $d.status = 'recovering'; $d.restoredUtc = Format-Utc $now
                Log "drill $($d.id): put back, waiting for recovery"
                Save-State
            }
        } elseif ($d.status -eq 'waiting') {
            if (-not (Test-Path -LiteralPath $flag) -and ($now - (ConvertTo-Utc $d.startedUtc)).TotalMinutes -ge $handWait) {
                $d.status = 'skipped'; $d.startedUtc = $null; $d.note = "nobody confirmed the hand step within $handWait min"
                Log "drill $($d.id): skipped, $($d.note)"
                Save-State
            } elseif (Test-Path -LiteralPath $flag) {
                Remove-Item -LiteralPath $flag -Force
                if ($d.kind -eq 'power' -and $mode -eq 'Real') {
                    Log 'the PC has not restarted since the power instruction, so the power drill is not done yet'
                } else {
                    $d.status = 'recovering'; $d.restoredUtc = Format-Utc $now; $d.startedUtc = Format-Utc $now; $d.note = 'confirmed by a person'
                    Log "drill $($d.id): confirmed"
                    Save-State
                }
            }
        } elseif ($d.status -eq 'recovering') {
            $limit = if ($d.kind -eq 'database') { $lim.BufferDrainSeconds } else { $lim.RecoverySeconds }
            $since = ($now - (ConvertTo-Utc $d.restoredUtc)).TotalSeconds
            if ($since -ge 5) {
                $ok = Test-Recovered $d
                if ($ok -or $since -gt $limit) {
                    $d.status = 'done'; $d.recovered = [bool]($ok -and $since -le $limit); $d.recoveredUtc = Format-Utc $now
                    Log "drill $($d.id): $(if ($d.recovered) { "recovered after $([int]$since) s" } else { "NOT recovered within $limit s" })"
                    Save-State
                }
            }
        }
    }
    if (-not $state.markA.done) { return }
    # one automatic drill at a time; a hand drill that waits does not hold the others up
    if (@($state.drills | Where-Object { $_.status -eq 'active' -or $_.status -eq 'recovering' }).Count) { return }
    $next = @($state.drills | Where-Object { $_.status -eq 'pending' -and $now -ge $start.AddMinutes($_.offsetMin) } | Sort-Object offsetMin) | Select-Object -First 1
    if (-not $next) { return }
    if ($next.manual) {
        if (@($state.drills | Where-Object { $_.status -eq 'waiting' }).Count) { return }
        if (Test-Path -LiteralPath $flag) { Remove-Item -LiteralPath $flag -Force }
        $next.status = 'waiting'; $next.startedUtc = Format-Utc $now
        Save-State
        Write-Host ''
        Write-Host '#############################  A PERSON IS NEEDED  #############################' -ForegroundColor Yellow
        if ($next.kind -eq 'power') {
            Log 'PULL THE POWER CABLE of this PC, only while no other drill runs (this window says when one starts and when it is put back).'
            Log 'Wait one minute, plug it in, start the PC and sign in as the same user.'
        } else {
            Log 'UNPLUG THE NETWORK CABLE of this PC now, wait 5 minutes, plug it back in.'
            Log 'Then confirm, in a second PowerShell window, with this command:'
            Log (Get-ConfirmCommand $PSCommandPath $RunFolder)
        }
        [console]::Beep(880, 700)
        return
    }
    $next.status = 'active'; $next.startedUtc = Format-Utc $now
    Save-State   # written before the action, so a restart in the middle is noticed
    Log "drill $($next.id) starts: $(Get-DrillText $next)"
    if (-not (Invoke-DrillAction $next 'stop')) {
        $next.status = 'skipped'; $next.startedUtc = $null; $next.note = 'simulated: nothing was stopped'
        Log "drill $($next.id): skipped (simulated)"
        Save-State
    }
}

# --------------------------------------------------------------- evaluation
function ConvertFrom-Epoch([string]$s) { [datetime]::SpecifyKind([datetime]'1970-01-01', 'Utc').AddSeconds([double]::Parse($s, [Globalization.CultureInfo]::InvariantCulture)) }
function Get-HourFloor([datetime]$t) { New-Object DateTime($t.Year, $t.Month, $t.Day, $t.Hour, 0, 0, [DateTimeKind]::Utc) }

$script:EnergyRows = @()
$script:SkippedSamples = 0
$script:DiskText = ''
function Get-Checks {
    $start = ConvertTo-Utc $state.startUtc
    $end = ConvertTo-Utc $state.endUtc
    $iso = { param($t) Format-Utc $t }
    $inRun = "time >= '$(& $iso $start)' AND time <= '$(& $iso $end)'"
    $drills = @($state.drills)
    $checks = @()

    $read = Read-Samples $SamplesFile
    $script:SkippedSamples = $read.Skipped
    if ($read.Skipped) { Log "$($read.Skipped) unreadable row(s) of samples.csv skipped" }
    $samples = @($read.Samples | Where-Object { $_.utc -ge $start -and $_.utc -le $end })

    $checks += Test-Health -Id 'collector' -Name 'Collector answering outside the drills' -StartUtc $start -EndUtc $end -Limits $lim -Drills $drills -Kinds @('collector', 'power') `
        -Samples @($samples | ForEach-Object { [pscustomobject]@{ utc = $_.utc; ok = $_.up } })
    $checks += Test-Health -Id 'api' -Name 'API healthy outside the drills' -StartUtc $start -EndUtc $end -Limits $lim -Drills $drills -Kinds @('api', 'database', 'power') `
        -Samples @($samples | ForEach-Object { [pscustomobject]@{ utc = $_.utc; ok = $_.api } })

    # restarts nobody asked for
    $asked = 1 + @($drills | Where-Object { ($_.kind -eq 'collector' -or $_.kind -eq 'power') -and $_.startedUtc }).Count
    $procs = @($samples | Where-Object { $_.up -and $_.start } | Select-Object -ExpandProperty start -Unique).Count
    $unplanned = @($state.unplannedRestarts | Where-Object { $_ }).Count
    $v = if ($procs -le $asked -and $unplanned -eq 0) { 'PASS' } else { 'FAIL' }
    $checks += New-Check 'restarts' 'No restart of the collector or the PC that no drill asked for' $v "collector processes $procs (at most $asked), unplanned PC restarts $unplanned"

    $dropped = [long](@($samples | Where-Object { $_.dropped } | ForEach-Object { [double]$_.dropped }) + 0 | Measure-Object -Maximum).Maximum
    $lastBuf = @($samples | Where-Object { $_.up }) | Select-Object -Last 1
    $checks += Test-Count 'buffer-dropped' 'Buffer lost no rows' $dropped $lim.MaxDroppedBufferRows
    if ($lastBuf) { $checks += Test-Count 'buffer-empty' 'Buffer empty at the end' ([long][double]$lastBuf.buffer) 0 }
    else { $checks += New-Check 'buffer-empty' 'Buffer empty at the end' 'NOT CHECKED' 'collector never answered' }

    $checks += Test-ApiRestarts -Samples $samples -Drills $drills
    $checks += Test-SampleHoles -Samples $samples -Drills $drills -StartUtc $start -EndUtc $end -Limits $lim

    $checks += Test-Memory -Id 'memory-collector' -Name 'Collector memory flat' -Limits $lim `
        -Samples @($samples | Where-Object { $_.rss } | ForEach-Object { [pscustomobject]@{ utc = $_.utc; start = $_.start; bytes = [double]$_.rss } })
    $checks += Test-Memory -Id 'memory-api' -Name 'API memory flat' -Limits $lim `
        -Samples @($samples | Where-Object { $_.apirss -and $_.api } | ForEach-Object { [pscustomobject]@{ utc = $_.utc; start = $_.apipid; bytes = [double]$_.apirss } })

    $foreign = Get-ForeignList
    $checks += Test-Count 'meters' 'Only simulated meters in the database' $foreign.Count 0

    $dup = Invoke-Sql (Get-DuplicateQuery $inRun)
    $pairRows = Invoke-Sql (Get-ClosePairQuery $inRun $lim.ClosePairSeconds)
    $checks += New-DuplicateCheck -Doubled ([long]$dup[0][0]) -Pairs $pairRows -Drills $drills -EndUtc $end -Limits $lim

    foreach ($g in @(@{ table = 'counter_reading'; key = 'e_act_del'; id = 'gaps'; name = 'No gaps in the energy counters outside the drills' },
            @{ table = 'sample'; key = 'p_total'; id = 'gaps-power'; name = 'No gaps in the power readings outside the drills' })) {
        $readings = Get-ReadingsQuery -Table $g.table -Key $g.key -InRun $inRun
        $gapRows = Invoke-Sql @"
SELECT device_id, extract(epoch FROM p), extract(epoch FROM time) FROM (
  SELECT device_id, time, lag(time) OVER (PARTITION BY tag_id ORDER BY time) AS p FROM ($readings) r) g
 WHERE time - p > make_interval(secs => $([int]$lim.GapLimitSeconds)) LIMIT 10000;
"@
        $gaps = @($gapRows | ForEach-Object { [pscustomobject]@{ device = $_[0]; from = ConvertFrom-Epoch $_[1]; to = ConvertFrom-Epoch $_[2] } })
        $edgeRows = Invoke-Sql "SELECT device_id, extract(epoch FROM min(time)), extract(epoch FROM max(time)) FROM ($readings) r GROUP BY device_id;"
        $edges = @($edgeRows | ForEach-Object { [pscustomobject]@{ device = $_[0]; first = ConvertFrom-Epoch $_[1]; last = ConvertFrom-Epoch $_[2] } })
        $checks += Test-Gaps -Id $g.id -Name $g.name -Gaps $gaps -PerDevice $edges -Drills $drills -Meters $Meters -StartUtc $start -EndUtc $end -Limits $lim
    }

    $resets = Invoke-Sql "SELECT count(*) FROM event WHERE kind = 'counter_reset' AND $inRun;"
    $checks += Test-Count 'resets' 'No counter reset events' ([long]$resets[0][0]) $lim.MaxCounterResets
    $badq = Invoke-Sql "SELECT (SELECT count(*) FROM counter_reading WHERE quality IN (3,4) AND $inRun) + (SELECT count(*) FROM sample WHERE quality IN (3,4) AND $inRun);"
    $checks += Test-Count 'quality' 'No bad values or configuration errors' ([long]$badq[0][0]) $lim.MaxBadQualityRows

    # energy: between the two moments the counters were written down
    $wa = Get-HourFloor $start; $wb = (Get-HourFloor $end).AddHours(1)
    if ($MinutesPerDay -eq 1440 -and $state.markA -and $state.markB) { $wa = ConvertTo-Utc $state.markA.at; $wb = ConvertTo-Utc $state.markB.at }
    $ids = @(Get-UnitIds $Meters | ForEach-Object { "mtr-$_" })
    $apiKwh = @{}
    # one slow answer must not spoil a week: asked several times; if it never answers, the run stays unfinished
    $path = "/energy/nodes?deviceId=$($ids -join ',')&from=$(& $iso $wa)&to=$(& $iso $wb)&grain=hour"
    try {
        $e = Invoke-Retry -Tries $lim.EnergyTries -WaitSeconds $lim.EnergyRetrySeconds -Action { Get-Api $path } `
            -OnError { param($n, $err) Log "the energy figures did not answer (try $n of $($lim.EnergyTries)): $($err.Exception.Message)" }
    } catch {
        throw "the energy figures could not be read: $($_.Exception.Message). No result is written. Run -Resume when the API answers, to work out the result again."
    }
    foreach ($d in @($e.devices)) { $apiKwh[$d.deviceId] = $d.total }
    $energy = Test-Energy -From $state.markA.wh -To $state.markB.wh -Api $apiKwh -Meters $Meters -Limits $lim
    $checks += $energy.Check
    $script:EnergyRows = $energy.Rows

    try { $checks += Test-Jobs -Jobs (Get-TimedJobs) -StartUtc $start -NowUtc ([datetime]::UtcNow) }
    catch { $checks += New-Check 'jobs' 'The database ran its timed jobs by itself' 'NOT CHECKED' "the jobs could not be read: $($_.Exception.Message)" }

    $alarms = $null
    try {
        $line = Get-SystemRuleUuid 'sys.line_down'
        $alarmRows = Invoke-Sql @"
SELECT rule_id, kind, device_id, extract(epoch FROM started_at), CASE WHEN cleared_at IS NOT NULL THEN extract(epoch FROM cleared_at) END
  FROM app.alarm WHERE (kind = 'comm_loss' OR rule_id = '$line') AND started_at >= '$(& $iso $start)' AND started_at <= '$(& $iso $end)' ORDER BY started_at LIMIT 100000;
"@
        $alarms = @($alarmRows | ForEach-Object { [pscustomobject]@{ ruleId = $_[0]; kind = $_[1]; device = $_[2]; startedUtc = ConvertFrom-Epoch $_[3]; clearedUtc = $(if ($_[4]) { ConvertFrom-Epoch $_[4] } else { $null }) } })
    } catch { Log "the alarms could not be read: $($_.Exception.Message)" }
    foreach ($d in $drills) { $c = Test-DrillAlarm -Drill $d -Alarms $alarms -Limits $lim; if ($c) { $checks += $c } }
    $script:DiskText = Get-DiskText $samples

    $evRows = Invoke-Sql "SELECT extract(epoch FROM time), device_id, kind FROM event WHERE kind IN ('comm_fail','comm_restored','line_down','line_restored') AND $inRun ORDER BY time LIMIT 100000;"
    $events = @($evRows | ForEach-Object { [pscustomobject]@{ utc = ConvertFrom-Epoch $_[0]; device = $_[1]; kind = $_[2] } })
    foreach ($d in $drills) { $checks += Test-DrillResult -Drill $d -Events $events -MaxBufferRows (Get-DrillBufferRows $d $samples) -Limits $lim }
    return , $checks
}

# Did Windows note, when it started, that it had not been shut down properly (event 6008 or Kernel-Power 41)?
# Read only. Anything else, also a log that cannot be read, is "no".
function Test-UnexpectedShutdown([datetime]$BootUtc) {
    foreach ($filter in @(@{ ProviderName = 'EventLog'; Id = 6008 }, @{ ProviderName = 'Microsoft-Windows-Kernel-Power'; Id = 41 })) {
        $filter.LogName = 'System'; $filter.StartTime = $BootUtc.AddMinutes(-5).ToLocalTime()
        try { if (@(Get-WinEvent -FilterHashtable $filter -MaxEvents 1 -ErrorAction Stop).Count) { return $true } } catch { }
    }
    return $false
}

function Get-EmsVersion {
    try { return "$((Get-Content -LiteralPath (Join-Path $InstallFolder 'VERSION.json') -Raw -Encoding UTF8 -ErrorAction Stop | ConvertFrom-Json).version)" }
    catch { return 'unknown (no VERSION.json in the install folder)' }
}

# --------------------------------------------------------------------- run
$exit = 2
try {
    if (-not $Resume) {
        $settings = @{}
        foreach ($n in 'Database', 'InstallFolder', 'Days', 'Meters', 'ApiPort', 'HealthPort', 'SimPort', 'ControlPort', 'DbHost', 'DbPort', 'DbUser',
            'DbPasswordFile', 'DbService', 'PsqlPath', 'SimExe', 'ApiUser', 'ApiPasswordFile', 'ServiceHook', 'MinutesPerDay', 'MaxRunMinutes', 'MaxMemoryMB', 'StepTimeoutSeconds') { $settings[$n] = Get-Variable -Name $n -ValueOnly }
        Log "rehearsal ($mode) in $RunFolder"
        Log (Get-StopListText $DbService -Simulated:($mode -eq 'Simulated'))
        Set-Step 'start of the run'
        if ($mode -eq 'Real') {
            $rows = Invoke-Sql 'SELECT datname FROM pg_database WHERE NOT datistemplate;'
            $names = @($rows | ForEach-Object { $_[0] })
            $other = Get-OtherDatabaseProblem $names $Database
            if ($other) { throw $other }
        }
        Start-Sim
        # a short test compares whole hours that begin before the first mark, so the meters stay still from the start
        if ($MinutesPerDay -ne 1440) { Set-SimLoad '0' }
        # everything must be healthy before the first drill
        $ready = $false
        for ($i = 0; $i -lt 60 -and -not $ready; $i++) {
            $m = Get-Metrics
            $ready = ($m -and $m.dbUp -eq 1 -and $m.online -eq $Meters -and (Test-ApiHealth))
            if (-not $ready) { Start-Sleep -Seconds 3 }
        }
        if (-not $ready) { throw "not ready: the collector must be running with $Meters meters online and the database up, and the API healthy" }
        $differences = @(Get-JobDifference @((Get-TimedJobs) | ForEach-Object { if ($_.table) { "$($_.name) on $($_.table)" } else { $_.name } }))
        if ($differences.Count) { throw "the timed jobs of the database are not those of this version: $($differences -join '; '). Use a fresh install of this version." }
        if ($ApiUser) { Connect-Api }
        $null = Get-Api "/energy/nodes?deviceId=mtr-10&from=$(Format-Utc (Get-HourFloor ([datetime]::UtcNow)))&to=$(Format-Utc (Get-HourFloor ([datetime]::UtcNow).AddHours(1)))&grain=hour"
        $foreign = Get-ForeignList
        if ($foreign.Count) { throw "the database holds meters that are not the simulated ones: $($foreign -join ', '). Use a clean rehearsal database." }
        $now = [datetime]::UtcNow
        $state = [pscustomobject]@{
            mode = $mode; computerName = $env:COMPUTERNAME; startUtc = Format-Utc $now; endUtc = $null; finished = $false
            lastHeartbeatUtc = Format-Utc $now; markA = (New-EnergyMark -NowUtc $now -Short ($MinutesPerDay -ne 1440)); markB = $null; unplannedRestarts = @(); resumes = @(); settings = $settings; limits = $lim; drills = $schedule
        }
        Save-State
        $state = Read-RunState $StateFile
    } else {
        Set-Step 'continuing the run'
        $boot = (Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToUniversalTime()
        $r = Resolve-Resume -State $state -NowUtc ([datetime]::UtcNow) -BootUtc $boot -UnexpectedShutdown (Test-UnexpectedShutdown $boot)
        Log 'rehearsal continues'
        Log (Get-StopListText $DbService -Simulated:($mode -eq 'Simulated'))
        # a power cut can leave samples.csv without a line end: the next sample starts on its own line
        if (Test-Path -LiteralPath $SamplesFile) { Add-Content -LiteralPath $SamplesFile -Value '' -Encoding ascii }
        foreach ($msg in $r.Messages) { Log $msg }
        Start-Sim
        Restore-All $r.Restore
        # asked again: a database may have been added since the start, and a later drill stops the whole server
        $problem = Get-ResumeServerProblem -Mode $mode -Ended ([bool]$state.endUtc) -Database $Database -Tries 60 -WaitSeconds 5 `
            -Names { $rows = Invoke-Sql 'SELECT datname FROM pg_database WHERE NOT datistemplate;'; $rows | ForEach-Object { $_[0] } } `
            -ServiceProblem { Get-ThisServiceProblem } `
            -OnWait { param($try) if ($try % 6 -eq 0) { Log 'waiting for the database. Do not close this window.' } }
        if ($problem) { throw $problem }
        Save-State
    }
    # registered again on every -Resume, so the next restart is still followed by a continuation
    if ($mode -eq 'Real') {
        # continue by itself when the same user signs in again after a restart
        $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoExit -NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`" -Resume -RunFolder `"$RunFolder`""
        $who = [Security.Principal.WindowsIdentity]::GetCurrent().Name
        $trigger = New-ScheduledTaskTrigger -AtLogOn -User $who
        $principal = New-ScheduledTaskPrincipal -UserId $who -LogonType Interactive -RunLevel Highest
        $set = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([timespan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
        $null = Register-ScheduledTask -TaskName $ResumeTask -Action $action -Trigger $trigger -Principal $principal -Settings $set -Force
    }

    if ($mode -eq 'Real') { Log 'Leave this window open. Do not let the PC sleep.' }
    $lastSample = [datetime]::MinValue; $lastBeat = [datetime]::MinValue
    $total = $Days * $MinutesPerDay
    $deadline = $null
    while ($true) {
        $now = [datetime]::UtcNow
        Set-Step 'one round of sampling and drills'
        if (($now - $lastSample).TotalSeconds -ge $lim.SampleSeconds) { Write-Sample; $lastSample = $now }
        if (-not $state.endUtc) {
            try { Step-Mark $state.markA } catch { Log "could not reach the simulator, will try again: $($_.Exception.Message)" }
            try { Step-Drills } catch { Log "drill step failed, will try again: $($_.Exception.Message)" }
            $open = @($state.drills | Where-Object { 'pending', 'active', 'recovering' -contains $_.status })
            if (($now - (ConvertTo-Utc $state.startUtc)).TotalMinutes -ge $total -and -not $open.Count -and $state.markA.done) {
                if (-not $state.markB) {
                    $state.markB = New-EnergyMark -NowUtc $now -Short ($MinutesPerDay -ne 1440) -Hold:($MinutesPerDay -ne 1440)
                    Log "drills and running time are over; the meters are held still around $($state.markB.at) to write down their counters"
                    Save-State
                }
                try { Step-Mark $state.markB } catch { Log "could not reach the simulator, will try again: $($_.Exception.Message)" }
                if ($state.markB.done) {
                    $state.endUtc = Format-Utc ([datetime]::UtcNow)
                    Save-State
                    Log "waiting $($lim.SettleMinutes) min for the energy figures to settle"
                }
            }
        } else {
            if (-not $deadline) { $deadline = (ConvertTo-Utc $state.endUtc).AddMinutes($lim.SettleMinutes) }
            if ($now -ge $deadline) { break }
        }
        if (($now - $lastBeat).TotalSeconds -ge 10) { $state.lastHeartbeatUtc = Format-Utc $now; Save-State; $lastBeat = $now }
        Start-Sleep -Seconds 1
    }

    Set-Step 'working out the result'
    $checks = Get-Checks
    $overall = Get-OverallVerdict $checks
    $info = @{ Mode = $mode; Computer = $env:COMPUTERNAME; Database = $Database; Meters = $Meters; Days = $Days; Start = $state.startUtc; End = $state.endUtc; Skipped = $script:SkippedSamples; Drills = $state.drills; Disk = $script:DiskText
        Resumes = $(if ($state.PSObject.Properties['resumes']) { $state.resumes }); Version = (Get-EmsVersion) }
    Write-Flushed (Join-Path $RunFolder 'result.md') (New-ResultText -Checks $checks -Info $info -Limits $lim -EnergyRows $script:EnergyRows)
    Write-Flushed (Join-Path $RunFolder 'result.json') ([ordered]@{ overall = $overall; mode = $mode; checks = $checks; energy = @($script:EnergyRows); limits = $lim; skippedSamples = $script:SkippedSamples; version = $info.Version; drills = $info.Drills; resumes = @($info.Resumes); disk = $script:DiskText } | ConvertTo-Json -Depth 5)
    $state.finished = $true
    Save-State
    Remove-Item -LiteralPath (Join-Path $RunFolder 'api-login.dat'), (Join-Path $RunFolder 'query.sql') -Force -ErrorAction SilentlyContinue
    if ($mode -eq 'Real') { Unregister-ScheduledTask -TaskName $ResumeTask -Confirm:$false -ErrorAction SilentlyContinue }
    Write-Host ''
    foreach ($c in $checks) { Log ('{0,-11} {1}: {2}' -f $c.verdict, $c.name, $c.detail) }
    Log "OVERALL: $overall. Result file: $(Join-Path $RunFolder 'result.md')"
    $exit = if ($overall -eq 'PASS') { 0 } else { 1 }
} catch {
    Log "STOPPED: $($_.Exception.Message) ($($_.InvocationInfo.ScriptLineNumber))"
    if ($script:LimitHit) { $exit = 3 }
} finally {
    # leave nothing switched off; the state file keeps what is needed for -Resume
    if ($state -and -not $state.finished) {
        [RehearsalGuard]::Step('putting back what a drill stopped', 300)
        Restore-All @($state.drills | Where-Object { $_.status -eq 'active' })
    }
    Stop-Sim
    [RehearsalGuard]::Stop()
    $mutex.ReleaseMutex()
}
exit $exit
