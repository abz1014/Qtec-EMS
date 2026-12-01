#Requires -Version 5.1
<#
.SYNOPSIS
  Unattended driver for the Phase 2a 8-hour soak test (task T22, docs/soak-test-2a.md).

.DESCRIPTION
  Start it ONCE from an elevated PowerShell after tools\dev-admin-setup.ps1 has run
  and the collector service is up. It then, without any further input:
    - runs preflight (service, healthz db=true, emssim on 5020, time sync, versions, git HEAD),
    - executes the disruption timeline (offsets from start, see -Compressed):
        T+0:30  all emssim units offline ("alloff" on the emssim control port
                127.0.0.1:5021) for 5 min, then "allon" (simulated cable pull;
                meter counters are NOT reset)
        T+1:00  postgresql-x64-17 stopped for 30 min, then started
        T+2:00  Restart-Service QtechEmsCollector
        T+2:30  PC reboot: NOT done by this script (recorded as deferred; run
                tools\soak-post-reboot-check.ps1 after you reboot)
        T+3:00  "pf 11 lead" for 5 min, then "pf 11 lag" (F8e from sample rows)
        T+3:30  "gap 10 on", left on to the end (F8f: block_split event, tags good)
        T+4:30  collector service process killed, SCM must restart it within 30 s
    - captures /metrics with a label before every stop and samples every 30 min,
    - writes exact UTC start/end of every disruption to disruptions.csv,
    - at the end runs db\scripts\soak_check.sql, evaluates PASS/FAIL and writes
      results.md (template of soak doc section 10), exit code 0 (no FAIL) or 1.
  Everything is in -OutDir. Stopped services / emssim are always restarted in a
  finally block. Passwords are read from the secrets file into the process
  environment of psql only and never printed.

.PARAMETER DurationHours
  Soak length (default 8).
.PARAMETER Compressed
  Scale all timeline offsets and durations by 1/60 (8 h -> 8 min). Test mode:
  outage lengths have a floor, memory rule is reported but not judged.
.PARAMETER DryRun
  Print the planned timeline with computed timestamps and read-only probes; change nothing.
.PARAMETER OutDir
  Default C:\ProgramData\QtecEMS\soak\<yyyyMMdd-HHmm>.
.PARAMETER SecretsPath
  dev-db-secrets.txt (POSTGRES_PASSWORD=...). Default %USERPROFILE%\.qtech-ems\dev-db-secrets.txt,
  then the single other profile under C:\Users that has one (elevated RunAs as another account).
.PARAMETER NoServiceControl
  Test mode: never touch Windows services (PostgreSQL, collector); those steps are
  logged as SIMULATED. emssim is still really killed and restarted. No elevation needed.
.PARAMETER KillSimAt
  Optional extra test (default 0 = off): minutes from start (full scale) at which the emssim
  PROCESS is killed for 2 min and restarted with its saved state (counters must not reset).
.PARAMETER SkipPreflight
  Continue even if preflight checks fail (test mode, collector not installed yet).

.EXAMPLE
  Set-ExecutionPolicy -Scope Process Bypass; & D:\Qtec-EMS\tools\soak-run.ps1 -DryRun
  & D:\Qtec-EMS\tools\soak-run.ps1                      # the real 8 h run (elevated)
  & D:\Qtec-EMS\tools\soak-run.ps1 -Compressed -NoServiceControl -SkipPreflight
#>
[CmdletBinding()]
param(
    [double]$DurationHours = 8,
    [switch]$Compressed,
    [switch]$DryRun,
    [string]$OutDir,
    [string]$SecretsPath,
    [switch]$NoServiceControl,
    [switch]$SkipPreflight,
    [string]$SimExe = 'D:\Qtec-EMS\edge\collector\dist\emssim-windows-amd64.exe',
    [string]$SimListen = '127.0.0.1:5020',
    [string]$SimUnits = '10,11,12,13',
    [string]$SimControl = '127.0.0.1:5021',
    [double]$KillSimAt = 0,
    [string]$DbName = 'ems_dev'
)

$ErrorActionPreference = 'Stop'
$ci = [Globalization.CultureInfo]::InvariantCulture

# ----------------------------------------------------------------- constants
$RepoRoot   = Split-Path -Parent $PSScriptRoot
$SqlFile    = Join-Path $RepoRoot 'db\scripts\soak_check.sql'
$PgService  = 'postgresql-x64-17'
$PgRoot     = 'C:\Program Files\PostgreSQL\17'
$SvcName    = 'QtechEmsCollector'
$QRoot      = Join-Path $env:ProgramData 'QtecEMS'
$SvcExe     = Join-Path $QRoot 'bin\collector.exe'
$SvcConfig  = Join-Path $QRoot 'config\site.yaml'
$SvcLogs    = Join-Path $QRoot 'logs'
$HealthBase = 'http://127.0.0.1:9108'
$PgHost     = '127.0.0.1'
$PgPort     = 5432
$SimPort    = [int]($SimListen.Split(':')[-1])
$CtlPort    = [int]($SimControl.Split(':')[-1])
$Scale      = if ($Compressed) { 1.0 / 60.0 } else { 1.0 }
$TotalSpan  = [TimeSpan]::FromHours($DurationHours * $Scale)
$SampleEvery = [TimeSpan]::FromMinutes(30 * $Scale)
if ($SampleEvery.TotalSeconds -lt 10) { $SampleEvery = [TimeSpan]::FromSeconds(10) }
$DrainLimitS = if ($Compressed) { 120 } else { 600 }      # buffer must reach 0 within this after PG start
$StampName  = Get-Date -Format 'yyyyMMdd-HHmm'
if (-not $OutDir) { $OutDir = Join-Path $QRoot "soak\$StampName" }
$SimState = Join-Path (Split-Path $OutDir -Parent) 'emssim-state.json'     # shared by all runs and by the post-reboot restart

# ------------------------------------------------------------------- helpers
function UtcNow { [DateTime]::UtcNow }
function Iso($d) { if ($null -eq $d) { '' } else { ([datetime]$d).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ') } }
function IsoS([datetime]$d) { $d.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ') }
function Log([string]$m) { Write-Host ("{0} {1}" -f (UtcNow).ToString('HH:mm:ss'), $m) }
function Head([string]$m) { Write-Host ''; Write-Host "=== $m ===" -ForegroundColor Cyan }
function HM([TimeSpan]$t) { if ($Compressed) { '{0}m{1:00}s' -f [int][math]::Floor($t.TotalMinutes), $t.Seconds } else { '{0}:{1:00}' -f [int][math]::Floor($t.TotalHours), $t.Minutes } }

function Test-Elevated {
    $p = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
    return $p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

# Runs a native command; never throws on non-zero exit. Returns @{Code; Out}.
function Invoke-Native {
    param([string]$File, [string[]]$ArgList = @())
    $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    try { $out = & $File @ArgList 2>&1 | ForEach-Object { "$_" }; $code = $LASTEXITCODE }
    catch { $out = @("$_"); $code = 255 }
    finally { $ErrorActionPreference = $prev }
    return @{ Code = $code; Out = (@($out) -join "`n").TrimEnd() }
}

function Sleep-Until([datetime]$utc) {
    while ($true) {
        $left = ($utc - (UtcNow)).TotalMilliseconds
        if ($left -le 0) { return }
        Start-Sleep -Milliseconds ([int][math]::Min($left, 1000))
    }
}

# ---- secrets / psql ----------------------------------------------------------
$script:Secrets = $null
function Resolve-SecretsPath {
    $c = @()
    if ($SecretsPath) { $c += $SecretsPath }
    if ($env:USERPROFILE) { $c += (Join-Path $env:USERPROFILE '.qtech-ems\dev-db-secrets.txt') }
    foreach ($p in $c) { if (Test-Path $p) { return $p } }
    $other = @(Get-ChildItem 'C:\Users' -Directory -ErrorAction SilentlyContinue |
        ForEach-Object { Join-Path $_.FullName '.qtech-ems\dev-db-secrets.txt' } | Where-Object { Test-Path $_ })
    if ($other.Count -eq 1) { return $other[0] }
    return $null
}
function Get-Secrets {
    if ($script:Secrets) { return $script:Secrets }
    $p = Resolve-SecretsPath
    if (-not $p) { throw 'secrets file not found (use -SecretsPath)' }
    $h = @{}
    foreach ($line in Get-Content $p) {
        if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$') { $h[$Matches[1]] = $Matches[2] }
    }
    if (-not $h.ContainsKey('POSTGRES_PASSWORD') -or [string]::IsNullOrEmpty($h['POSTGRES_PASSWORD'])) { throw "POSTGRES_PASSWORD missing in secrets file" }
    $script:Secrets = $h
    return $h
}
function Get-PsqlPath {
    $c = Get-Command psql -ErrorAction SilentlyContinue
    if ($c) { return $c.Source }
    $f = Join-Path $PgRoot 'bin\psql.exe'
    if (Test-Path $f) { return $f }
    throw "psql not found on PATH or at $f"
}
# psql as superuser postgres against ems_dev. Password only in this process' environment.
function Invoke-Psql([string[]]$Extra) {
    $a = @('-h', $PgHost, '-p', "$PgPort", '-U', 'postgres', '-d', $DbName, '-X', '-w') + $Extra
    $env:PGPASSWORD = (Get-Secrets)['POSTGRES_PASSWORD']
    try { return Invoke-Native (Get-PsqlPath) $a } finally { Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue }
}
# One single-line query -> array of string[] rows (pipe separated). Throws on error.
function Query-Rows([string]$Sql) {
    $r = Invoke-Psql @('-A', '-t', '-F', '|', '-v', 'ON_ERROR_STOP=1', '-c', ($Sql -replace '\s+', ' '))
    if ($r.Code -ne 0) { throw "psql failed: $($r.Out)" }
    $rows = @()
    foreach ($l in ($r.Out -split "`n")) { if ($l.Trim()) { $rows += , @($l.Trim() -split '\|') } }
    return , $rows
}

# ---- health / metrics --------------------------------------------------------
function Get-Health {
    try {
        $r = Invoke-WebRequest "$HealthBase/healthz" -UseBasicParsing -TimeoutSec 5
        $db = $null; try { $db = [bool]((ConvertFrom-Json $r.Content).db) } catch { }
        return @{ Code = [int]$r.StatusCode; Db = $db; Body = $r.Content }
    } catch {
        $resp = $_.Exception.Response
        if ($resp) { return @{ Code = [int]$resp.StatusCode; Db = $null; Body = '' } }
        return @{ Code = 0; Db = $null; Body = '' }
    }
}
function Get-MetricsText {
    try {
        $t = (Invoke-WebRequest "$HealthBase/metrics" -UseBasicParsing -TimeoutSec 5).Content
        if ($t -is [byte[]]) { $t = [Text.Encoding]::UTF8.GetString($t) }
        return $t
    } catch { return $null }
}
function Get-M($text, $re) {
    $mm = [regex]::Match($text, "(?m)^$re\s+(\S+)")
    if ($mm.Success) { [double]::Parse($mm.Groups[1].Value, $ci) } else { $null }
}
function Sum-M($text, $re) {
    $s = 0.0; $found = $false
    foreach ($mm in [regex]::Matches($text, "(?m)^$re\s+(\S+)")) { $s += [double]::Parse($mm.Groups[1].Value, $ci); $found = $true }
    if ($found) { $s } else { $null }
}
function Fmt($v) { if ($null -eq $v) { '' } else { ([double]$v).ToString('0.###', $ci) } }

# ---- sampling (same columns as soak-sample.ps1 in the soak doc, section 4) -----
$MemCols = 'ts_local,ts_utc,label,up,process_start_unix,rss_bytes,heap_inuse_bytes,goroutines,enq_counter,enq_sample,enq_event,written_live_counter,written_backfill_counter,buffer_rows,buffer_dropped,db_up,db_write_errors,devices_online'
$script:Samples = New-Object System.Collections.ArrayList     # parsed copies for the live evaluation
function Take-Sample([string]$label) {
    $now = Get-Date
    $nowU = $now.ToUniversalTime()
    $head = '{0},{1},{2}' -f $now.ToString('yyyy-MM-dd HH:mm:ss zzz'), $nowU.ToString('yyyy-MM-ddTHH:mm:ssZ'), $label
    $t = Get-MetricsText
    $buf = $null; $dbup = $null
    if ($null -ne $t) {
        $buf = Sum-M $t 'ems_buffer_rows\{[^}]*\}'
        $dbup = Get-M $t 'ems_db_up'
        $row = @(
            1,
            (Get-M $t 'process_start_time_seconds'),
            (Get-M $t 'process_resident_memory_bytes'),
            (Get-M $t 'go_memstats_heap_inuse_bytes'),
            (Get-M $t 'go_goroutines'),
            (Get-M $t 'ems_rows_enqueued_total\{table="counter_reading"\}'),
            (Get-M $t 'ems_rows_enqueued_total\{table="sample"\}'),
            (Get-M $t 'ems_rows_enqueued_total\{table="event"\}'),
            (Get-M $t 'ems_rows_written_total\{path="live",table="counter_reading"\}'),
            (Get-M $t 'ems_rows_written_total\{path="backfill",table="counter_reading"\}'),
            $buf,
            (Sum-M $t 'ems_buffer_dropped_rows_total\{[^}]*\}'),
            $dbup,
            (Get-M $t 'ems_db_write_errors_total'),
            (Sum-M $t 'ems_device_online\{[^}]*\}')
        ) | ForEach-Object { Fmt $_ }
        $line = $head + ',' + ($row -join ',')
        if ($label -ne 'scheduled') {          # keep the raw /metrics text of every labelled capture
            $mf = Join-Path $MetricsDir ('{0}-{1}.txt' -f $nowU.ToString('yyyyMMddTHHmmss'), ($label -replace '[^A-Za-z0-9_-]', '_'))
            Set-Content -Path $mf -Value $t -Encoding ascii
        }
    } else {
        $line = $head + ',0' + (',' * 14)
    }
    Add-Content -Path $MemCsv -Value $line -Encoding ascii
    [void]$script:Samples.Add([pscustomobject]@{ TsUtc = $nowU; Label = $label; Up = ($null -ne $t); Buffer = $buf; DbUp = $dbup })
    Log ("sample [{0}] up={1} buffer_rows={2} db_up={3}" -f $label, ($null -ne $t), (Fmt $buf), (Fmt $dbup))
}

# Collector enqueues counter rows at the wall-clock minute tick: capture and stop inside seconds 10..40.
function Wait-SecondWindow {
    $s = (Get-Date).Second
    if ($s -lt 10) { Start-Sleep -Seconds (10 - $s) } elseif ($s -gt 40) { Start-Sleep -Seconds (70 - $s) }
}

# ---- emssim ------------------------------------------------------------------
function Test-Port([int]$Port) {
    $c = New-Object Net.Sockets.TcpClient
    try { $ar = $c.BeginConnect('127.0.0.1', $Port, $null, $null); if ($ar.AsyncWaitHandle.WaitOne(1000) -and $c.Connected) { $c.EndConnect($ar); return $true }; return $false }
    catch { return $false } finally { $c.Close() }
}
function Get-SimProcs { @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -like 'emssim*' }) }
function Stop-Sim {
    $p = Get-SimProcs
    if ($p.Count -and (Test-Port $CtlPort)) {       # graceful: q makes emssim save its counters
        try { $null = Sim-Cmd 'q'; $end = (Get-Date).AddSeconds(5); while ((Get-Date) -lt $end -and (Get-SimProcs).Count -gt 0) { Start-Sleep -Milliseconds 200 } } catch { Log "graceful emssim stop failed: $($_.Exception.Message)" }
        $p = Get-SimProcs | Where-Object { $true }
        if (-not $p) { return 1 }
    }
    foreach ($x in $p) { Log "killing emssim PID $($x.Id)"; Stop-Process -Id $x.Id -Force -ErrorAction SilentlyContinue }
    $end = (Get-Date).AddSeconds(10)
    while ((Get-Date) -lt $end -and ((Get-SimProcs).Count -gt 0 -or (Test-Port $SimPort))) { Start-Sleep -Milliseconds 300 }
    if (Test-Port $SimPort) { throw "port $SimPort still answers after killing emssim" }
    return $p.Count
}
function Start-Sim {
    if ((Test-Port $SimPort) -and (Test-Port $CtlPort)) { $x = @(Get-SimProcs); Log "emssim already listening on $SimPort (control $CtlPort)"; return $(if ($x.Count) { $x[0].Id } else { 0 }) }
    if (-not (Test-Path $SimExe)) { throw "emssim not found: $SimExe" }
    $tag = Get-Date -Format 'HHmmss'
    $o = Join-Path $OutDir "emssim-out-$tag.log"; $e = Join-Path $OutDir "emssim-err-$tag.log"; $in = Join-Path $OutDir 'emssim-stdin.txt'
    if (-not (Test-Path $in)) { Set-Content -Path $in -Value '' }
    $p = Start-Process -FilePath $SimExe -ArgumentList @('-listen', $SimListen, '-units', $SimUnits, '-control', $SimControl, '-state', $SimState) -WindowStyle Hidden -PassThru `
        -RedirectStandardInput $in -RedirectStandardOutput $o -RedirectStandardError $e
    $end = (Get-Date).AddSeconds(15)
    while ((Get-Date) -lt $end -and -not ((Test-Port $SimPort) -and (Test-Port $CtlPort))) { Start-Sleep -Milliseconds 300 }
    if (-not ((Test-Port $SimPort) -and (Test-Port $CtlPort))) { throw "emssim (PID $($p.Id)) did not listen on $SimListen / $SimControl within 15 s (see $e)" }
    Log "emssim started detached, PID $($p.Id)"
    return $p.Id
}

# One line to the emssim control port; returns the "ok ..." reply, throws on "err" or no answer.
function Sim-Cmd([string]$line) {
    $c = New-Object Net.Sockets.TcpClient
    try {
        $c.Connect('127.0.0.1', $CtlPort); $c.ReceiveTimeout = 5000; $c.SendTimeout = 5000
        $st = $c.GetStream()
        $w = New-Object IO.StreamWriter($st); $w.NewLine = "`n"; $w.WriteLine($line); $w.Flush()
        $reply = (New-Object IO.StreamReader($st)).ReadLine()
    } finally { $c.Close() }
    if ($null -eq $reply -or -not $reply.StartsWith('ok')) { throw "emssim control '$line' -> $reply" }
    Log "emssim <- '$line' : $reply"
    return $reply
}

# ---- services ----------------------------------------------------------------
function Get-SvcPid { try { [int](Get-CimInstance Win32_Service -Filter "Name='$SvcName'").ProcessId } catch { 0 } }
function SvcStatus([string]$n) { $s = Get-Service -Name $n -ErrorAction SilentlyContinue; if ($s) { "$($s.Status)" } else { 'NotInstalled' } }
function Wait-Healthy([int]$Seconds) {
    $end = (Get-Date).AddSeconds($Seconds)
    while ((Get-Date) -lt $end) { $h = Get-Health; if ($h.Code -eq 200) { return $true }; Start-Sleep -Seconds 2 }
    return $false
}

# ------------------------------------------------------------------ timeline
# Offsets/durations in minutes at full scale. Kind: sim | pg | restart | kill | deferred | manual
$Timeline = @(
    @{ Id = 1; Key = 'modbus_out';  Name = 'Modbus outage (emssim alloff/allon)'; OffMin = 30;  DurMin = 5;  Kind = 'sim' },
    @{ Id = 2; Key = 'pg_out';      Name = 'PG outage';                     OffMin = 60;  DurMin = 30; Kind = 'pg' },
    @{ Id = 3; Key = 'restart';     Name = 'Service restart';               OffMin = 120; DurMin = 0;  Kind = 'restart' },
    @{ Id = 4; Key = 'reboot';      Name = 'PC reboot';                     OffMin = 150; DurMin = 0;  Kind = 'deferred' },
    @{ Id = 6; Key = 'pf_lead';     Name = 'PF lead test (pf 11 lead/lag)'; OffMin = 180; DurMin = 5;  Kind = 'pf' },
    @{ Id = 7; Key = 'block_split'; Name = 'Block-split test (gap 10 on)';  OffMin = 210; DurMin = 0;  Kind = 'gap' },
    @{ Id = 8; Key = 'kill';        Name = 'Process kill';                  OffMin = 270; DurMin = 0;  Kind = 'kill' }
)
if ($KillSimAt -gt 0) { $Timeline += @{ Id = 10; Key = 'sim_kill'; Name = 'emssim process kill (-KillSimAt test)'; OffMin = $KillSimAt; DurMin = 2; Kind = 'simkill' } }
function Scaled-Dur([hashtable]$t) {
    $s = $t.DurMin * 60 * $Scale
    if ($t.Key -eq 'modbus_out' -and $s -lt 20) { $s = 20 }      # compressed floor: comm_fail must be observable
    if ($t.Key -eq 'pg_out' -and $s -lt 30) { $s = 30 }
    if ($t.Key -eq 'pf_lead' -and $s -lt 150) { $s = 150 }       # compressed floor: >= 2 slow samples inside the window
    if ($t.Key -eq 'sim_kill' -and $s -lt 20) { $s = 20 }
    return [TimeSpan]::FromSeconds($s)
}

function Show-Plan([datetime]$t0) {
    Head 'Planned timeline'
    Write-Host ("  Start (T+0)      {0}   duration {1} (scale {2:0.####})" -f (IsoS $t0), (HM $TotalSpan), $Scale)
    Write-Host ("  Sampling         every {0} s (label scheduled) + labelled capture before every stop" -f [int]$SampleEvery.TotalSeconds)
    foreach ($t in $Timeline) {
        $off = [TimeSpan]::FromMinutes($t.OffMin * $Scale); $dur = Scaled-Dur $t
        $fits = ($off + $dur + [TimeSpan]::FromSeconds(30)) -lt $TotalSpan
        $act = switch ($t.Kind) {
            'sim'      { "capture pre-modbus-stop, emssim 'alloff' via control port, 'allon' after $([int]$dur.TotalSeconds) s" }
            'pf'       { "emssim 'pf 11 lead', after $([int]$dur.TotalSeconds) s 'pf 11 lag' (F8e from sample rows)" }
            'gap'      { "emssim 'gap 10 on', left on to the end (F8f: block_split event, mtr-10 tags good)" }
            'simkill'  { "kill emssim process for $([int]$dur.TotalSeconds) s, restart with saved state (counters must not reset)" }
            'pg'       { "Stop-Service $PgService (capture pre-pg-stop), Start-Service after $([int]$dur.TotalSeconds) s, recovery samples" }
            'restart'  { "capture pre-restart, Restart-Service $SvcName, wait healthz 200" }
            'kill'     { "capture pre-kill, Stop-Process service PID, SCM must restart it within 30 s" }
            'deferred' { 'NOT performed: deferred to user, run tools\soak-post-reboot-check.ps1 after reboot' }
        }
        Write-Host ("  #{0} T+{1,-6} {2}  {3}" -f $t.Id, (HM $off), (IsoS ($t0 + $off)), $t.Name)
        Write-Host ("       {0}{1}" -f $act, $(if (-not $fits -and $t.Kind -notin 'deferred') { '   [SKIPPED: beyond duration]' } else { '' }))
    }
    Write-Host ("  #9 T+{0,-6} {1}  Final: wait buffer drain, capture final, soak_check.sql, results.md" -f (HM $TotalSpan), (IsoS ($t0 + $TotalSpan)))
}

# ---- disruption bookkeeping --------------------------------------------------
$Dis = [ordered]@{}
function Write-Disruptions {
    $o = foreach ($k in $Dis.Keys) {
        $d = $Dis[$k]
        [pscustomobject][ordered]@{
            id = $d.Id; key = $k; event = $d.Name; planned_offset = $d.Planned; planned_utc = Iso $d.PlannedUtc
            actual_start_utc = Iso $d.Start; actual_end_utc = Iso $d.End; status = $d.Status; note = $d.Note
        }
    }
    $o | Export-Csv -Path $DisCsv -NoTypeInformation -Encoding UTF8
}
function Dis-Set([string]$k, [string]$status, [string]$note) { $Dis[$k].Status = $status; if ($note) { $Dis[$k].Note = $note }; Write-Disruptions }

# ================================================================== main prep
$Elevated = Test-Elevated
$needElev = -not ($DryRun -or $NoServiceControl)
if ($needElev -and -not $Elevated) {
    Write-Host 'ERROR: soak-run.ps1 must run in an elevated (Administrator) PowerShell. Use -DryRun to preview, or -NoServiceControl for a test without service actions.' -ForegroundColor Red
    exit 1
}

if ($DryRun) {
    $t0 = (UtcNow).AddMinutes(1)
    Write-Host "soak-run DRY RUN (nothing is changed). Elevated=$Elevated  NoServiceControl=$NoServiceControl  Compressed=$Compressed"
    Show-Plan $t0
    Head 'Planned outputs'
    Write-Host "  OutDir            $OutDir"
    Write-Host '                    transcript.log preflight.txt soak-mem.csv metrics\*.txt disruptions.csv soak_check.txt checks.csv results.md state.json'
    Write-Host '  psql command      psql -h 127.0.0.1 -U postgres -d ems_dev -X -w -v ON_ERROR_STOP=1 -v run_start=<T0-1min> -v run_end=<end+1min> -v slow_interval_s=60'
    Write-Host '                       -v modbus_out_start/_end -v restart_start/_end [-v extra_excl_* only if kill recovery > 90 s] -f db\scripts\soak_check.sql'
    Write-Host '                    (pg_out_* passed for block 6c; reboot_* not passed by this driver, post-reboot script passes them)'
    Head 'Read-only probes'
    Write-Host ("  service {0}: {1}; PostgreSQL {2}: {3}" -f $SvcName, (SvcStatus $SvcName), $PgService, (SvcStatus $PgService))
    $h = Get-Health; Write-Host ("  healthz: HTTP {0} db={1}" -f $h.Code, $h.Db)
    Write-Host ("  emssim exe present: {0}; port {1} listening: {2}; control port {4} listening: {5}; emssim PIDs: {3}" -f (Test-Path $SimExe), $SimPort, (Test-Port $SimPort), ((Get-SimProcs | ForEach-Object { $_.Id }) -join ','), $CtlPort, (Test-Port $CtlPort))
    Write-Host ("  psql: {0}; secrets file: {1}" -f $(try { Get-PsqlPath } catch { 'NOT FOUND' }), $(if (Resolve-SecretsPath) { 'found' } else { 'NOT FOUND' }))
    Write-Host "  soak_check.sql present: $(Test-Path $SqlFile)"
    exit 0
}

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$MetricsDir = Join-Path $OutDir 'metrics'; New-Item -ItemType Directory -Force -Path $MetricsDir | Out-Null
$MemCsv = Join-Path $OutDir 'soak-mem.csv'
$DisCsv = Join-Path $OutDir 'disruptions.csv'
Set-Content -Path $MemCsv -Value $MemCols -Encoding ascii
$null = Start-Transcript -Path (Join-Path $OutDir 'transcript.log') -Force

$Findings = New-Object System.Collections.ArrayList
$Checks   = New-Object System.Collections.ArrayList
$Versions = [ordered]@{}
$Pre      = New-Object System.Collections.ArrayList     # preflight lines
$script:SimStopped = $false; $script:PgStopped = $false; $script:SvcStopped = $false
$script:AllOff = $false; $script:PfLead = $false; $script:GapOn = $false
$script:BufPeak = 0.0; $script:PgWindowOpen = $false
$script:DrainOk = $null
$script:KillRecoveredS = $null; $script:RestartRecoveredS = $null
$exit = 1
$StartUtc = $null; $EndUtc = $null; $pfFail = @()

function Add-Finding([string]$m) { [void]$Findings.Add($m); Log "FINDING: $m" }
function Add-Check([string]$id, [string]$item, [string]$result, [string]$evidence) {
    [void]$Checks.Add([pscustomobject]@{ Id = $id; Item = $item; Result = $result; Evidence = $evidence })
}
function Pre-Line([string]$m) { [void]$Pre.Add($m); Log "preflight: $m" }

try {
    Write-Host "Q-Tech EMS Phase 2a soak driver  (Elevated=$Elevated Compressed=$Compressed NoServiceControl=$NoServiceControl SkipPreflight=$SkipPreflight)"
    Write-Host "OutDir: $OutDir"

    # ------------------------------------------------------------- preflight
    Head 'Preflight'
    $pfFail = @()
    $st = SvcStatus $SvcName
    Pre-Line "service ${SvcName}: $st"
    if ($st -ne 'Running') { $pfFail += "service $SvcName is $st" }
    $pst = SvcStatus $PgService
    Pre-Line "service ${PgService}: $pst"
    if ($pst -ne 'Running') { $pfFail += "service $PgService is $pst" }
    $h = Get-Health
    Pre-Line ("healthz: HTTP {0} db={1}" -f $h.Code, $h.Db)
    if ($h.Code -ne 200 -or $h.Db -ne $true) { $pfFail += "healthz not 200 with db=true (HTTP $($h.Code), db=$($h.Db))" }
    try {
        if ((Test-Port $SimPort) -and -not (Test-Port $CtlPort)) {
            Pre-Line "emssim on $SimPort has no control port ($SimControl): replacing it with a build started with -control and -state"
            $null = Stop-Sim
        }
        if (-not ((Test-Port $SimPort) -and (Test-Port $CtlPort))) { Pre-Line "starting emssim detached (control $SimControl)"; $null = Start-Sim }
        Pre-Line ("emssim listening on {0}, control {1} (PIDs {2}): {3}" -f $SimPort, $CtlPort, ((Get-SimProcs | ForEach-Object { $_.Id }) -join ','), (Sim-Cmd 's'))
    } catch { $pfFail += "emssim not usable: $($_.Exception.Message)" }
    if (-not (Test-Path $SqlFile)) { $pfFail += "soak_check.sql missing: $SqlFile" }
    try { $null = Get-PsqlPath } catch { $pfFail += $_.Exception.Message }
    try { $null = Get-Secrets; Pre-Line 'secrets file readable' } catch { $pfFail += $_.Exception.Message }

    $w = Invoke-Native 'w32tm.exe' @('/query', '/status')
    Set-Content -Path (Join-Path $OutDir 'w32tm-before.txt') -Value $w.Out
    $src = Invoke-Native 'w32tm.exe' @('/query', '/source')
    $Versions['Time sync before'] = ("source=" + ($src.Out -replace "`n", ' ') + '; file w32tm-before.txt')
    Pre-Line "w32tm source: $($src.Out -replace "`n",' ') (full status in w32tm-before.txt)"

    $Versions['Windows'] = [Environment]::OSVersion.VersionString
    $ver = if (Test-Path $SvcExe) { $SvcExe } else { Join-Path $RepoRoot 'edge\collector\dist\collector-windows-amd64.exe' }
    $Versions['Collector (version)'] = if (Test-Path $ver) { (Invoke-Native $ver @('version')).Out } else { 'collector exe not found' }
    $g = Invoke-Native 'git.exe' @('-C', $RepoRoot, 'rev-parse', 'HEAD'); $Versions['Repo commit'] = if ($g.Code -eq 0) { $g.Out } else { 'unavailable' }
    $gv = Invoke-Native 'go.exe' @('version'); $Versions['Go'] = if ($gv.Code -eq 0) { $gv.Out } else { 'not on PATH' }
    $Versions['Simulator'] = "emssim $SimExe ($SimListen units $SimUnits)"
    try {
        $r = Query-Rows 'SELECT version()'; $Versions['PostgreSQL'] = ($r[0] -join '|')
        $r = Query-Rows "SELECT extversion FROM pg_extension WHERE extname='timescaledb'"
        $Versions['TimescaleDB'] = if ($r.Count) { $r[0][0] } else { 'extension not installed in ems_dev' }
        $r = Query-Rows "SELECT count(*) FROM pg_tables WHERE schemaname='public' AND tablename IN ('counter_reading','sample','event','tag','device')"
        Pre-Line "schema tables present (of 5): $($r[0][0])"
        if ([int]$r[0][0] -ne 5) { $pfFail += 'ems_dev schema incomplete (counter_reading/sample/event/tag/device)' }
    } catch {
        $Versions['PostgreSQL'] = 'unavailable'; $Versions['TimescaleDB'] = 'unavailable'
        $pfFail += "database query failed: $($_.Exception.Message)"
    }
    foreach ($k in $Versions.Keys) { Pre-Line ("{0}: {1}" -f $k, $Versions[$k]) }
    Set-Content -Path (Join-Path $OutDir 'preflight.txt') -Value (@($Pre) + @('', 'FAILED CHECKS:') + $pfFail)
    if ($pfFail.Count) {
        foreach ($f in $pfFail) { Write-Host "  PREFLIGHT FAIL: $f" -ForegroundColor Red }
        if (-not $SkipPreflight) {
            Write-Host 'Preflight failed; nothing was changed. Fix the above or use -SkipPreflight (test mode).' -ForegroundColor Red
            throw 'PREFLIGHT_FAILED'
        }
        foreach ($f in $pfFail) { Add-Finding "preflight (skipped by -SkipPreflight): $f" }
    }

    # --------------------------------------------------------------- schedule
    $StartUtc = UtcNow
    $EndPlan = $StartUtc + $TotalSpan
    Show-Plan $StartUtc
    $RunStart = $StartUtc.AddMinutes(-1)
    foreach ($t in $Timeline) {
        $off = [TimeSpan]::FromMinutes($t.OffMin * $Scale); $dur = Scaled-Dur $t
        $fits = ($off + $dur + [TimeSpan]::FromSeconds(30)) -lt $TotalSpan
        $status = 'planned'; $note = ''
        if ($t.Kind -eq 'deferred') { $status = 'deferred'; $note = 'reboot: deferred to user; run soak-post-reboot-check.ps1 after reboot' }
        elseif ($t.Kind -eq 'manual') { $status = 'manual/not run'; $note = 'emssim has no command for it (only o/r/s/q); needs Modbus Slave. Integration scenario is the evidence.' }
        elseif (-not $fits) { $status = 'skipped'; $note = 'beyond configured duration' }
        $Dis[$t.Key] = @{ Id = $t.Id; Name = $t.Name; Planned = ('T+{0} / {1} s' -f (HM $off), [int]$dur.TotalSeconds); PlannedUtc = ($StartUtc + $off); Start = $null; End = $null; Status = $status; Note = $note; Kind = $t.Kind }
    }
    $Dis['sim_back'] = @{ Id = 5; Name = 'Simulator back after reboot'; Planned = ''; PlannedUtc = $null; Start = $null; End = $null; Status = 'deferred'; Note = 'after reboot start emssim by hand (soak-post-reboot-check.ps1 prints the command)'; Kind = 'deferred' }
    $Dis['run'] = @{ Id = 0; Name = 'Run (driver start to final capture)'; Planned = 'T+0:00'; PlannedUtc = $StartUtc; Start = $StartUtc; End = $null; Status = 'running'; Note = ''; Kind = 'run' }
    $Dis['final'] = @{ Id = 9; Name = 'Run end (final capture)'; Planned = ('T+' + (HM $TotalSpan)); PlannedUtc = $EndPlan; Start = $null; End = $null; Status = 'planned'; Note = ''; Kind = 'final' }
    Write-Disruptions
    Set-Content -Path (Join-Path $OutDir 'state.json') -Value (@{ outdir = $OutDir; start_utc = (Iso $StartUtc); run_start = (IsoS $RunStart); status = 'running' } | ConvertTo-Json)
    try { Set-Content -Path (Join-Path (Split-Path $OutDir -Parent) 'latest.txt') -Value $OutDir } catch { }

    # ---------------------------------------------------------------- actions
    $Plan = New-Object System.Collections.ArrayList
    function Add-Plan([datetime]$due, [string]$name, [scriptblock]$act) { [void]$Plan.Add([pscustomobject]@{ Due = $due; Name = $name; Act = $act }) }

    function A-ModbusStart {
        $d = $Dis['modbus_out']; Take-Sample 'pre-modbus-stop'
        $d.Start = UtcNow; $d.Status = 'running'; Write-Disruptions
        $r = Sim-Cmd 'alloff'; $script:AllOff = $true
        Log "emssim: $r; disruption 1 start $(Iso $d.Start)"
    }
    function A-ModbusEnd {
        $d = $Dis['modbus_out']
        $r = Sim-Cmd 'allon'; $script:AllOff = $false
        $d.End = UtcNow; $d.Status = 'done'; $d.Note = "emssim alloff/allon via control port (meter counters keep running, no reset)"; Write-Disruptions
        Log "emssim back ($r); disruption 1 end $(Iso $d.End)"
    }
    function A-PfStart {
        $d = $Dis['pf_lead']; $d.Start = UtcNow; $d.Status = 'running'; Write-Disruptions
        $null = Sim-Cmd 'pf 11 lead'; $script:PfLead = $true
    }
    function A-PfEnd {
        $d = $Dis['pf_lead']; $null = Sim-Cmd 'pf 11 lag'; $script:PfLead = $false
        $d.End = UtcNow; $d.Status = 'done'; $d.Note = 'unit 11 (mtr-11) raw PF 1.05 (lead) then 0.92 (lag)'; Write-Disruptions
    }
    function A-GapStart {
        $d = $Dis['block_split']; $d.Start = UtcNow; $d.Status = 'running'; Write-Disruptions
        $null = Sim-Cmd 'gap 10 on'; $script:GapOn = $true
        $d.Note = 'unit 10 (mtr-10) gap on until the end of the run'
    }
    function A-SimKillStart {
        $d = $Dis['sim_kill']; $d.Start = UtcNow; $d.Status = 'running'; Write-Disruptions
        $n = Stop-Sim; $script:SimStopped = $true; Log "emssim process stopped ($n)"
    }
    function A-SimKillEnd {
        $d = $Dis['sim_kill']; $pid2 = Start-Sim; $script:SimStopped = $false
        $d.End = UtcNow; $d.Status = 'done'; $d.Note = "emssim restarted as PID $pid2 with saved state (no counter_reset expected)"; Write-Disruptions
    }
    function A-PgStart {
        $d = $Dis['pg_out']; Take-Sample 'pre-pg-stop'
        $d.Start = UtcNow; $d.Status = 'running'; Write-Disruptions
        if ($NoServiceControl) { Log "SIMULATED: Stop-Service $PgService" }
        else { Stop-Service -Name $PgService -Force; $script:PgStopped = $true; Log "$PgService is $(SvcStatus $PgService)" }
        $script:PgWindowOpen = $true
    }
    function A-PgEnd {
        $d = $Dis['pg_out']
        if ($NoServiceControl) { Log "SIMULATED: Start-Service $PgService" }
        else { Start-Service -Name $PgService; $script:PgStopped = $false }
        $d.End = UtcNow; $d.Status = 'done'; $script:PgWindowOpen = $false
        $d.Note = "buffer peak rows: see results; SIMULATED=$NoServiceControl"; Write-Disruptions
        Log "PG start returned; disruption 2 end $(Iso $d.End)"
        $step = [math]::Max(5, 60 * $Scale)
        foreach ($k in 1, 2, 3, 4, 5, 7, 10) {
            $due = $d.End.AddSeconds($k * $step)
            if ($due -lt $EndPlan.AddSeconds(-20)) { Add-Plan $due 'pg-recovery' { Take-Sample 'pg-recovery' } }
        }
    }
    function A-Restart {
        $d = $Dis['restart']
        if (-not $NoServiceControl) { Wait-SecondWindow }
        Take-Sample 'pre-restart'
        $d.Start = UtcNow; $d.Status = 'running'; Write-Disruptions
        if ($NoServiceControl) { Log "SIMULATED: Restart-Service $SvcName"; $d.End = UtcNow; $d.Status = 'simulated'; $script:RestartRecoveredS = 0; Write-Disruptions; return }
        $script:SvcStopped = $true
        Restart-Service -Name $SvcName -Force
        $script:SvcStopped = $false
        $d.End = UtcNow
        $ok = Wait-Healthy 120
        $script:RestartRecoveredS = [math]::Round(((UtcNow) - $d.Start).TotalSeconds, 1)
        $d.Status = if ($ok -and (SvcStatus $SvcName) -eq 'Running') { 'done' } else { 'FAILED' }
        $d.Note = "service Running + healthz 200 after $($script:RestartRecoveredS) s: $ok"
        Write-Disruptions
        if (-not $ok) { Add-Finding 'collector did not report healthz 200 within 120 s after Restart-Service' }
    }
    function A-Kill {
        $d = $Dis['kill']
        if (-not $NoServiceControl) { Wait-SecondWindow }
        Take-Sample 'pre-kill'
        $d.Start = UtcNow; $d.Status = 'running'; Write-Disruptions
        if ($NoServiceControl) { Log "SIMULATED: Stop-Process on the $SvcName process"; $d.End = UtcNow; $d.Status = 'simulated'; $script:KillRecoveredS = 0; Write-Disruptions; return }
        $old = Get-SvcPid
        if ($old -le 0) { $d.Status = 'FAILED'; $d.Note = 'service has no process id (not running?)'; Add-Finding $d.Note; Write-Disruptions; return }
        $script:SvcStopped = $true
        Stop-Process -Id $old -Force
        $d.Start = UtcNow
        $rec = $null; $end = (Get-Date).AddSeconds(30)
        while ((Get-Date) -lt $end) {
            Start-Sleep -Milliseconds 500
            $np = Get-SvcPid
            if ((SvcStatus $SvcName) -eq 'Running' -and $np -gt 0 -and $np -ne $old) { $rec = UtcNow; break }
        }
        if ($rec) { $script:SvcStopped = $false; $d.End = $rec; $script:KillRecoveredS = [math]::Round(($rec - $d.Start).TotalSeconds, 1); $d.Status = 'done'; $d.Note = "old PID $old, SCM restarted it after $($script:KillRecoveredS) s" }
        else {
            $d.Status = 'FAILED'; $d.Note = "old PID $old, service not Running again within 30 s; started by driver"
            Add-Finding $d.Note
            try { Start-Service -Name $SvcName; $script:SvcStopped = $false } catch { Add-Finding "Start-Service after kill failed: $($_.Exception.Message)" }
            $d.End = UtcNow
        }
        Write-Disruptions
        if (-not (Wait-Healthy 60)) { Add-Finding 'healthz not 200 within 60 s after the process kill' }
    }
    function A-Final {
        $f = $Dis['final']
        # buffer must be drained and DB up before the final capture (doc 7.1)
        $end = (Get-Date).AddSeconds($DrainLimitS)
        while ((Get-Date) -lt $end) {
            $t = Get-MetricsText
            if ($null -eq $t) { Log 'final: metrics unreachable, not waiting for buffer drain'; break }
            if ((Sum-M $t 'ems_buffer_rows\{[^}]*\}') -eq 0 -and (Get-M $t 'ems_db_up') -eq 1) { break }
            Start-Sleep -Seconds 5
        }
        if (-not $NoServiceControl) { Wait-SecondWindow }
        Take-Sample 'final'
        $f.Start = UtcNow; $f.End = $f.Start; $f.Status = 'done'
        $g = $Dis['block_split']; if ($g.Status -eq 'running') { $g.End = $f.Start; $g.Status = 'done' }
        Write-Disruptions
    }

    # build the plan
    foreach ($t in $Timeline) {
        $d = $Dis[$t.Key]; if ($d.Status -ne 'planned') { continue }
        $off = [TimeSpan]::FromMinutes($t.OffMin * $Scale); $dur = Scaled-Dur $t
        switch ($t.Kind) {
            'sim' {
                Add-Plan ($StartUtc + $off) 'modbus-stop' { A-ModbusStart }
                Add-Plan ($StartUtc + $off + $dur) 'modbus-start' { A-ModbusEnd }
            }
            'pg' {
                Add-Plan ($StartUtc + $off) 'pg-stop' { A-PgStart }
                foreach ($m in 10, 20) { $x = $off + [TimeSpan]::FromMinutes($m * $Scale); if ($x -lt ($off + $dur)) { Add-Plan ($StartUtc + $x) "pg-down-$m" { Take-Sample 'pg-down' } } }
                Add-Plan ($StartUtc + $off + $dur) 'pg-start' { A-PgEnd }
            }
            'pf' {
                Add-Plan ($StartUtc + $off) 'pf-lead' { A-PfStart }
                Add-Plan ($StartUtc + $off + $dur) 'pf-lag' { A-PfEnd }
            }
            'gap'     { Add-Plan ($StartUtc + $off) 'gap-on' { A-GapStart } }
            'simkill' {
                Add-Plan ($StartUtc + $off) 'sim-stop' { A-SimKillStart }
                Add-Plan ($StartUtc + $off + $dur) 'sim-start' { A-SimKillEnd }
            }
            'restart' { Add-Plan ($StartUtc + $off) 'service-restart' { A-Restart } }
            'kill'    { Add-Plan ($StartUtc + $off) 'process-kill' { A-Kill } }
        }
    }
    for ($t = $StartUtc + $SampleEvery; $t -lt $EndPlan.AddSeconds(-20); $t = $t + $SampleEvery) {
        Add-Plan $t 'scheduled-sample' { Take-Sample 'scheduled' }
    }
    Add-Plan $EndPlan 'final' { A-Final }

    # ------------------------------------------------------------------ run
    Head "Running (T+0 = $(IsoS $StartUtc), planned end $(IsoS $EndPlan))"
    Take-Sample 'start'
    while ($Plan.Count -gt 0) {
        $next = @($Plan | Sort-Object Due)[0]
        Sleep-Until $next.Due
        [void]$Plan.Remove($next)
        Log ("step: {0} (due {1})" -f $next.Name, (IsoS $next.Due))
        try { & $next.Act }
        catch {
            Add-Finding ("step {0} failed: {1}" -f $next.Name, $_.Exception.Message)
            foreach ($k in $Dis.Keys) { if ($Dis[$k].Status -eq 'running') { $Dis[$k].Status = 'ERROR'; $Dis[$k].Note += " step error: $($_.Exception.Message)" } }
            Write-Disruptions
        }
    }
    $EndUtc = UtcNow
}
catch {
    if ($_.Exception.Message -eq 'PREFLIGHT_FAILED') { $exit = 2 }
    else { Add-Finding ("driver aborted: {0}" -f $_.Exception.Message) }
}
finally {
    # always bring things back
    if ($script:AllOff -or $script:PfLead -or $script:GapOn) {
        try {
            if ($script:AllOff) { $null = Sim-Cmd 'allon' }
            if ($script:PfLead) { $null = Sim-Cmd 'pf 11 lag' }
            if ($script:GapOn) { $null = Sim-Cmd 'gap 10 off' }
            $script:AllOff = $false; $script:PfLead = $false; $script:GapOn = $false
        } catch { Add-Finding "finally: emssim control cleanup failed: $($_.Exception.Message)" }
    }
    if ($script:SimStopped) { try { Log 'finally: restarting emssim'; $null = Start-Sim; $script:SimStopped = $false } catch { Add-Finding "finally: emssim restart failed: $($_.Exception.Message)" } }
    if ($script:PgStopped -and -not $NoServiceControl) { try { Log "finally: starting $PgService"; Start-Service -Name $PgService; $script:PgStopped = $false } catch { Add-Finding "finally: PostgreSQL start failed: $($_.Exception.Message)" } }
    if ($script:SvcStopped -and -not $NoServiceControl) { try { Log "finally: starting $SvcName"; Start-Service -Name $SvcName; $script:SvcStopped = $false } catch { Add-Finding "finally: collector start failed: $($_.Exception.Message)" } }
    foreach ($k in @($Dis.Keys)) { if ($Dis[$k].Status -eq 'running' -and $k -ne 'run') { $Dis[$k].Status = 'INTERRUPTED'; if (-not $Dis[$k].End) { $Dis[$k].End = UtcNow } } }
    if ($Dis.Count) { if ($Dis['run']) { $Dis['run'].End = UtcNow; $Dis['run'].Status = 'done' }; Write-Disruptions }
}

if ($exit -eq 2) { $null = Stop-Transcript; exit 2 }

# ===================================================================== evaluate
$Report = @{}
$paramLine = ''; $cmpRows = @(); $memRows = @(); $SqlOk = $false; $SqlText = ''; $FinalCap = $null; $gap = @('FAIL','n/a')
try {
    Head 'Post-run checks'
    if (-not $EndUtc) { $EndUtc = UtcNow }
    $FinalCap = if ($Dis['final'] -and $Dis['final'].Start) { $Dis['final'].Start } else { $EndUtc }
    $RunStartS = IsoS $StartUtc.AddMinutes(-1)
    $RunEndS = IsoS $FinalCap.AddMinutes(1)
    $w32a = Invoke-Native 'w32tm.exe' @('/query', '/status'); Set-Content -Path (Join-Path $OutDir 'w32tm-after.txt') -Value $w32a.Out
    $srcA = Invoke-Native 'w32tm.exe' @('/query', '/source'); $Versions['Time sync after'] = ("source=" + ($srcA.Out -replace "`n", ' ') + '; file w32tm-after.txt')

    # ---- soak_check.sql
    $vars = @('-v', "run_start=$RunStartS", '-v', "run_end=$RunEndS", '-v', 'slow_interval_s=60')
    function Win-Vars([string]$key, [string]$pfx) {
        $d = $Dis[$key]
        if ($d -and $d.Start -and $d.End -and $d.Status -in 'done') { return @('-v', "${pfx}_start=$(IsoS $d.Start.AddSeconds(-1))", '-v', "${pfx}_end=$(IsoS $d.End.AddSeconds(1))") }
        return @()
    }
    $vars += Win-Vars 'modbus_out' 'modbus_out'
    $vars += Win-Vars 'pg_out' 'pg_out'
    if (-not $NoServiceControl) { $vars += Win-Vars 'restart' 'restart' }
    $killLong = $Dis['kill'] -and $Dis['kill'].Start -and $Dis['kill'].End -and (($Dis['kill'].End - $Dis['kill'].Start).TotalSeconds -gt 90)
    if ($killLong) { $vars += Win-Vars 'kill' 'extra_excl'; Add-Finding 'collector took > 90 s to return after the kill: kill window passed as extra_excl' }
    elseif ($Dis['block_split'].Start -and $Dis['block_split'].Status -eq 'done') {
        # re-planning right after the gap is switched on may disturb one poll: exclude 2 min (doc 2, row 7)
        $b0 = $Dis['block_split'].Start
        $vars += @('-v', "extra_excl_start=$(IsoS $b0.AddSeconds(-1))", '-v', "extra_excl_end=$(IsoS $b0.AddSeconds(120))")
    }
    $sqlOut = Join-Path $OutDir 'soak_check.txt'
    $paramLine = ($vars | Where-Object { $_ -ne '-v' }) -join ' '
    Log "running soak_check.sql ($paramLine)"
    $r = Invoke-Psql (@('-v', 'ON_ERROR_STOP=1') + $vars + @('-f', $SqlFile))
    Set-Content -Path $sqlOut -Value ("-- parameters: $paramLine`n" + $r.Out)
    $SqlOk = ($r.Code -eq 0)
    $SqlText = $r.Out
    if (-not $SqlOk) { Add-Finding "soak_check.sql failed (exit $($r.Code)); see soak_check.txt" }

    function Sect([string]$prefix) {
        foreach ($c in [regex]::Split($SqlText, '(?m)^=== ')) { if ($c.StartsWith($prefix)) { return $c } }
        return $null
    }
    function Sect-Rows([string]$prefix) {
        $c = Sect $prefix; if ($null -eq $c) { return $null }
        $m = [regex]::Matches($c, '\((\d+) rows?\)'); if ($m.Count -eq 0) { return $null }
        $n = 0; foreach ($x in $m) { $n += [int]$x.Groups[1].Value }; return $n
    }

    # ---- CSV analysis
    $csv = @(Import-Csv $MemCsv)
    $up = @($csv | Where-Object { $_.up -eq '1' -and $_.process_start_unix -ne '' })
    $lifetimes = @()
    foreach ($grp in ($up | Group-Object process_start_unix | Sort-Object { [double]$_.Name })) {
        $g = @($grp.Group | Sort-Object { [datetime]::Parse($_.ts_utc, $ci, 'RoundtripKind') })
        $lastEnq = $g | Where-Object { $_.enq_counter -ne '' } | Sort-Object { [double]$_.enq_counter } | Select-Object -Last 1
        $lifetimes += [pscustomobject]@{ Name = $grp.Name; Rows = $g; LastEnq = $lastEnq }
    }
    $pgD = $Dis['pg_out']
    function In-PgWindow([string]$tsUtc) {
        if (-not ($pgD.Start -and $pgD.End)) { return $false }
        $t = [datetime]::Parse($tsUtc, $ci, 'RoundtripKind').ToUniversalTime()
        return ($t -ge $pgD.Start -and $t -le $pgD.End.AddMinutes(10 * $Scale))
    }

    # buffer peak and drain evidence (from the samples)
    $peak = 0.0; $drainBy = $null; $latePlus = $false
    if ($pgD.Start -and $pgD.End) {
        foreach ($s in $script:Samples) {
            if ($null -eq $s.Buffer) { continue }
            if ($s.TsUtc -ge $pgD.Start -and $s.TsUtc -le $pgD.End -and $s.Buffer -gt $peak) { $peak = $s.Buffer }
            if ($s.TsUtc -ge $pgD.End) {
                if ($s.Buffer -eq 0 -and -not $drainBy) { $drainBy = $s.TsUtc }
                if ($s.Buffer -gt 0 -and $s.TsUtc -gt $pgD.End.AddSeconds($DrainLimitS)) { $latePlus = $true }
            }
        }
    }
    $pgOk = $null
    if ($pgD.Status -eq 'done' -and -not $NoServiceControl) { $pgOk = ($null -ne $drainBy) -and (-not $latePlus) -and ($peak -gt 0) }
    if ($pgD.Status -eq 'done') { $pgD.Note = ("buffer peak rows: {0}; empty at: {1}" -f (Fmt $peak), $(if ($drainBy) { IsoS $drainBy } else { 'never seen' })); Write-Disruptions }

    # ---- (a) Modbus outage
    $mb = $Dis['modbus_out']; $mbRes = 'N-A'; $mbEv = 'not run'
    if ($mb.Status -eq 'done' -and $SqlOk) {
        try {
            $S = (IsoS $mb.Start.AddSeconds(-1)); $E = (IsoS $mb.End.AddSeconds(1))
            $rows = Query-Rows ("SELECT d.id, coalesce(round(extract(epoch FROM (SELECT min(e.time) FROM event e WHERE e.device_id=d.id AND e.kind='comm_fail' AND e.time>='$S'::timestamptz)-'$S'::timestamptz)::numeric,1),-1), (SELECT count(*) FROM event e WHERE e.device_id=d.id AND e.kind='comm_fail' AND e.time>='$S'::timestamptz AND e.time<='$E'::timestamptz), coalesce(round(extract(epoch FROM (SELECT min(e.time) FROM event e WHERE e.device_id=d.id AND e.kind='comm_restored' AND e.time>='$E'::timestamptz)-'$E'::timestamptz)::numeric,1),-1) FROM device d WHERE d.enabled ORDER BY d.id")
            $bad = @(); $ev = @()
            foreach ($x in $rows) {
                $fd = [double]::Parse($x[1], $ci); $n = [int]$x[2]; $rd = [double]::Parse($x[3], $ci)
                $ev += "$($x[0]): fail_delay=${fd}s n=$n restore_delay=${rd}s"
                if ($fd -lt 0 -or $fd -gt 20) { $bad += "$($x[0]) comm_fail delay $fd" }
                if ($n -ne 1) { $bad += "$($x[0]) $n comm_fail in window" }
                if ($rd -lt 0 -or $rd -gt 20) { $bad += "$($x[0]) comm_restored delay $rd" }
            }
            if ($rows.Count -eq 0) { $bad += 'no enabled devices' }
            $mbRes = if ($bad.Count) { 'FAIL' } else { 'PASS' }
            $mbEv = ($ev -join '; ') + $(if ($bad.Count) { ' | ' + ($bad -join '; ') } else { '' })
        } catch { $mbRes = 'FAIL'; $mbEv = "query error: $($_.Exception.Message)" }
    } elseif ($mb.Status -ne 'done') { $mbRes = 'FAIL'; $mbEv = "disruption status $($mb.Status)" }
    elseif (-not $SqlOk) { $mbRes = 'FAIL'; $mbEv = 'SQL checks did not run' }
    if ($Compressed -and $mb.Status -eq 'done') { $mbEv += ' [compressed run: outage floor 20 s]' }

    # ---- (b) DB rows vs enqueued per lifetime
    $cmpRes = 'FAIL'; $cmpEv = ''; $cmpRows = @()
    try {
        $seg = Query-Rows ("WITH st AS (SELECT time AS s, lead(time) OVER (ORDER BY time) AS e FROM event WHERE kind='service_start' AND time>='$RunStartS'::timestamptz AND time<='$RunEndS'::timestamptz) SELECT row_number() OVER (ORDER BY s), s, coalesce(e,'$RunEndS'::timestamptz), (SELECT count(*) FROM counter_reading c WHERE c.time>=st.s AND c.time<coalesce(st.e,'$RunEndS'::timestamptz)), (SELECT count(*) FROM sample c WHERE c.time>=st.s AND c.time<coalesce(st.e,'$RunEndS'::timestamptz)) FROM st ORDER BY s")
        $lt = @($lifetimes)
        if ($seg.Count -ne $lt.Count) { $cmpEv = "segments in DB ($($seg.Count)) != process lifetimes in CSV ($($lt.Count))" }
        $bad = @()
        for ($i = 0; $i -lt [math]::Min($seg.Count, $lt.Count); $i++) {
            $enqC = [double]$lt[$i].LastEnq.enq_counter; $enqS = [double]$lt[$i].LastEnq.enq_sample
            $dbC = [double]$seg[$i][3]; $dbS = [double]$seg[$i][4]
            $tolC = if ($i -eq $lt.Count - 1) { 32 } else { 16 }; $tolS = if ($i -eq $lt.Count - 1) { 192 } else { 96 }
            $okRow = ($dbC -ge $enqC) -and ($dbC - $enqC -le $tolC) -and ($dbS -ge $enqS) -and ($dbS - $enqS -le $tolS)
            if (-not $okRow) { $bad += "lifetime $($i+1): counter db=$dbC enq=$enqC; sample db=$dbS enq=$enqS" }
            $cmpRows += [pscustomobject]@{ Lifetime = [char](65 + $i); Unix = $lt[$i].Name; Enq = $enqC; Db = $dbC; Diff = $dbC - $enqC; EnqS = $enqS; DbS = $dbS; Ok = $okRow }
        }
        $drops = ($csv | Where-Object { $_.buffer_dropped -ne '' } | ForEach-Object { [double]$_.buffer_dropped } | Measure-Object -Maximum).Maximum
        if ($drops -gt 0) { $bad += "buffer_dropped reached $drops" }
        if ($seg.Count -eq $lt.Count -and $lt.Count -gt 0 -and $bad.Count -eq 0) { $cmpRes = 'PASS' }
        $cmpEv = ($cmpEv + ' ' + ($bad -join '; ')).Trim()
        if (-not $cmpEv) { $cmpEv = (($cmpRows | ForEach-Object { "$($_.Lifetime): enq=$($_.Enq) db=$($_.Db)" }) -join '; ') }
    } catch { $cmpEv = "query error: $($_.Exception.Message)" }

    # ---- (c) memory flatness / no crash
    $memRows = @(); $memBad = @()
    foreach ($l in $lifetimes) {
        $g = @($l.Rows | Where-Object { -not (In-PgWindow $_.ts_utc) })
        if ($g.Count -eq 0) { continue }
        $startU = [double]$l.Name
        $upMin = { param($r) ([DateTimeOffset]::Parse($r.ts_utc, $ci).ToUnixTimeSeconds() - $startU) / 60 }
        $end = $g[-1]; $mins = & $upMin $end
        $base = $g | Where-Object { (& $upMin $_) -ge (60 * $Scale) -and $_.db_up -eq '1' } | Select-Object -First 1
        $judge = $mins -gt (90 * $Scale)
        $growth = $null; $verdict = 'report only'
        if ($base -and $base.rss_bytes -ne '') { $growth = ([double]$end.rss_bytes / [double]$base.rss_bytes - 1) * 100 }
        if ($judge) { if ($null -eq $growth) { $verdict = 'no baseline sample' } elseif ($growth -le 10) { $verdict = 'PASS' } else { $verdict = 'FAIL'; $memBad += "lifetime $($l.Name) RSS growth $([math]::Round($growth,1))%" } }
        $maxRss = ($g | ForEach-Object { [double]$_.rss_bytes } | Measure-Object -Maximum).Maximum
        $memRows += [pscustomobject]@{ Unix = $l.Name; Samples = $g.Count; Minutes = [math]::Round($mins, 1); Rss60 = $(if ($base) { [math]::Round([double]$base.rss_bytes / 1MB, 1) } else { '' }); RssEnd = [math]::Round([double]$end.rss_bytes / 1MB, 1); RssMax = [math]::Round($maxRss / 1MB, 1); Growth = $(if ($null -ne $growth) { [math]::Round($growth, 1) } else { '' }); Goroutines = $end.goroutines; Verdict = $verdict }
    }
    $crash = 0
    try {
        $ev = @(Get-WinEvent -FilterHashtable @{ LogName = 'Application'; Id = 1000, 1001; StartTime = $StartUtc.ToLocalTime() } -ErrorAction Stop | Where-Object { $_.Message -match 'collector' })
        $crash = $ev.Count
    } catch { $crash = 0 }
    $memRes = if ($Compressed) { 'N-A' } elseif ($memBad.Count -or $crash -gt 0) { 'FAIL' } elseif (@($memRows | Where-Object { $_.Verdict -eq 'PASS' }).Count -gt 0) { 'PASS' } else { 'N-A' }
    $memEv = "per-lifetime table in results.md; application fault events mentioning collector: $crash" + $(if ($memBad.Count) { ' | ' + ($memBad -join '; ') } else { '' }) + $(if ($Compressed) { ' | compressed run: rule not judged' } else { '' })

    # ---- (d) final buffer / db
    $fin = $csv | Where-Object { $_.label -eq 'final' } | Select-Object -Last 1
    $bufRes = 'FAIL'; $bufEv = 'no final sample with metrics'
    if ($fin -and $fin.up -eq '1') {
        $bufRes = if ($fin.buffer_rows -eq '0' -and $fin.db_up -eq '1') { 'PASS' } else { 'FAIL' }
        $bufEv = "final: buffer_rows=$($fin.buffer_rows) db_up=$($fin.db_up) (final capture $(IsoS $FinalCap))"
    }

    # ---- (e) gaps, dups, decode
    function Zero-Check([string]$prefix) {
        if (-not $SqlOk) { return @('FAIL', 'SQL checks did not run') }
        $n = Sect-Rows $prefix; if ($null -eq $n) { return @('FAIL', "section '$prefix' not found") }
        return @($(if ($n -eq 0) { 'PASS' } else { 'FAIL' }), "$n rows")
    }
    $gap = Zero-Check '1. GAPS'; $dup = Zero-Check '2. DUPLICATES'; $dup2 = Zero-Check '2b.'; $dup3 = Zero-Check '2c.'; $nogood = Zero-Check '8b.'
    $unexpl = 'FAIL'; $unexplEv = 'SQL checks did not run'
    if ($SqlOk) {
        $c5 = [string](Sect '5. COUNTER')
        $nBad = ([regex]::Matches($c5, '(?m)\|\s*f\s*$')).Count
        $unexpl = if ($nBad -eq 0) { 'PASS' } else { 'FAIL' }; $unexplEv = "$nBad unexplained counter decreases"
    }
    $nDev = $null; $nBadQ = $null
    try {
        $m = Query-Rows ("SELECT (SELECT count(*) FROM device WHERE enabled), (SELECT count(*) FROM (SELECT quality FROM counter_reading WHERE quality IN (3,4) AND time BETWEEN '$RunStartS'::timestamptz AND '$RunEndS'::timestamptz UNION ALL SELECT quality FROM sample WHERE quality IN (3,4) AND time BETWEEN '$RunStartS'::timestamptz AND '$RunEndS'::timestamptz) x)")
        $nDev = [int]$m[0][0]; $nBadQ = [int]$m[0][1]
    } catch { }

    # ---- F8e: PF lead/lag from the sample rows of mtr-11 ; F8f: block_split for mtr-10
    $pfRes = 'FAIL'; $pfEv = 'pf test did not run'
    $pw = $Dis['pf_lead']
    if ($pw.Status -eq 'done' -and $SqlOk) {
        try {
            $ps = $pw.Start.AddSeconds(5); $pe = $pw.End.AddSeconds(-5)
            $in = Query-Rows ("SELECT t.key, round(s.value::numeric,2), count(*) FROM sample s JOIN tag t ON t.id=s.tag_id WHERE t.device_id='mtr-11' AND t.key IN ('pf_total','pf_total_lead') AND s.quality=0 AND s.time BETWEEN '$(IsoS $ps)'::timestamptz AND '$(IsoS $pe)'::timestamptz GROUP BY 1,2 ORDER BY 1,2")
            $bad = @(); $parts = @()
            $pfv = @($in | Where-Object { $_[0] -eq 'pf_total' }); $ldv = @($in | Where-Object { $_[0] -eq 'pf_total_lead' })
            foreach ($x in $in) { $parts += "$($x[0])=$($x[1]) x$($x[2])" }
            if ($pfv.Count -ne 1 -or [double]::Parse($pfv[0][1], $ci) -ne 0.95) { $bad += 'in-window pf_total is not only 0.95' }
            if ($ldv.Count -ne 1 -or [double]::Parse($ldv[0][1], $ci) -ne 1) { $bad += 'in-window pf_total_lead is not only 1' }
            $oth = Query-Rows ("SELECT count(*) FROM sample s JOIN tag t ON t.id=s.tag_id WHERE t.key='pf_total_lead' AND t.device_id<>'mtr-11' AND s.value>0.5 AND s.time BETWEEN '$RunStartS'::timestamptz AND '$RunEndS'::timestamptz")
            if ([int]$oth[0][0] -ne 0) { $bad += "pf_total_lead=1 on other devices ($($oth[0][0]) rows)" }
            $after = $pw.End.AddSeconds(90)
            if (($FinalCap - $after).TotalSeconds -gt 60) {
                $lg = Query-Rows ("SELECT t.key, round(s.value::numeric,2), count(*) FROM sample s JOIN tag t ON t.id=s.tag_id WHERE t.device_id='mtr-11' AND t.key IN ('pf_total','pf_total_lead') AND s.quality=0 AND s.time BETWEEN '$(IsoS $after)'::timestamptz AND '$(IsoS $FinalCap)'::timestamptz GROUP BY 1,2 ORDER BY 1,2")
                foreach ($x in $lg) { $parts += "after: $($x[0])=$($x[1]) x$($x[2])" }
                $lp = @($lg | Where-Object { $_[0] -eq 'pf_total' -and $_[1] -eq '0.92' }); $ll = @($lg | Where-Object { $_[0] -eq 'pf_total_lead' -and [double]::Parse($_[1], $ci) -eq 0 })
                if (-not $lp.Count -or -not $ll.Count) { $bad += 'no lag pair (0.92 / 0) after the window' }
            }
            $pfRes = if ($bad.Count) { 'FAIL' } else { 'PASS' }
            $pfEv = ($parts -join '; ') + $(if ($bad.Count) { ' | ' + ($bad -join '; ') } else { '' })
        } catch { $pfEv = "query error: $($_.Exception.Message)" }
    } elseif ($pw.Status -ne 'done') { $pfEv = "pf test status $($pw.Status)" }
    $gpRes = 'FAIL'; $gpEv = 'gap test did not run'
    $gp = $Dis['block_split']
    if ($gp.Status -eq 'done' -and $SqlOk) {
        try {
            $G = IsoS $gp.Start; $G2 = IsoS $gp.Start.AddSeconds(120)
            $ev = Query-Rows ("SELECT count(*), coalesce(min(time)::text,'') FROM event WHERE kind='block_split' AND device_id='mtr-10' AND time >= '$G'::timestamptz AND time <= '$RunEndS'::timestamptz")
            $nb = Query-Rows ("SELECT count(*) FROM (SELECT time, quality, tag_id FROM sample UNION ALL SELECT time, quality, tag_id FROM counter_reading) x JOIN tag t ON t.id=x.tag_id WHERE t.device_id='mtr-10' AND x.quality<>0 AND x.time > '$G2'::timestamptz AND x.time <= '$RunEndS'::timestamptz AND NOT EXISTS (SELECT 1 FROM event e WHERE e.kind='service_start' AND x.time BETWEEN e.time AND e.time + interval '120 seconds')")
            $bad = @()
            if ([int]$ev[0][0] -lt 1) { $bad += 'no block_split event for mtr-10 after the gap was switched on' }
            if ([int]$nb[0][0] -ne 0) { $bad += "$($nb[0][0]) non-good mtr-10 rows after the split settled" }
            $gpRes = if ($bad.Count) { 'FAIL' } else { 'PASS' }
            $gpEv = "block_split events for mtr-10: $($ev[0][0]) (first $($ev[0][1]); one more per collector restart is normal); non-good mtr-10 rows after +120 s: $($nb[0][0])" + $(if ($bad.Count) { ' | ' + ($bad -join '; ') } else { '' })
        } catch { $gpEv = "query error: $($_.Exception.Message)" }
    } elseif ($gp.Status -ne 'done') { $gpEv = "gap test status $($gp.Status)" }

    # ---- (f) restart recovery
    $rsRes = 'FAIL'; $rsEv = ''
    $rs = $Dis['restart']
    if ($NoServiceControl) { $rsRes = 'N-A'; $rsEv = 'SIMULATED (-NoServiceControl): service not touched' }
    elseif ($rs.Status -eq 'done' -and $SqlOk) {
        try {
            $q = Query-Rows ("SELECT (SELECT count(*) FROM event WHERE kind='service_stop' AND time BETWEEN '$(IsoS $rs.Start.AddSeconds(-5))'::timestamptz AND '$(IsoS $rs.End.AddSeconds(60))'::timestamptz), (SELECT count(*) FROM event WHERE kind='service_start' AND time BETWEEN '$(IsoS $rs.Start)'::timestamptz AND '$(IsoS $rs.End.AddSeconds(60))'::timestamptz)")
            $rsRes = if ([int]$q[0][1] -ge 1) { 'PASS' } else { 'FAIL' }
            $rsEv = "service_stop events: $($q[0][0]); service_start events: $($q[0][1]); recovered (healthz 200) in $($script:RestartRecoveredS) s"
        } catch { $rsEv = "query error: $($_.Exception.Message)" }
    } else { $rsEv = "restart status $($rs.Status)" }
    $kl = $Dis['kill']; $klRes = 'FAIL'; $klEv = ''
    if ($NoServiceControl) { $klRes = 'N-A'; $klEv = 'SIMULATED (-NoServiceControl)' }
    elseif ($kl.Status -eq 'done') { $klRes = if ($script:KillRecoveredS -le 30) { 'PASS' } else { 'FAIL' }; $klEv = "$($kl.Note)" }
    else { $klEv = "kill status $($kl.Status): $($kl.Note)" }

    # ---- F4 / F5 quick facts
    $f4 = 'N-A'; $f4Ev = 'nothing listening on 9108'
    $ls = @(Get-NetTCPConnection -LocalPort 9108 -State Listen -ErrorAction SilentlyContinue)
    if ($ls.Count) { $nonLb = @($ls | Where-Object { $_.LocalAddress -notin '127.0.0.1', '::1' }); $f4 = if ($nonLb.Count) { 'FAIL' } else { 'PASS' }; $f4Ev = 'listening on ' + (($ls | ForEach-Object { $_.LocalAddress }) -join ',') }
    $f5 = 'N-A'; $f5Ev = 'service config not present (nothing to check)'
    if (Test-Path $SvcConfig) {
        $yamlHit = if (Test-Path $SvcConfig) { @(Select-String -Path $SvcConfig -Pattern '^\s*password\s*:' -ErrorAction SilentlyContinue).Count } else { 0 }
        $logHit = $false
        try {
            $pw = (Get-Secrets)['EMS_DB_PASSWORD']
            if ($pw -and (Test-Path $SvcLogs)) { $logHit = [bool](Select-String -Path (Join-Path $SvcLogs 'collector*.log') -SimpleMatch -Pattern $pw -Quiet -ErrorAction SilentlyContinue) }
        } catch { }
        $f5 = if ($yamlHit -eq 0 -and -not $logHit) { 'PASS' } else { 'FAIL' }; $f5Ev = "password lines in site.yaml: $yamlHit; password found in collector logs: $logHit"
    }

    # ---- checks table
    $dur = ($FinalCap - $StartUtc)
    Add-Check 'F1' 'vet / gofmt / test -race / CI file' 'MANUAL' 'not run by the driver (soak doc 1.1)'
    Add-Check 'F2' 'Read-only enforcement' 'MANUAL' 'tests + Modbus Slave spot check (soak doc 1.2/6.4); emssim refuses writes'
    Add-Check 'F3' 'Integration scenarios 5 consecutive runs' 'MANUAL' 'not run by the driver'
    Add-Check 'F4' 'Health on 127.0.0.1 only' $f4 $f4Ev
    Add-Check 'F5' 'No password in YAML/logs' $f5 $f5Ev
    $f6 = if ($klRes -eq 'FAIL') { 'FAIL' } elseif ($NoServiceControl) { 'N-A' } else { 'PENDING' }
    Add-Check 'F6' 'Service: auto start, reboot, restart on failure' $f6 ("restart on failure: $klRes ($klEv); auto-start after reboot: PENDING, run soak-post-reboot-check.ps1")
    Add-Check 'F7' 'Cross-builds' 'MANUAL' 'not run by the driver'
    $f8 = if ($dur.TotalSeconds -ge ($TotalSpan.TotalSeconds * 0.99) -and $nDev -eq 4) { 'PASS' } else { 'FAIL' }
    if ($NoServiceControl -or $Compressed) { $f8 = 'N-A' }
    Add-Check 'F8' 'Soak >= 8 h, 4 units on one connection' $f8 ("duration $(HM $dur) of planned $(HM $TotalSpan); enabled devices: $nDev" + $(if ($Compressed) { ' [compressed run]' } else { '' }))
    Add-Check 'F8a' 'No crash, memory flat' $memRes $memEv
    Add-Check 'F8b' 'Modbus stop/start: comm_fail, comm_restored' $mbRes $mbEv
    $f8c = if (($gap[0], $dup[0], $dup2[0], $bufRes, $cmpRes) -contains 'FAIL') { 'FAIL' } elseif ($NoServiceControl) { 'N-A' } elseif ($pgOk -eq $false) { 'FAIL' } else { 'PASS' }
    Add-Check 'F8c' 'PG outage: buffer, backfill, no gaps/dups, counts equal' $f8c ("gaps(1): $($gap[1]); dups(2/2b): $($dup[1])/$($dup2[1]); buffer peak $(Fmt $peak), drained by $(if ($drainBy) { IsoS $drainBy } else { 'n/a' }); final buffer: $bufEv; counts: $cmpEv" + $(if ($NoServiceControl) { ' [PG stop SIMULATED]' } else { '' }))
    $f8d = if (($dup[0], $dup2[0], $dup3[0], $rsRes) -contains 'FAIL') { 'FAIL' } elseif ($NoServiceControl) { 'N-A' } else { 'PENDING' }
    Add-Check 'F8d' 'Restart and reboot: no dups, events, replay' $f8d "service restart: $rsRes ($rsEv); dups 2/2b/2c: $($dup[1])/$($dup2[1])/$($dup3[1]); reboot part PENDING (post-reboot check)"
    $f8e = if ($nogood[0] -eq 'FAIL' -or ($nBadQ -gt 0) -or $pfRes -eq 'FAIL') { 'FAIL' } else { 'PASS' }
    Add-Check 'F8e' '27 tags + pf_total_lead decode, PF lead/lag' $f8e "tags with no good sample (8b): $($nogood[1]); bad_value/config_error rows: $nBadQ; PF lead/lag (mtr-11): $pfRes ($pfEv); block 8 values still to be compared with the simulator by hand"
    Add-Check 'F8f' 'Block-split test' $gpRes $gpEv
    Add-Check 'F9' 'Docs complete' 'MANUAL' 'not run by the driver'
    Add-Check 'F10' 'E1/E2/E3 recorded; verify: true' 'MANUAL' 'not run by the driver'
    # driver-level checks
    Add-Check 'D1' 'comm_fail+comm_restored within 20 s of emssim alloff/allon' $mbRes $mbEv
    Add-Check 'D2' 'No gaps outside excluded windows (block 1)' $gap[0] $gap[1]
    Add-Check 'D3' 'No duplicates (blocks 2, 2b, 2c)' $(if (($dup[0], $dup2[0], $dup3[0]) -contains 'FAIL') { 'FAIL' } else { 'PASS' }) "$($dup[1]) / $($dup2[1]) / $($dup3[1])"
    Add-Check 'D4' 'No unexplained counter decrease (block 5)' $unexpl $unexplEv
    Add-Check 'D5' 'Buffer drained at end (ems_buffer_rows == 0, db_up == 1)' $bufRes $bufEv
    Add-Check 'D6' 'DB rows == enqueued per process lifetime' $cmpRes $cmpEv
    Add-Check 'D7' 'Service restart recovery' $rsRes $rsEv
    Add-Check 'D8' 'Process kill: SCM restart within 30 s' $klRes $klEv
    Add-Check 'D9' 'Memory flat (<= 10 % after 60 min uptime)' $memRes $memEv
    Add-Check 'D10' 'PG outage: buffer rose and drained within limit' $(if ($NoServiceControl) { 'N-A' } elseif ($pgOk -eq $true) { 'PASS' } elseif ($pgD.Status -ne 'done') { 'FAIL' } else { 'FAIL' }) ("peak $(Fmt $peak) rows; drained by $(if ($drainBy) { IsoS $drainBy } else { 'never' }); limit ${DrainLimitS}s")
    $Report.Ok = $true
} catch {
    Add-Finding "evaluation error: $($_.Exception.Message)"
    Add-Check 'EVAL' 'evaluation' 'FAIL' $_.Exception.Message
}

# ===================================================================== results.md
try {
    $L = New-Object System.Collections.ArrayList
    function W([string]$s) { [void]$L.Add($s) }
    $failed = @($Checks | Where-Object { $_.Result -eq 'FAIL' })
    W "# Phase 2a soak results $(Get-Date -Format 'yyyy-MM-dd')"
    W ''
    W ("Run: start {0} ; end {1} ; duration {2}{3}" -f (IsoS $StartUtc), (IsoS $FinalCap), (HM ($FinalCap - $StartUtc)), $(if ($Compressed) { '  (COMPRESSED TEST RUN, scale 1/60)' } else { '' }))
    if ($NoServiceControl) { W '**TEST MODE: -NoServiceControl. PostgreSQL and collector service were NOT touched (steps SIMULATED).**' }
    W "Operator: automated driver tools\soak-run.ps1   Simulator: emssim   Config: $SvcConfig   OutDir: $OutDir"
    W ''
    W '## Versions'; W '| Item | Value |'; W '|---|---|'
    foreach ($k in $Versions.Keys) { W ("| {0} | {1} |" -f $k, (("$($Versions[$k])") -replace '\|', '/' -replace "`n", ' ')) }
    W ''
    W '## Preconditions checked'
    W '- [ ] Gate checks (gofmt, vet, test -race, 5x integration, cross-build): not run by the driver'
    W ("- [{0}] Preflight (service, healthz db=true, emssim, time sync, versions): preflight.txt" -f $(if ($pfFail.Count) { ' ' } else { 'x' }))
    W '- [x] Sampler: built into the driver, soak-mem.csv'
    W ''
    W '## Disruption log (UTC)'
    W '| # | Event | Planned | Actual start | Actual end | Status / notes |'; W '|---|---|---|---|---|---|'
    foreach ($k in $Dis.Keys) { $d = $Dis[$k]; W ("| {0} | {1} | {2} | {3} | {4} | {5}: {6} |" -f $d.Id, $d.Name, $d.Planned, (Iso $d.Start), (Iso $d.End), $d.Status, ($d.Note -replace '\|', '/')) }
    W ''
    W '## Query parameters used'
    W ('`' + $paramLine + '`  (reboot_* not passed: reboot is deferred to soak-post-reboot-check.ps1)')
    W ''
    W '## Exit checklist'
    W '| # | Item | Result (PASS/FAIL/N-A/PENDING/PARTIAL/MANUAL) | Evidence (file, query block, number) |'; W '|---|---|---|---|'
    foreach ($c in $Checks) { W ("| {0} | {1} | **{2}** | {3} |" -f $c.Id, $c.Item, $c.Result, (("$($c.Evidence)") -replace '\|', '/' -replace "`n", ' ')) }
    W ''
    W 'Evidence files: soak_check.txt (all SQL blocks), soak-mem.csv, metrics\ (raw /metrics before each stop), disruptions.csv, transcript.log, preflight.txt, w32tm-before.txt, w32tm-after.txt, emssim-out-*.log (emssim-state.json lives in the parent folder).'
    W ''
    W '## Memory (per process lifetime)'
    W '| process_start_unix | samples | minutes | rss@60min MB | rss_end MB | rss_max MB | growth % | goroutines_end | verdict |'; W '|---|---|---|---|---|---|---|---|---|'
    foreach ($m in $memRows) { W ("| {0} | {1} | {2} | {3} | {4} | {5} | {6} | {7} | {8} |" -f $m.Unix, $m.Samples, $m.Minutes, $m.Rss60, $m.RssEnd, $m.RssMax, $m.Growth, $m.Goroutines, $m.Verdict) }
    W ''
    W '## Counters: DB vs ems_rows_enqueued_total'
    W '| Lifetime | process_start_unix | enq_counter (last capture) | DB counter_reading rows (6b) | Difference | enq_sample | DB sample rows | Within tolerance |'; W '|---|---|---|---|---|---|---|---|'
    foreach ($c in $cmpRows) { W ("| {0} | {1} | {2} | {3} | {4} | {5} | {6} | {7} |" -f $c.Lifetime, $c.Unix, $c.Enq, $c.Db, $c.Diff, $c.EnqS, $c.DbS, $c.Ok) }
    W ''
    W '## soak_check.sql results (key numbers)'
    foreach ($p in @(@('Gaps (block 1)', '1. GAPS'), @('Duplicates (2)', '2. DUPLICATES'), @('Near-duplicates (2b)', '2b.'), @('Event duplicates (2c)', '2c.'), @('comm_fail outside outage (3c)', '3c.'), @('Tags without good sample (8b)', '8b.'))) {
        $n = if ($SqlOk) { Sect-Rows $p[1] } else { $null }
        W ("- {0}: {1} rows" -f $p[0], $(if ($null -eq $n) { 'n/a' } else { $n }))
    }
    W '- Row totals (block 6) and per-lifetime segments (6b): see soak_check.txt'
    W ''
    W '## Events observed (block 4b)'
    $c4 = if ($SqlOk) { Sect '4b.' } else { $null }
    W '```'; if ($c4) { W ($c4 -replace '^4b[^\r\n]*[\r\n]+', '').TrimEnd() }; W '```'
    W ''
    W '## Findings and deviations'
    if ($Findings.Count -eq 0) { W '- none recorded by the driver' } else { foreach ($f in $Findings) { W "- $f" } }
    W '- Reboot (T+2:30) deferred to the user: run tools\soak-post-reboot-check.ps1 after the reboot; it appends to this file.'
    W '- Modbus outage is emssim alloff/allon (control port): meter counters keep running, no counter_reset expected. emssim state file: <soak root>\emssim-state.json (counters persist across emssim restarts).'
    W '- Block split: gap 10 stays on from T+3:30 to the end; extra_excl covers the first 2 min of it.'
    W ''
    W '## Open items'
    W '- E1/E2/E3 and template verify flags: record by hand'
    W ''
    W '## Sign-off'
    W ("Driver verdict: {0} ({1} FAIL)   Phase 2a exit: <PASS / PASS with deviations / FAIL>   Date:   Signed:" -f $(if ($failed.Count) { 'FAIL' } else { 'PASS (evaluated items)' }), $failed.Count)
    Set-Content -Path (Join-Path $OutDir 'results.md') -Value $L -Encoding UTF8
    $Checks | Export-Csv -Path (Join-Path $OutDir 'checks.csv') -NoTypeInformation -Encoding UTF8
    Set-Content -Path (Join-Path $OutDir 'state.json') -Value (@{
        outdir = $OutDir; start_utc = (Iso $StartUtc); run_start = (IsoS $StartUtc.AddMinutes(-1)); run_end = (IsoS $FinalCap.AddMinutes(1)); status = 'finished'
        params = $paramLine; compressed = [bool]$Compressed; no_service_control = [bool]$NoServiceControl
    } | ConvertTo-Json)
    $exit = if ($failed.Count) { 1 } else { 0 }
    Head ("Result: {0} FAIL item(s); results: {1}" -f $failed.Count, (Join-Path $OutDir 'results.md'))
    foreach ($c in $Checks) { Write-Host ("  {0,-5} {1,-8} {2}" -f $c.Id, $c.Result, $c.Item) }
} catch {
    Write-Host "ERROR writing results: $($_.Exception.Message)" -ForegroundColor Red
    $exit = 1
}
$null = Stop-Transcript
exit $exit
