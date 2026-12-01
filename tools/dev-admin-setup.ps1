#Requires -Version 5.1
<#
.SYNOPSIS
  One-shot admin setup of the Q-Tech EMS dev PC for the Phase 2a soak test.

.DESCRIPTION
  Steps (all idempotent, run in this order; use -Steps to run a subset):
    TimescaleDB    install TimescaleDB files into PostgreSQL 17, set shared_preload_libraries
                   and listen_addresses in postgresql.conf, restart, verify.
    Migrations     CREATE EXTENSION timescaledb in ems_dev, apply db/migrations (up), verify.
    Firewall       disable (not delete) the inbound "PostgreSQL Server" allow rules.
    TimeSync       point w32time at time.windows.com + pool.ntp.org and resync.
    ServiceSecret  write the DB password file for the service (locked-down ACL).
    ServiceInstall build/copy the collector to C:\ProgramData\QtecEMS, generate site.yaml,
                   install + start the QtechEmsCollector service and check health.

  Needs an elevated PowerShell, except with -DryRun (prints every action, changes
  nothing; read-only probes only). Passwords are read from
  %USERPROFILE%\.qtech-ems\dev-db-secrets.txt into variables and are never printed.
  Transcript: %ProgramData%\QtecEMS\logs\admin-setup-<timestamp>.log

.PARAMETER DryRun
  Print every action, change nothing.

.PARAMETER Steps
  Subset of steps to run (default: all).

.PARAMETER Simulator
  Emssim (default, 127.0.0.1:5020, config site.emssim.yaml) or ModbusSlave
  (127.0.0.1:502, config site.dev.yaml). Selects the config the service uses.

.EXAMPLE
  Set-ExecutionPolicy -Scope Process Bypass; & D:\Qtec-EMS\tools\dev-admin-setup.ps1 -DryRun
  & D:\Qtec-EMS\tools\dev-admin-setup.ps1
#>
[CmdletBinding()]
param(
    [switch]$DryRun,
    [ValidateSet('TimescaleDB', 'Migrations', 'Firewall', 'TimeSync', 'ServiceSecret', 'ServiceInstall')]
    [string[]]$Steps = @('TimescaleDB', 'Migrations', 'Firewall', 'TimeSync', 'ServiceSecret', 'ServiceInstall'),
    [ValidateSet('ModbusSlave', 'Emssim')]
    [string]$Simulator = 'Emssim'
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2.0

# ----------------------------------------------------------------- constants
$AllSteps      = @('TimescaleDB', 'Migrations', 'Firewall', 'TimeSync', 'ServiceSecret', 'ServiceInstall')
$RepoRoot      = Split-Path -Parent $PSScriptRoot
$PgService     = 'postgresql-x64-17'
$PgRoot        = 'C:\Program Files\PostgreSQL\17'
$PgConf        = Join-Path $PgRoot 'data\postgresql.conf'
$TsZipSha256   = 'CDCDD788F80FAC9E47AE79170B1EA244743B4456D53450CCD441E8236C382E67'
$TsDir         = Join-Path $env:USERPROFILE 'Downloads\timescaledb-2.32.1-pg17'
$TsZip         = Join-Path $TsDir 'timescaledb-postgresql-17-windows-amd64.zip'
$TsSrc         = Join-Path $TsDir 'extracted\timescaledb'
$SecretsFile   = Join-Path $env:USERPROFILE '.qtech-ems\dev-db-secrets.txt'
$DbName        = 'ems_dev'
$DbUser        = 'ems'
$PgHost        = '127.0.0.1'
$PgPort        = 5432

$QRoot         = Join-Path $env:ProgramData 'QtecEMS'
$LogDir        = Join-Path $QRoot 'logs'
$BinDir        = Join-Path $QRoot 'bin'
$CfgDir        = Join-Path $QRoot 'config'
$TplDir        = Join-Path $QRoot 'templates'
$DataDir       = Join-Path $QRoot 'data'
$SecretDir     = Join-Path $QRoot 'secrets'
$SecretPath    = Join-Path $SecretDir 'db-password.txt'
$SvcName       = 'QtechEmsCollector'
$SvcExe        = Join-Path $BinDir 'collector.exe'
$SvcConfig     = Join-Path $CfgDir 'site.yaml'
$DistExe       = Join-Path $RepoRoot 'edge\collector\dist\collector-windows-amd64.exe'
$BuildScript   = Join-Path $RepoRoot 'edge\collector\scripts\build.ps1'
$TplSrc        = Join-Path $RepoRoot 'edge\collector\templates'
$MigrateScript = Join-Path $RepoRoot 'db\scripts\apply-migrations.ps1'
$HealthUrl     = 'http://127.0.0.1:9108/healthz'

if ($Simulator -eq 'Emssim') {
    $SrcConfig = Join-Path $RepoRoot 'edge\collector\config\site.emssim.yaml'; $SimPort = 5020
} else {
    $SrcConfig = Join-Path $RepoRoot 'edge\collector\config\site.dev.yaml';    $SimPort = 502
}

# SIDs (locale independent)
$SidSystem = 'S-1-5-18'
$SidAdmins = 'S-1-5-32-544'
$SidUsers  = 'S-1-5-32-545'

$script:Changed = $false
$script:Secrets = $null

# ------------------------------------------------------------------- helpers
function Info([string]$m) { Write-Host "  $m" }
function Warn([string]$m) { Write-Host "  WARNING: $m" -ForegroundColor Yellow }
function Head([string]$m) { Write-Host ''; Write-Host "=== $m ===" -ForegroundColor Cyan }

function Test-Elevated {
    $p = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
    return $p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

# Runs a state-changing action, or only prints it under -DryRun.
function Act {
    param([string]$Desc, [scriptblock]$Do)
    $script:Changed = $true
    if ($DryRun) { Write-Host "  [DRY-RUN] would: $Desc" -ForegroundColor Yellow; return }
    Write-Host "  -> $Desc"
    & $Do
}

# Runs a native command; returns @{Code; Out}. Never throws on a non-zero exit
# (PowerShell 5.1 turns native stderr into terminating errors under 'Stop').
function Invoke-Native {
    param([string]$File, [string[]]$ArgList = @(), [switch]$Fail)
    $prev = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $out = & $File @ArgList 2>&1 | ForEach-Object { "$_" }
        $code = $LASTEXITCODE
    } finally { $ErrorActionPreference = $prev }
    $text = (@($out) -join "`n").Trim()
    if ($Fail -and $code -ne 0) { throw "$([IO.Path]::GetFileName($File)) $($ArgList[0]) failed (exit $code): $text" }
    return @{ Code = $code; Out = $text }
}

function Get-PsqlPath {
    $c = Get-Command psql -ErrorAction SilentlyContinue
    if ($c) { return $c.Source }
    $f = Join-Path $PgRoot 'bin\psql.exe'
    if (Test-Path $f) { return $f }
    throw "psql not found on PATH or at $f"
}

# Reads dev-db-secrets.txt (KEY=VALUE lines) into a hashtable. Values are never printed.
function Get-Secrets {
    if ($script:Secrets) { return $script:Secrets }
    if (-not (Test-Path $SecretsFile)) { throw "secrets file not found: $SecretsFile" }
    $h = @{}
    foreach ($line in Get-Content $SecretsFile) {
        if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$') { $h[$Matches[1]] = $Matches[2] }
    }
    foreach ($k in 'POSTGRES_PASSWORD', 'EMS_DB_PASSWORD') {
        if (-not $h.ContainsKey($k) -or [string]::IsNullOrEmpty($h[$k])) { throw "$k missing in $SecretsFile" }
    }
    $script:Secrets = $h
    return $h
}

# Runs one SQL statement through psql; returns trimmed output. SQL must not use double quotes.
function Invoke-Psql {
    param([string]$User, [string]$Db, [string]$Sql)
    $pw = if ($User -eq 'postgres') { (Get-Secrets)['POSTGRES_PASSWORD'] } else { (Get-Secrets)['EMS_DB_PASSWORD'] }
    $a = @('-h', $PgHost, '-p', "$PgPort", '-U', $User, '-d', $Db, '-X', '-A', '-t', '-w', '-v', 'ON_ERROR_STOP=1', '-c', $Sql)
    $env:PGPASSWORD = $pw
    try { $r = Invoke-Native (Get-PsqlPath) $a } finally { Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue }
    if ($r.Code -ne 0) { throw "psql ($User@$Db) failed: $($r.Out)" }
    return $r.Out
}

function Test-SameFile([string]$A, [string]$B) {
    if (-not ((Test-Path $A) -and (Test-Path $B))) { return $false }
    if ((Get-Item $A).Length -ne (Get-Item $B).Length) { return $false }
    return (Get-FileHash $A -Algorithm SHA256).Hash -eq (Get-FileHash $B -Algorithm SHA256).Hash
}

function Wait-Until([scriptblock]$Cond, [int]$Seconds, [string]$What) {
    $end = (Get-Date).AddSeconds($Seconds)
    while ((Get-Date) -lt $end) {
        try { if (& $Cond) { return } } catch { }
        Start-Sleep -Milliseconds 700
    }
    throw "timeout after ${Seconds}s waiting for: $What"
}

function Test-ProtectedAcl([string]$Path) {
    if (-not (Test-Path $Path)) { return $false }
    return (Get-Acl $Path).AreAccessRulesProtected
}

# --- postgresql.conf editing (encoding, BOM and line endings preserved) ------
function Read-Conf([string]$Path) {
    $bytes = [IO.File]::ReadAllBytes($Path)
    $bom = ($bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF)
    if ($bom) { $enc = New-Object Text.UTF8Encoding($true); $text = $enc.GetString($bytes, 3, $bytes.Length - 3) }
    else { $enc = [Text.Encoding]::GetEncoding(28591); $text = $enc.GetString($bytes) }  # Latin-1: lossless round trip
    return @{ Text = $text; Bom = $bom; Enc = $enc }
}
function Write-Conf([string]$Path, $Conf, [string]$NewText) {
    $body = $Conf.Enc.GetBytes($NewText)
    if ($Conf.Bom) { $body = [byte[]](@(0xEF, 0xBB, 0xBF) + $body) }
    [IO.File]::WriteAllBytes($Path, $body)
}
# Returns the new text. Active lines are edited in place (last active one wins);
# otherwise the setting is appended. shared_preload_libraries keeps other libraries.
function Set-ConfSetting([string]$Text, [string]$Key, [string]$Value, [switch]$MergeList) {
    $nl = if ($Text.Contains("`r`n")) { "`r`n" } else { "`n" }
    $lines = [Collections.Generic.List[string]]($Text -split "`r?`n")
    $re = '^\s*' + [regex]::Escape($Key) + '\s*=\s*(?:''([^'']*)''|([^\s#]+))'
    $idx = -1
    for ($i = 0; $i -lt $lines.Count; $i++) { if ($lines[$i] -match $re) { $idx = $i } }
    $want = $Value
    if ($idx -ge 0) {
        $m = [regex]::Match($lines[$idx], $re)
        $cur = if ($m.Groups[1].Success) { $m.Groups[1].Value } else { $m.Groups[2].Value }
        if ($MergeList) {
            $libs = @($cur -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ })
            if ($libs -contains $Value) { return $Text }
            $want = (@($libs) + $Value) -join ','
        } elseif ($cur -eq $Value) { return $Text }
        $lines[$idx] = "$Key = '$want'"
    } else {
        $at = $lines.Count
        if ($at -gt 0 -and $lines[$at - 1] -eq '') { $at-- }   # keep trailing newline
        $lines.Insert($at, "$Key = '$want'")
    }
    return ($lines -join $nl)
}

# --------------------------------------------------------------------- steps
function Step-TimescaleDB {
    Head 'TimescaleDB'
    if (Test-Path $TsZip) {
        $h = (Get-FileHash $TsZip -Algorithm SHA256).Hash
        if ($h -ne $TsZipSha256) { throw "TimescaleDB zip SHA256 mismatch: got $h, expected $TsZipSha256" }
        Info 'zip SHA256 verified'
    } else { Warn "zip not found ($TsZip); skipping hash check" }
    if (-not (Test-Path $TsSrc)) { throw "extracted TimescaleDB folder not found: $TsSrc" }
    if (-not (Test-Path $PgConf)) { throw "postgresql.conf not found: $PgConf" }
    $null = Get-Secrets

    # files to install
    $plan = @()
    foreach ($f in Get-ChildItem $TsSrc -File -Filter 'timescaledb*.dll') { $plan += @{ Src = $f.FullName; Dst = Join-Path $PgRoot "lib\$($f.Name)" } }
    foreach ($f in Get-ChildItem $TsSrc -File | Where-Object { $_.Name -eq 'timescaledb.control' -or $_.Name -like 'timescaledb--*.sql' }) {
        $plan += @{ Src = $f.FullName; Dst = Join-Path $PgRoot "share\extension\$($f.Name)" }
    }
    $todo = @($plan | Where-Object { -not (Test-SameFile $_.Src $_.Dst) })
    Info "$($plan.Count) TimescaleDB files in source, $($todo.Count) need copying"

    # conf
    $conf = Read-Conf $PgConf
    $new = Set-ConfSetting $conf.Text 'shared_preload_libraries' 'timescaledb' -MergeList
    $new = Set-ConfSetting $new 'listen_addresses' 'localhost'
    $confChanged = ($new -ne $conf.Text)
    Info ("postgresql.conf needs changes: " + $confChanged)

    # running state
    $runOk = $false
    try {
        $spl = Invoke-Psql 'postgres' 'postgres' 'SHOW shared_preload_libraries'
        $lis = Invoke-Psql 'postgres' 'postgres' 'SHOW listen_addresses'
        $runOk = ($spl -match 'timescaledb') -and ($lis -eq 'localhost')
        Info "running server: shared_preload_libraries='$spl' listen_addresses='$lis'"
    } catch { Info "could not query running server ($($_.Exception.Message))" }

    $needRestart = ($todo.Count -gt 0) -or $confChanged -or (-not $runOk)
    if ($needRestart) {
        $svc = Get-Service $PgService
        if ($svc.Status -ne 'Stopped') {
            Act "stop service $PgService" { Stop-Service $PgService -Force; $svc.WaitForStatus('Stopped', [TimeSpan]::FromSeconds(60)) }
        }
        foreach ($t in $todo) {
            $d = $t.Dst; $s = $t.Src
            Act "copy $([IO.Path]::GetFileName($s)) -> $(Split-Path $d -Parent)" { Copy-Item -LiteralPath $s -Destination $d -Force }
        }
        if ($confChanged) {
            $bak = "$PgConf.bak-$(Get-Date -Format 'yyyyMMdd-HHmmss')"
            Act "back up postgresql.conf -> $bak" { Copy-Item -LiteralPath $PgConf -Destination $bak }
            Act "set shared_preload_libraries='timescaledb' and listen_addresses='localhost' in postgresql.conf" { Write-Conf $PgConf $conf $new }
        }
        Act "start service $PgService and wait until it accepts connections" {
            Start-Service $PgService
            Wait-Until { (Invoke-Psql 'postgres' 'postgres' 'SELECT 1') -eq '1' } 90 'PostgreSQL to accept connections'
        }
    } else { Info 'files, conf and running server already correct' }

    if ($DryRun -and $needRestart) { Info '[DRY-RUN] verification skipped (nothing was changed)'; return }
    $spl = Invoke-Psql 'postgres' 'postgres' 'SHOW shared_preload_libraries'
    $lis = Invoke-Psql 'postgres' 'postgres' 'SHOW listen_addresses'
    if ($spl -notmatch 'timescaledb') { throw "shared_preload_libraries is '$spl' (no timescaledb)" }
    if ($lis -ne 'localhost') { throw "listen_addresses is '$lis' (expected localhost)" }
    Info "verified: shared_preload_libraries='$spl', listen_addresses='$lis'"
    $listen = @(Get-NetTCPConnection -LocalPort $PgPort -State Listen -ErrorAction SilentlyContinue)
    $bad = @($listen | Where-Object { $_.LocalAddress -notin @('127.0.0.1', '::1') })
    Info ("port $PgPort listening on: " + (($listen | ForEach-Object { $_.LocalAddress }) -join ', '))
    if ($listen.Count -eq 0) { throw "nothing is listening on port $PgPort" }
    if ($bad.Count -gt 0) { throw "port $PgPort is listening on non-loopback address(es): $(($bad | ForEach-Object { $_.LocalAddress }) -join ', ')" }
}

function Step-Migrations {
    Head 'Migrations'
    $sec = Get-Secrets
    # extension
    $hasExt = (Invoke-Psql $DbUser $DbName "SELECT count(*) FROM pg_extension WHERE extname='timescaledb'") -eq '1'
    if ($hasExt) { Info 'timescaledb extension already created' }
    else {
        Act "CREATE EXTENSION IF NOT EXISTS timescaledb in $DbName (as $DbUser, falling back to postgres)" {
            try { $null = Invoke-Psql $DbUser $DbName 'CREATE EXTENSION IF NOT EXISTS timescaledb' }
            catch {
                Info "ems cannot create the extension ($($_.Exception.Message)); using postgres"
                $null = Invoke-Psql 'postgres' $DbName 'CREATE EXTENSION IF NOT EXISTS timescaledb'
            }
        }
    }
    # schema privilege (PostgreSQL 15+ public schema is not world-writable)
    $canCreate = (Invoke-Psql 'postgres' $DbName "SELECT has_schema_privilege('$DbUser','public','CREATE')") -eq 't'
    if (-not $canCreate) {
        Act "GRANT ALL ON SCHEMA public TO $DbUser in $DbName (role lacked CREATE)" { $null = Invoke-Psql 'postgres' $DbName "GRANT ALL ON SCHEMA public TO $DbUser" }
    }
    # migrations
    $hasSite = (Invoke-Psql $DbUser $DbName "SELECT to_regclass('public.site') IS NOT NULL") -eq 't'
    if ($hasSite) { Info 'table "site" exists: migrations already applied' }
    else {
        $dsn = "postgres://${DbUser}@${PgHost}:${PgPort}/$DbName"
        Act "apply migrations up: $MigrateScript -Dsn $dsn -Direction up" {
            $env:PGPASSWORD = $sec['EMS_DB_PASSWORD']
            try { & $MigrateScript -Dsn $dsn -Direction up } finally { Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue }
        }
    }
    if ($DryRun -and -not $hasSite) { Info '[DRY-RUN] hypertable verification skipped'; return }
    $n = Invoke-Psql $DbUser $DbName "SELECT count(*) FROM timescaledb_information.hypertables WHERE hypertable_name IN ('sample','counter_reading','event')"
    if ($n -ne '3') { throw "expected 3 hypertables (sample, counter_reading, event), found $n" }
    Info 'verified: 3 hypertables (sample, counter_reading, event)'
}

function Step-Firewall {
    Head 'Firewall'
    function Show-Rules($label) {
        Info $label
        foreach ($r in @(Get-NetFirewallRule -DisplayName 'PostgreSQL Server' -ErrorAction SilentlyContinue)) {
            $pf = $r | Get-NetFirewallPortFilter
            Info ("   {0}  enabled={1} dir={2} action={3} profile={4} proto={5} port={6}" -f $r.Name, $r.Enabled, $r.Direction, $r.Action, $r.Profile, $pf.Protocol, $pf.LocalPort)
        }
    }
    $rules = @(Get-NetFirewallRule -DisplayName 'PostgreSQL Server' -ErrorAction SilentlyContinue)
    if ($rules.Count -eq 0) { Info 'no "PostgreSQL Server" rules present'; return }
    Show-Rules 'before:'
    $on = @($rules | Where-Object { "$($_.Enabled)" -eq 'True' })
    if ($on.Count -eq 0) { Info 'all rules already disabled'; return }
    Act "disable $($on.Count) inbound rule(s) named 'PostgreSQL Server' (not deleted)" {
        foreach ($r in $on) { Disable-NetFirewallRule -Name $r.Name }
    }
    if (-not $DryRun) { Show-Rules 'after:' }
}

function Step-TimeSync {
    Head 'TimeSync'
    $peers = 'time.windows.com,0x9 pool.ntp.org,0x9'
    $p = Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Services\W32Time\Parameters'
    $curPeers = "$($p.NtpServer)".Trim(); $curType = "$($p.Type)"
    Info "current: NtpServer='$curPeers' Type=$curType"
    $configured = ($curType -eq 'NTP') -and ($curPeers -ieq $peers)
    if ($configured) { Info 'peer list already configured' }
    else {
        Act "w32tm /config /manualpeerlist:`"$peers`" /syncfromflags:manual /update" {
            $null = Invoke-Native 'w32tm.exe' @('/config', "/manualpeerlist:$peers", '/syncfromflags:manual', '/update') -Fail
        }
        Act 'restart service w32time' { Restart-Service w32time -Force; Start-Sleep -Seconds 2 }
    }
    if ($DryRun) { Info '[DRY-RUN] would: w32tm /resync, then show w32tm /query /status'; return }
    $ok = $false
    for ($i = 1; $i -le 3 -and -not $ok; $i++) {
        $r = Invoke-Native 'w32tm.exe' @('/resync')
        Info ("resync attempt ${i}: " + ($r.Out -replace "`n", ' '))
        if ($r.Code -eq 0) { $ok = $true } else { Start-Sleep -Seconds 3 }
    }
    if (-not $ok) { Warn 'resync did not succeed (network?); the peer list is set and w32time will retry on its own' }
    $s = Invoke-Native 'w32tm.exe' @('/query', '/status')
    foreach ($l in ($s.Out -split "`n")) { if ($l -match '^(Leap|Stratum|Source|Last Successful|Root Dispersion|Phase Offset|Poll Interval)') { Info "   $l" } }
}

function Step-ServiceSecret {
    Head 'ServiceSecret'
    $pw = (Get-Secrets)['EMS_DB_PASSWORD']
    $want = (New-Object Text.UTF8Encoding($false)).GetBytes($pw)    # no newline, no BOM
    $contentOk = (Test-Path $SecretPath) -and ([Convert]::ToBase64String([IO.File]::ReadAllBytes($SecretPath)) -eq [Convert]::ToBase64String($want))
    $aclOk = $false
    if (Test-Path $SecretPath) {
        $acl = Get-Acl $SecretPath
        $rules = @($acl.Access)
        $sids = @($rules | ForEach-Object { $_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value } | Sort-Object)
        $wantSids = (@($SidSystem, $SidAdmins) | Sort-Object) -join ','
        $aclOk = $acl.AreAccessRulesProtected -and ($rules.Count -eq 2) -and (($sids -join ',') -eq $wantSids)
        if ($aclOk) {
            foreach ($r in $rules) {
                $sid = $r.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value
                $w = [int]($r.FileSystemRights -band [Security.AccessControl.FileSystemRights]::WriteData)
                if ($sid -eq $SidSystem -and $w -ne 0) { $aclOk = $false }
                if ($sid -eq $SidAdmins -and $r.FileSystemRights -ne [Security.AccessControl.FileSystemRights]::FullControl) { $aclOk = $false }
            }
        }
    }
    if (-not (Test-Path $SecretDir)) { Act "create folder $SecretDir" { $null = New-Item -ItemType Directory -Force -Path $SecretDir } }
    if (-not (Test-ProtectedAcl $SecretDir)) {
        Act "lock down $SecretDir (inheritance removed; SYSTEM and Administrators full)" {
            $null = Invoke-Native 'icacls.exe' @($SecretDir, '/inheritance:r', '/grant:r', "*${SidSystem}:(OI)(CI)F", "*${SidAdmins}:(OI)(CI)F") -Fail
        }
    }
    if ($contentOk -and $aclOk) { Info "$SecretPath already correct"; return }
    Act "write $SecretPath (EMS_DB_PASSWORD, no newline) with ACL: inheritance removed, SYSTEM:R, Administrators:F" {
        if (-not (Test-Path $SecretPath)) { [IO.File]::WriteAllBytes($SecretPath, [byte[]]@()) }   # create empty first, lock, then fill
        $null = Invoke-Native 'icacls.exe' @($SecretPath, '/inheritance:r', '/grant:r', "*${SidSystem}:(R)", "*${SidAdmins}:(F)") -Fail
        [IO.File]::WriteAllBytes($SecretPath, $want)
    }
    if (-not $DryRun) {
        if ([Convert]::ToBase64String([IO.File]::ReadAllBytes($SecretPath)) -ne [Convert]::ToBase64String($want)) { throw 'secret file content check failed' }
        $r = Invoke-Native 'icacls.exe' @($SecretPath) -Fail
        Info 'ACL now:'
        foreach ($l in ($r.Out -split "`n")) { if ($l.Trim()) { Info "   $($l.Trim())" } }
    }
}

# Rewrites the chosen dev config for the service: absolute paths, password_file.
function New-ServiceConfigText {
    $text = [IO.File]::ReadAllText($SrcConfig)
    $hdr = "# Generated by tools\dev-admin-setup.ps1 from $([IO.Path]::GetFileName($SrcConfig)) (simulator: $Simulator). Do not edit; re-run the script.`n"
    $rules = @(
        @{ Name = 'password_env';  Re = '(?m)^([ \t]*)password_env:.*\r?\n';             To = "password_file: '$SecretPath'`n" },
        @{ Name = 'templates_dir'; Re = '(?m)^()templates_dir:.*$';                      To = "templates_dir: '$TplDir'" },
        @{ Name = 'buffer.path';   Re = '(?m)^([ \t]+)path:[ \t]*\./data/buffer\.db.*$'; To = "path: '$(Join-Path $DataDir 'buffer.db')'" },
        @{ Name = 'logging.file';  Re = '(?m)^([ \t]+)file:[ \t]*\./logs/collector\.log.*$'; To = "file: '$(Join-Path $LogDir 'collector.log')'" }
    )
    foreach ($r in $rules) {
        if (([regex]::Matches($text, $r.Re)).Count -ne 1) { throw "cannot rewrite $($r.Name) in $SrcConfig (expected exactly one match); config layout changed?" }
        $to = $r.To
        $text = [regex]::Replace($text, $r.Re, [Text.RegularExpressions.MatchEvaluator]{ param($m) $m.Groups[1].Value + $to })
    }
    return ($hdr + $text.Replace("`r`n", "`n"))
}

function Step-ServiceInstall {
    Head "ServiceInstall (simulator: $Simulator, config: $([IO.Path]::GetFileName($SrcConfig)))"
    if (-not $DryRun -and -not (Test-Path $SecretPath)) { throw "$SecretPath missing: run the ServiceSecret step first" }
    if (-not (Test-Path $SrcConfig)) { throw "source config not found: $SrcConfig" }

    # build
    if (-not (Test-Path $DistExe)) {
        Act "build the collector: $BuildScript" {
            $r = Invoke-Native 'powershell.exe' @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $BuildScript) -Fail
            Info $r.Out
        }
        if ($DryRun) { Info '[DRY-RUN] dist exe will exist after the build' }
    } else { Info "dist exe present: $DistExe" }

    # what changes
    $newCfg = New-ServiceConfigText
    $oldCfg = if (Test-Path $SvcConfig) { [IO.File]::ReadAllText($SvcConfig) } else { $null }
    $cfgChanged = ($oldCfg -ne $newCfg)
    $exeChanged = if (Test-Path $DistExe) { -not (Test-SameFile $DistExe $SvcExe) } else { $true }
    $tplPlan = @()
    if (Test-Path $TplSrc) {
        foreach ($f in Get-ChildItem $TplSrc -File -Recurse) {
            $rel = $f.FullName.Substring($TplSrc.Length).TrimStart('\')
            $dst = Join-Path $TplDir $rel
            if (-not (Test-SameFile $f.FullName $dst)) { $tplPlan += @{ Src = $f.FullName; Dst = $dst } }
        }
    } else { throw "templates folder not found: $TplSrc" }
    Info "exe changed: $exeChanged; config changed: $cfgChanged; templates to copy: $($tplPlan.Count)"

    $svc = Get-Service -Name $SvcName -ErrorAction SilentlyContinue
    $imageOk = $false
    if ($svc) {
        $img = ("$((Get-ItemProperty "HKLM:\SYSTEM\CurrentControlSet\Services\$SvcName").ImagePath)" -replace '"', '')
        $imageOk = $img.ToLower().Contains($SvcExe.ToLower()) -and $img.ToLower().Contains($SvcConfig.ToLower())
        Info "service exists (status $($svc.Status)); registered command line matches: $imageOk"
    } else { Info 'service not installed yet' }

    # folders
    foreach ($d in @($QRoot, $BinDir, $CfgDir, $TplDir, $DataDir, $LogDir)) {
        if (-not (Test-Path $d)) { Act "create folder $d" { $null = New-Item -ItemType Directory -Force -Path $d } }
    }
    if (-not (Test-ProtectedAcl $BinDir)) {
        Act "lock down $BinDir (SYSTEM/Administrators full, Users read+execute; the service runs as SYSTEM)" {
            $null = Invoke-Native 'icacls.exe' @($BinDir, '/inheritance:r', '/grant:r', "*${SidSystem}:(OI)(CI)F", "*${SidAdmins}:(OI)(CI)F", "*${SidUsers}:(OI)(CI)RX") -Fail
        }
    }

    # stop the service before touching exe/config
    $running = $svc -and ($svc.Status -ne 'Stopped')
    if ($running -and ($exeChanged -or $cfgChanged -or -not $imageOk)) {
        Act "stop service $SvcName" { Stop-Service $SvcName -Force; $svc.WaitForStatus('Stopped', [TimeSpan]::FromSeconds(30)) }
    }

    if ($exeChanged) { Act "copy collector exe -> $SvcExe" { Copy-Item -LiteralPath $DistExe -Destination $SvcExe -Force } }
    foreach ($t in $tplPlan) {
        $s = $t.Src; $d = $t.Dst
        Act "copy template $([IO.Path]::GetFileName($s)) -> $(Split-Path $d -Parent)" {
            $null = New-Item -ItemType Directory -Force -Path (Split-Path $d -Parent)
            Copy-Item -LiteralPath $s -Destination $d -Force
        }
    }
    if ($cfgChanged) {
        Act "write $SvcConfig (password_file, absolute templates/buffer/log paths)" {
            [IO.File]::WriteAllText($SvcConfig, $newCfg, (New-Object Text.UTF8Encoding($false)))
        }
    }

    # validate, install, start
    if ($DryRun) {
        if ($exeChanged -or $cfgChanged) { Info "[DRY-RUN] would: $SvcExe validate -config $SvcConfig" }
    } else {
        $v = Invoke-Native $SvcExe @('validate', '-config', $SvcConfig)
        Info (($v.Out -split "`n" | Select-Object -First 3) -join ' | ')
        if ($v.Code -ne 0) { throw "collector validate failed: $($v.Out)" }
    }
    $installed = [bool]$svc
    if ($installed -and -not $imageOk) {
        Act "uninstall the old service registration" { $null = Invoke-Native $SvcExe @('uninstall', '-config', $SvcConfig) -Fail; Start-Sleep -Seconds 2 }
        $installed = $false
    }
    if (-not $installed) { Act "$SvcExe install -config $SvcConfig" { $null = Invoke-Native $SvcExe @('install', '-config', $SvcConfig) -Fail } }
    $svc = if ($DryRun) { $svc } else { Get-Service -Name $SvcName }
    if ((-not $svc) -or $svc.Status -ne 'Running') {
        Act "$SvcExe start -config $SvcConfig, then wait 10 s" { $null = Invoke-Native $SvcExe @('start', '-config', $SvcConfig) -Fail; Start-Sleep -Seconds 10 }
    }
    if ($DryRun) { Info '[DRY-RUN] would then: collector status, sc.exe qc, sc.exe qfailure, GET /healthz'; return }

    # checks
    Info ((Invoke-Native $SvcExe @('status', '-config', $SvcConfig)).Out)
    foreach ($sub in @('qc', 'qfailure')) {
        $r = Invoke-Native 'sc.exe' @($sub, $SvcName)
        Info "sc.exe $sub $SvcName"
        foreach ($l in ($r.Out -split "`n")) { if ($l.Trim()) { Info "   $($l.Trim())" } }
    }
    if ((Get-Service $SvcName).Status -ne 'Running') { throw "service $SvcName is not running (see $LogDir\collector.log and the Windows Event Log)" }
    $body = $null
    for ($i = 1; $i -le 15 -and $null -eq $body; $i++) {
        try {
            $hr = Invoke-WebRequest -Uri $HealthUrl -UseBasicParsing -TimeoutSec 5
            $body = "HTTP $([int]$hr.StatusCode) $($hr.Content)"
        } catch {
            $resp = $_.Exception.Response
            if ($resp) { $body = "HTTP $([int]$resp.StatusCode) (database or simulator not ready?)"; Warn "healthz did not answer 200" }
            else { Start-Sleep -Seconds 2 }
        }
    }
    if ($null -eq $body) { throw "$HealthUrl did not answer within 30 s (see $LogDir\collector.log)" }    Info "healthz: $body"
    $sim = Get-NetTCPConnection -LocalPort $SimPort -State Listen -ErrorAction SilentlyContinue
    if (-not $sim) { Warn "nothing is listening on 127.0.0.1:$SimPort; start the $Simulator simulator before the soak (the collector will report comm_fail until then)" }
}

# ---------------------------------------------------------------------- main
$elevated = Test-Elevated
if (-not $DryRun -and -not $elevated) {
    Write-Host 'ERROR: this script must run in an elevated (Administrator) PowerShell. Use -DryRun to preview without elevation.' -ForegroundColor Red
    exit 1
}

# transcript
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$logFile = Join-Path $LogDir "admin-setup-$stamp.log"
try {
    if (-not (Test-Path $LogDir)) { $null = New-Item -ItemType Directory -Force -Path $LogDir }
} catch {
    $LogDir = Join-Path $env:TEMP 'QtecEMS-logs'
    $null = New-Item -ItemType Directory -Force -Path $LogDir
    $logFile = Join-Path $LogDir "admin-setup-$stamp.log"
}
$null = Start-Transcript -Path $logFile -Force

$results = [ordered]@{}
$failed = $false
try {
    Write-Host "Q-Tech EMS dev admin setup  (DryRun=$DryRun, Elevated=$elevated, Simulator=$Simulator)"
    Write-Host "Repo: $RepoRoot   Log: $logFile"
    $run = @($AllSteps | Where-Object { $Steps -contains $_ })
    foreach ($s in $AllSteps) { $results[$s] = if ($run -contains $s) { 'not run' } else { 'not selected' } }

    foreach ($s in $run) {
        $script:Changed = $false
        try {
            & "Step-$s"
            $results[$s] = if ($script:Changed) { if ($DryRun) { 'would change' } else { 'done' } } else { 'skipped (already)' }
        } catch {
            Write-Host "  ERROR in step ${s}: $($_.Exception.Message)" -ForegroundColor Red
            if ($DryRun) {
                $results[$s] = 'dry-run: probe failed (see above)'
            } else {
                $results[$s] = 'FAILED'; $failed = $true; break
            }
        }
    }
} finally {
    Write-Host ''
    Write-Host '=== Summary ===' -ForegroundColor Cyan
    foreach ($k in $results.Keys) { Write-Host ('  {0,-15} {1}' -f $k, $results[$k]) }
    Write-Host "  Log: $logFile"
    if ($DryRun) { Write-Host '  DryRun: nothing was changed.' }
    $null = Stop-Transcript
}
if ($failed) { exit 1 }
exit 0
