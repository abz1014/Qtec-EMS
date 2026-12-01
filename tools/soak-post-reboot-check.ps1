#Requires -Version 5.1
<#
.SYNOPSIS
  Post-reboot check for the Phase 2a soak (F6 auto-start, F8d reboot part).

.DESCRIPTION
  Run it after YOU rebooted the PC (soak-run.ps1 never reboots). It
    - verifies the collector service auto-started (Get-Service + System event log 7036
      "entered the running state" entries since boot),
    - checks healthz 200 and that new counter rows keep arriving,
    - reports whether emssim is running (it is NOT a service: start it by hand, command printed),
    - finds reboot_start (shutdown event or -RebootStart) and reboot_end (first service_start
      event after boot) and runs db\scripts\soak_check.sql over run_start .. now,
    - appends a "Post-reboot check" section to the results.md of the latest soak run.
  -IgnoreBootCheck is for tests only. Does not need elevation (reading the System log and psql are enough). Never prints passwords.

.PARAMETER RunDir
  Soak output folder (default: the path in C:\ProgramData\QtecEMS\soak\latest.txt).
.PARAMETER RebootStart
  Time the reboot was issued (anything [datetime] parses). Default: the last System log
  event 1074 (shutdown initiated) before boot, else the boot time minus 2 minutes.
.PARAMETER SecretsPath
  dev-db-secrets.txt (POSTGRES_PASSWORD=...). Default %USERPROFILE%\.qtech-ems\dev-db-secrets.txt.
.PARAMETER WaitSeconds
  How long to wait for new rows after the check starts (default 150: rows arrive on the minute tick).

.EXAMPLE
  & D:\Qtec-EMS\tools\soak-post-reboot-check.ps1
#>
[CmdletBinding()]
param(
    [string]$RunDir,
    [string]$RebootStart,
    [string]$SecretsPath,
    [int]$WaitSeconds = 150,
    [string]$SimExe = 'D:\Qtec-EMS\edge\collector\dist\emssim-windows-amd64.exe',
    [string]$DbName = 'ems_dev',
    [switch]$IgnoreBootCheck
)
$ErrorActionPreference = 'Stop'
$ci = [Globalization.CultureInfo]::InvariantCulture
$RepoRoot  = Split-Path -Parent $PSScriptRoot
$SqlFile   = Join-Path $RepoRoot 'db\scripts\soak_check.sql'
$SvcName   = 'QtechEmsCollector'
$PgRoot    = 'C:\Program Files\PostgreSQL\17'
$QRoot     = Join-Path $env:ProgramData 'QtecEMS'
$Health    = 'http://127.0.0.1:9108'

function Log([string]$m) { Write-Host ("{0} {1}" -f (Get-Date).ToString('HH:mm:ss'), $m) }
function IsoS([datetime]$d) { $d.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ') }
function Invoke-Native {
    param([string]$File, [string[]]$ArgList = @())
    $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    try { $out = & $File @ArgList 2>&1 | ForEach-Object { "$_" }; $code = $LASTEXITCODE } catch { $out = @("$_"); $code = 255 } finally { $ErrorActionPreference = $prev }
    return @{ Code = $code; Out = (@($out) -join "`n").TrimEnd() }
}
function Get-Secret {
    $c = @(); if ($SecretsPath) { $c += $SecretsPath }; if ($env:USERPROFILE) { $c += (Join-Path $env:USERPROFILE '.qtech-ems\dev-db-secrets.txt') }
    $c += @(Get-ChildItem 'C:\Users' -Directory -ErrorAction SilentlyContinue | ForEach-Object { Join-Path $_.FullName '.qtech-ems\dev-db-secrets.txt' })
    foreach ($p in $c) {
        if (Test-Path $p) {
            foreach ($line in Get-Content $p) { if ($line -match '^\s*POSTGRES_PASSWORD\s*=\s*(.*?)\s*$') { return $Matches[1] } }
        }
    }
    throw 'POSTGRES_PASSWORD not found (use -SecretsPath)'
}
function Invoke-Psql([string[]]$Extra) {
    $psql = (Get-Command psql -ErrorAction SilentlyContinue); $psql = if ($psql) { $psql.Source } else { Join-Path $PgRoot 'bin\psql.exe' }
    $env:PGPASSWORD = Get-Secret
    try { return Invoke-Native $psql (@('-h', '127.0.0.1', '-p', '5432', '-U', 'postgres', '-d', $DbName, '-X', '-w') + $Extra) }
    finally { Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue }
}
function Query-Rows([string]$Sql) {
    $r = Invoke-Psql @('-A', '-t', '-F', '|', '-v', 'ON_ERROR_STOP=1', '-c', ($Sql -replace '\s+', ' '))
    if ($r.Code -ne 0) { throw "psql failed: $($r.Out)" }
    $rows = @(); foreach ($l in ($r.Out -split "`n")) { if ($l.Trim()) { $rows += , @($l.Trim() -split '\|') } }
    return , $rows
}
function Get-Healthz {
    try { $r = Invoke-WebRequest "$Health/healthz" -UseBasicParsing -TimeoutSec 5; return [int]$r.StatusCode }
    catch { if ($_.Exception.Response) { return [int]$_.Exception.Response.StatusCode } else { return 0 } }
}

# ---- locate the run
if (-not $RunDir) {
    $lat = Join-Path $QRoot 'soak\latest.txt'
    if (-not (Test-Path $lat)) { Write-Host "No -RunDir given and $lat not found." -ForegroundColor Red; exit 2 }
    $RunDir = (Get-Content $lat -TotalCount 1).Trim()
}
$stateF = Join-Path $RunDir 'state.json'; $resF = Join-Path $RunDir 'results.md'
if (-not (Test-Path $stateF)) { Write-Host "state.json not found in $RunDir (did the soak run finish?)" -ForegroundColor Red; exit 2 }
$state = Get-Content $stateF -Raw | ConvertFrom-Json
$runStart = [datetime]::Parse($state.run_start, $ci, 'RoundtripKind').ToUniversalTime()
Log "run folder: $RunDir ; run_start $(IsoS $runStart)"

$L = New-Object System.Collections.ArrayList
function W([string]$s) { [void]$L.Add($s); Write-Host "  $s" }
$fail = @()

# ---- boot time and reboot_start
$boot = (Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToUniversalTime()
if ($boot -lt $runStart) {
    Write-Host "The PC was last booted at $(IsoS $boot), before the soak start ($(IsoS $runStart)): it has not been rebooted since the run. Reboot first, or use -IgnoreBootCheck (test only)." -ForegroundColor Red
    if (-not $IgnoreBootCheck) { exit 2 }
}
$rb = $null
if ($RebootStart) { $rb = ([datetime]::Parse($RebootStart)).ToUniversalTime() }
else {
    try {
        $e = Get-WinEvent -FilterHashtable @{ LogName = 'System'; Id = 1074; StartTime = $boot.AddHours(-1).ToLocalTime(); EndTime = $boot.ToLocalTime() } -MaxEvents 1 -ErrorAction Stop
        $rb = $e.TimeCreated.ToUniversalTime()
    } catch { $rb = $boot.AddMinutes(-2) }
}
Log "boot $(IsoS $boot); reboot_start $(IsoS $rb)"

W ''
W "## Post-reboot check ($(IsoS (Get-Date)))"
W "- Boot time (UTC): $(IsoS $boot); reboot_start used: $(IsoS $rb)"

# ---- service auto-started
$svc = Get-Service -Name $SvcName -ErrorAction SilentlyContinue
$svcStatus = if ($svc) { "$($svc.Status)" } else { 'NotInstalled' }
$startType = try { "$((Get-CimInstance Win32_Service -Filter "Name='$SvcName'").StartMode)" } catch { '?' }
$runAt = $null
try {
    $ev = @(Get-WinEvent -FilterHashtable @{ LogName = 'System'; Id = 7036; StartTime = $boot.ToLocalTime() } -ErrorAction Stop |
        Where-Object { $_.Message -match [regex]::Escape($SvcName) -or $_.Message -match 'Q-?Tech' } | Sort-Object TimeCreated)
    $running = @($ev | Where-Object { $_.Message -match 'running' } | Select-Object -First 1)
    if ($running.Count) { $runAt = $running[0].TimeCreated.ToUniversalTime() }
    W "- Event 7036 entries since boot for ${SvcName}: $($ev.Count)"
    foreach ($x in $ev | Select-Object -First 4) { W ("  - {0}: {1}" -f (IsoS $x.TimeCreated), ($x.Message -replace '\s+', ' ')) }
} catch { W "- Event 7036 query: no entries or not readable ($($_.Exception.Message))" }
W "- Service status: $svcStatus (start mode $startType); entered running state at: $(if ($runAt) { IsoS $runAt } else { 'not seen in event log' })"
$autoOk = ($svcStatus -eq 'Running') -and ($startType -eq 'Auto') -and ($null -ne $runAt)
if (-not $autoOk) { $fail += 'F6 auto-start: service not Running / not Auto / no 7036 running event since boot' }

# ---- health + rows arriving
$hc = Get-Healthz
W "- healthz: HTTP $hc"
if ($hc -ne 200) { $fail += "healthz not 200 (HTTP $hc)" }
$cnt0 = $null; $cnt1 = $null
try {
    $cnt0 = [long](Query-Rows "SELECT count(*) FROM counter_reading WHERE time > '$(IsoS $boot)'::timestamptz")[0][0]
    Log "waiting up to $WaitSeconds s for new counter_reading rows (minute tick)..."
    $end = (Get-Date).AddSeconds($WaitSeconds)
    do { Start-Sleep -Seconds 5; $cnt1 = [long](Query-Rows "SELECT count(*) FROM counter_reading WHERE time > '$(IsoS $boot)'::timestamptz")[0][0] } while ($cnt1 -le $cnt0 -and (Get-Date) -lt $end)
    W "- counter_reading rows since boot: $cnt0 -> $cnt1 ($(if ($cnt1 -gt $cnt0) { 'rows are arriving' } else { 'NO new rows' }))"
    if ($cnt1 -le $cnt0) { $fail += 'no new counter_reading rows after the reboot' }
} catch { W "- rows check failed: $($_.Exception.Message)"; $fail += 'rows check failed' }

# ---- emssim
$sim = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -like 'emssim*' })
$portUp = $false; $c = New-Object Net.Sockets.TcpClient
try { $ar = $c.BeginConnect('127.0.0.1', 5020, $null, $null); $portUp = $ar.AsyncWaitHandle.WaitOne(1000) -and $c.Connected } catch { } finally { $c.Close() }
if ($portUp) { W "- emssim: answering on 127.0.0.1:5020 (PIDs: $(($sim | ForEach-Object { $_.Id }) -join ','))" }
else {
    $simState = Join-Path (Split-Path $RunDir -Parent) 'emssim-state.json'
    $simCmd = "& '$SimExe' -listen 127.0.0.1:5020 -units 10,11,12,13 -control 127.0.0.1:5021 -state '$simState'"
    W '- emssim: NOT running (it is not a service). Start it by hand; with -state the counters continue (no counter_reset), the collector reports comm_fail until then:'
    W ('  `{0}`' -f $simCmd)
    Write-Host "  >>> start emssim now (own console):  $simCmd" -ForegroundColor Yellow
}

# ---- reboot_end and soak_check
$rbEnd = $null
try {
    $q = Query-Rows "SELECT min(time) FROM event WHERE kind='service_start' AND time > '$(IsoS $rb)'::timestamptz"
    if ($q.Count -and $q[0][0]) { $rbEnd = [datetime]::Parse($q[0][0] + '+00', $ci, 'AssumeUniversal').ToUniversalTime() }
} catch { W "- reboot_end query failed: $($_.Exception.Message)" }
if (-not $rbEnd) { $fail += 'no service_start event after the reboot'; $rbEnd = $boot.AddMinutes(5) }
W "- reboot window for SQL: reboot_start $(IsoS $rb) .. reboot_end (first service_start) $(IsoS $rbEnd)"
$runEnd = (Get-Date).ToUniversalTime().AddMinutes(1)
$prev = if ($state.params) { "$($state.params)" } else { '' }
$vars = @('-v', "run_start=$(IsoS $runStart)", '-v', "run_end=$(IsoS $runEnd)", '-v', 'slow_interval_s=60', '-v', "reboot_start=$(IsoS $rb.AddSeconds(-1))", '-v', "reboot_end=$(IsoS $rbEnd.AddSeconds(1))")
# re-use the other windows of the run (modbus_out, pg_out, restart, extra_excl) from its recorded parameter line
foreach ($m in [regex]::Matches($prev, '(modbus_out|pg_out|restart|extra_excl)_(start|end)=(\S+)')) { $vars += @('-v', ("{0}_{1}={2}" -f $m.Groups[1].Value, $m.Groups[2].Value, $m.Groups[3].Value)) }
$out = Join-Path $RunDir ('soak_check_post_reboot-{0}.txt' -f (Get-Date -Format 'yyyyMMdd-HHmm'))
$r = Invoke-Psql (@('-v', 'ON_ERROR_STOP=1') + $vars + @('-f', $SqlFile))
Set-Content -Path $out -Value ("-- parameters: " + (($vars | Where-Object { $_ -ne '-v' }) -join ' ') + "`n" + $r.Out)
if ($r.Code -ne 0) { $fail += 'soak_check.sql failed'; W "- soak_check.sql FAILED (exit $($r.Code)), see $out" }
else {
    function Rows([string]$prefix) {
        foreach ($c in [regex]::Split($r.Out, '(?m)^=== ')) {
            if ($c.StartsWith($prefix)) { $n = 0; foreach ($mm in [regex]::Matches($c, '\((\d+) rows?\)')) { $n += [int]$mm.Groups[1].Value }; return $n }
        }
        return $null
    }
    $gaps = Rows '1. GAPS'; $dup = Rows '2. DUPLICATES'; $dup2 = Rows '2b.'; $dup3 = Rows '2c.'
    $c5 = ''; foreach ($c in [regex]::Split($r.Out, '(?m)^=== ')) { if ($c.StartsWith('5. COUNTER')) { $c5 = $c } }
    $unexpl = ([regex]::Matches($c5, '(?m)\|\s*f\s*$')).Count
    W "- soak_check over run_start..now with reboot window: gaps(1)=$gaps, duplicates(2/2b/2c)=$dup/$dup2/$dup3, unexplained counter decreases(5)=$unexpl; full output: $(Split-Path $out -Leaf)"
    W '- Expected after a reboot: comm_fail rows between boot and the emssim start (explained). If emssim was started without -state, counter_reset events are explained too.'
    if ($gaps -ne 0) { $fail += "gaps outside excluded windows: $gaps" }
    if ($dup -ne 0 -or $dup2 -ne 0 -or $dup3 -ne 0) { $fail += 'duplicates present' }
    if ($unexpl -ne 0) { $fail += "unexplained counter decreases: $unexpl" }
    try {
        $se = Query-Rows "SELECT to_char(time AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS'), kind FROM event WHERE kind IN ('service_stop','service_start') AND time >= '$(IsoS $rb.AddMinutes(-5))'::timestamptz ORDER BY time"
        W ('- service_stop/service_start events around the reboot (UTC): ' + (($se | ForEach-Object { "$($_[0]) $($_[1])" }) -join '; '))
    } catch { }
}

W ''
W "**F6 (auto start after reboot): $(if ($autoOk -and $hc -eq 200) { 'PASS' } else { 'FAIL' })**   **F8d (reboot part: no duplicates, service_start event, rows continue): $(if ($fail.Count -eq 0) { 'PASS' } else { 'FAIL' })**"
if ($fail.Count) { foreach ($f in $fail) { W "- FAIL: $f" } }

if (Test-Path $resF) { Add-Content -Path $resF -Value $L -Encoding UTF8; Log "appended to $resF" }
else { Set-Content -Path (Join-Path $RunDir 'post-reboot.md') -Value $L -Encoding UTF8; Log "results.md not found; wrote post-reboot.md" }
if ($fail.Count) { exit 1 } else { exit 0 }
