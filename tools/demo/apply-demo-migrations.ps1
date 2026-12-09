<#
.SYNOPSIS
  Owner step for the demo database: backup, migrate up, convert the W5 demand rule, smoke check. Stops at the first error.
.DESCRIPTION
  Wave 4 card D4. Four steps, each printed:
    1. pg_dump backup through db/scripts/backup.ps1 (<db>-<yyyyMMdd-HHmmss>.dump in -BackupDir), dumps older than
       -KeepDays (30) are deleted afterwards;
    2. db/scripts/apply-migrations.ps1 up;
    3. the CLI "alarms retire-w5-demand" (apps/api, built);
    4. the smoke check against the RUNNING API: one login per role, the alarm rule list holds exactly one demand
       rule (the page /setup/alarms reads it), and /health loginLimiter "db" when the running build reports it.

  Before anything is written the person running it must type the database name (or pass -ConfirmDb with the same name,
  which is only meant for automated tests). The name comes from the -Dsn path.

  Secrets never go on a command line and are never printed:
    - the database password: PGPASSWORD in the environment, or -PasswordFile (first line); a DSN that contains a
      password is refused;
    - the role logins of the smoke check: per role (VIEWER, OPERATOR, ENGINEER, ADMIN) the environment variables
      EMS_SMOKE_<ROLE>_USER and EMS_SMOKE_<ROLE>_PASSWORD_FILE (first line of the file) or EMS_SMOKE_<ROLE>_PASSWORD.

  The limiter check is conditional: the build that is running now may not report the "loginLimiter" field of /health
  yet (B4.4 adds it). If the field is absent the check is skipped and the output says so; if it is present it must be
  "db".
.EXAMPLE
  $env:PGPASSWORD = '...'   # or -PasswordFile
  .\apply-demo-migrations.ps1 -Dsn postgres://ems@127.0.0.1:5432/ems_demo -BackupDir D:\Backups\ems -ApiUrl http://127.0.0.1:3118
#>
param(
    [Parameter(Mandatory = $true)][string]$Dsn,
    [Parameter(Mandatory = $true)][string]$BackupDir,
    [Parameter(Mandatory = $true)][string]$ApiUrl,
    [string]$PasswordFile,
    [string]$ConfirmDb,
    [ValidateRange(1, 3650)][int]$KeepDays = 30,
    [string[]]$Roles = @('viewer', 'operator', 'engineer', 'admin')
)
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$apiDir = Join-Path $repo 'apps\api'
$scripts = Join-Path $repo 'db\scripts'
$migDir = Join-Path $repo 'db\migrations'
$psExe = (Get-Command powershell.exe).Source

function Write-Step([string]$Text) { Write-Host ''; Write-Host "[demo-db] $Text" }

# Runs a native command with stderr merged; success is decided by the exit code (Windows PowerShell 5.1 turns native
# stderr into a terminating error otherwise). Returns the output lines.
function Invoke-Native([string]$Exe, [string[]]$ArgList, [string]$Dir) {
    $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    try {
        if ($Dir) { Push-Location $Dir }
        $out = @(& $Exe @ArgList 2>&1)
        $rc = $LASTEXITCODE
    } finally {
        if ($Dir) { Pop-Location }
        $ErrorActionPreference = $prev
    }
    $lines = @($out | ForEach-Object { "$_" })
    foreach ($l in $lines) { Write-Host "    $l" }
    if ($rc -ne 0) { throw "$(Split-Path -Leaf $Exe) failed (exit $rc)" }
    return , $lines
}

function Find-PgTool([string]$name) {
    $c = (Get-Command $name -ErrorAction SilentlyContinue).Source
    if ($c) { return $c }
    $f = "C:\Program Files\PostgreSQL\17\bin\$name.exe"
    if (Test-Path $f) { return $f }
    throw "$name not found on PATH or at $f"
}

function Get-DbScalar([string]$Sql) {
    $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    try {
        $out = @(& $script:psql -X -q -At -v ON_ERROR_STOP=1 -d $Dsn -c $Sql 2>&1)
        $rc = $LASTEXITCODE
    } finally { $ErrorActionPreference = $prev }
    if ($rc -ne 0) { throw "psql failed (exit $rc)" }
    return (($out | Where-Object { $_ -isnot [System.Management.Automation.ErrorRecord] } | Out-String).Trim())
}

$results = New-Object System.Collections.Generic.List[object]
function Add-Check([string]$Name, [bool]$Ok, [string]$Detail) {
    $results.Add([pscustomobject]@{ Name = $Name; Ok = $Ok; Detail = $Detail })
    Write-Host ("    {0,-5} {1,-34} {2}" -f $(if ($Ok) { 'OK' } else { 'FAIL' }), $Name, $Detail)
}

# ---- 0. Guards (nothing is written yet) ----------------------------------------------------------------------------------
if ($Dsn -match '://[^/@]*:[^/@]*@') {
    throw 'the DSN contains a password: remove it and use PGPASSWORD or -PasswordFile (a password never goes on a command line)'
}
if ($Dsn -notmatch '^postgres(ql)?://[^/]+/([^/?#]+)') { throw 'the DSN must look like postgres://user@host:port/dbname' }
$dbName = [Uri]::UnescapeDataString($Matches[2])
$maskedDsn = $Dsn
$psql = Find-PgTool 'psql'
if ($PasswordFile) {
    if (-not (Test-Path -LiteralPath $PasswordFile)) { throw "password file not found: $PasswordFile" }
    $env:PGPASSWORD = ((Get-Content -LiteralPath $PasswordFile -TotalCount 1) -as [string]).Trim()
}
if (-not (Test-Path -LiteralPath (Join-Path $apiDir 'dist\cli.js'))) { throw "the API is not built: run 'pnpm install; pnpm -r build' ($apiDir\dist\cli.js is missing)" }
$want = (Get-ChildItem $migDir -Filter '*.up.sql' | ForEach-Object { [int64]($_.Name -replace '_.*$', '') } | Measure-Object -Maximum).Maximum
$apiBase = $ApiUrl.TrimEnd('/')
foreach ($r in $Roles) {
    $R = $r.ToUpperInvariant()
    $u = [Environment]::GetEnvironmentVariable("EMS_SMOKE_${R}_USER")
    $pf = [Environment]::GetEnvironmentVariable("EMS_SMOKE_${R}_PASSWORD_FILE")
    $pw = [Environment]::GetEnvironmentVariable("EMS_SMOKE_${R}_PASSWORD")
    if (-not $u -or (-not $pf -and -not $pw)) {
        throw "smoke login for role '$r' is not configured: set EMS_SMOKE_${R}_USER and EMS_SMOKE_${R}_PASSWORD_FILE (or EMS_SMOKE_${R}_PASSWORD) before the run"
    }
    if ($pf -and -not (Test-Path -LiteralPath $pf)) { throw "password file for role '$r' not found: $pf" }
}

Write-Host "Database : $dbName ($maskedDsn)"
Write-Host "Backups  : $BackupDir (kept $KeepDays days)"
Write-Host "API      : $apiBase"
Write-Host "Target schema version: $want"
if ($ConfirmDb) {
    if ($ConfirmDb -cne $dbName) { throw "-ConfirmDb '$ConfirmDb' does not match the database '$dbName'" }
    Write-Host '(database name confirmed with -ConfirmDb)'
} else {
    $typed = Read-Host "Type the database name '$dbName' to continue"
    if ($typed -cne $dbName) { throw 'the typed name does not match; nothing was changed' }
}
$cur = Get-DbScalar 'SELECT current_database()'
if ($cur -cne $dbName) { throw "connected to '$cur', expected '$dbName'; nothing was changed" }

$ok = $false
try {
    # ---- 1. Backup ---------------------------------------------------------------------------------------------------------
    Write-Step '1/4 backup (pg_dump)'
    $before = @(Get-ChildItem -LiteralPath $BackupDir -Filter "$dbName-*.dump" -ErrorAction SilentlyContinue | ForEach-Object { $_.Name })
    # -Keep is the largest the script accepts: the 30 days retention below is by age, not by count.
    $null = Invoke-Native $psExe @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $scripts 'backup.ps1'), '-Dsn', $Dsn, '-Dir', $BackupDir, '-Keep', '100000')
    $dump = Get-ChildItem -LiteralPath $BackupDir -Filter "$dbName-*.dump" | Where-Object { $before -notcontains $_.Name } | Sort-Object Name -Descending | Select-Object -First 1
    if (-not $dump -or $dump.Length -eq 0) { throw 'the backup produced no new dump file' }
    Write-Host "    backup file: $($dump.FullName) ($($dump.Length) bytes)"
    $limit = (Get-Date).AddDays(-$KeepDays)
    foreach ($f in @(Get-ChildItem -LiteralPath $BackupDir -File | Where-Object { $_.Name -match ('^' + [regex]::Escape($dbName) + '-(\d{8})-\d{6}\.dump$') })) {
        $d = [datetime]::ParseExact($f.Name.Substring($dbName.Length + 1, 8), 'yyyyMMdd', $null)
        if ($d -lt $limit) {
            Write-Host "    prune $($f.Name) (older than $KeepDays days)"
            Remove-Item -Force -LiteralPath $f.FullName, "$($f.FullName).sha256" -ErrorAction SilentlyContinue
        }
    }

    # ---- 2. Migrate --------------------------------------------------------------------------------------------------------
    Write-Step '2/4 apply-migrations up'
    $from = Get-DbScalar 'SELECT coalesce((SELECT version::text FROM schema_migrations LIMIT 1), ''none'')'
    Write-Host "    schema version before: $from"
    $null = Invoke-Native $psExe @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $scripts 'apply-migrations.ps1'), '-Dsn', $Dsn, '-Direction', 'up')
    $ver = Get-DbScalar 'SELECT version::text || ''/'' || dirty::text FROM schema_migrations'
    if ($ver -ne "$want/false") { throw "schema_migrations is '$ver', expected '$want/false'" }
    Write-Host "    schema version now: $ver"

    # ---- 3. Convert the W5 demand rule -----------------------------------------------------------------------------------------
    Write-Step '3/4 alarms retire-w5-demand'
    $savedUrl = $env:DATABASE_URL
    $env:DATABASE_URL = $Dsn   # no password inside: the driver reads PGPASSWORD
    try {
        $null = Invoke-Native 'node' @('dist/cli.js', 'alarms', 'retire-w5-demand') $apiDir
    } finally {
        if ($null -eq $savedUrl) { Remove-Item Env:\DATABASE_URL -ErrorAction SilentlyContinue } else { $env:DATABASE_URL = $savedUrl }
    }

    # ---- 4. Smoke check ----------------------------------------------------------------------------------------------------------
    Write-Step '4/4 smoke check'
    Add-Check 'schema version' ($ver -eq "$want/false") $ver
    $left = Get-DbScalar "SELECT count(*) FROM app.alarm_rule WHERE kind = 'demand_mdi' AND doc IS NULL AND deleted_at IS NULL AND NOT is_system_override"
    Add-Check 'no unconverted W5 demand row' ($left -eq '0') "$left left"

    $viewerSession = $null
    foreach ($r in $Roles) {
        $R = $r.ToUpperInvariant()
        $u = [Environment]::GetEnvironmentVariable("EMS_SMOKE_${R}_USER")
        $pf = [Environment]::GetEnvironmentVariable("EMS_SMOKE_${R}_PASSWORD_FILE")
        $pw = if ($pf) { ((Get-Content -LiteralPath $pf -TotalCount 1) -as [string]).Trim() } else { [Environment]::GetEnvironmentVariable("EMS_SMOKE_${R}_PASSWORD") }
        try {
            $body = @{ username = $u; password = $pw } | ConvertTo-Json -Compress
            $me = Invoke-RestMethod -Uri "$apiBase/api/v1/auth/login" -Method Post -ContentType 'application/json' -Headers @{ 'X-EMS-CSRF' = '1' } -Body $body -SessionVariable sess -UseBasicParsing
            $got = "$($me.user.role)"
            Add-Check "login $r" $true "signed in as role '$got'"
            if (-not $viewerSession) { $viewerSession = $sess }
        } catch {
            $code = ''
            try { $code = [int]$_.Exception.Response.StatusCode } catch { $code = '' }
            Add-Check "login $r" $false "failed ($code)"
        } finally { $pw = $null; $body = $null }
    }

    if ($viewerSession) {
        try {
            $list = Invoke-RestMethod -Uri "$apiBase/api/v1/alarms/rules?include=all" -Method Get -WebSession $viewerSession -UseBasicParsing
            $demand = @($list.rules | Where-Object { -not $_.isSystemOverride -and (($_.type -eq 'demand_mdi') -or ($_.kind -eq 'demand_mdi')) })
            Add-Check 'one demand rule in /setup/alarms' ($demand.Count -eq 1) "$($demand.Count) demand rule(s) listed"
        } catch {
            Add-Check 'one demand rule in /setup/alarms' $false "request failed: $($_.Exception.Message)"
        }
    } else {
        Add-Check 'one demand rule in /setup/alarms' $false 'no session (every login failed)'
    }

    try {
        $h = Invoke-RestMethod -Uri "$apiBase/api/v1/health" -Method Get -UseBasicParsing
        if ($h.PSObject.Properties.Name -contains 'loginLimiter') {
            Add-Check '/health loginLimiter' ("$($h.loginLimiter)" -eq 'db') "loginLimiter = $($h.loginLimiter) (expected db)"
        } else {
            Add-Check '/health loginLimiter' $true 'SKIPPED: the running API build has no loginLimiter field yet (B4.4 adds it)'
        }
    } catch {
        Add-Check '/health loginLimiter' $false "request failed: $($_.Exception.Message)"
    }

    $bad = @($results | Where-Object { -not $_.Ok })
    if ($bad.Count -gt 0) { throw "smoke check failed: $(($bad | ForEach-Object { $_.Name }) -join ', ')" }
    $ok = $true
    Write-Step "done. $dbName is at schema version $want, backup $($dump.FullName)"
} catch {
    Write-Host ''
    Write-Host "[demo-db] STOPPED: $($_.Exception.Message)"
    Write-Host '[demo-db] The remaining steps were not run. See tools/demo/README.md for the revert steps.'
    throw
}
