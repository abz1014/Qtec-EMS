<#
.SYNOPSIS
  Apply db/migrations up or down with psql, tracking golang-migrate's schema_migrations table.
.DESCRIPTION
  up   [-Steps N]: apply pending NNNN_*.up.sql (version > current), ascending (default all).
  down [-Steps N]: apply NNNN_*.down.sql for versions <= current, descending (default all).
  Each file and its state update run in ONE psql --single-transaction. A file whose first line is
  "-- ems:no-transaction" runs without one (state row dirty=true before, false after).
  A dirty database is refused.
.EXAMPLE
  .\apply-migrations.ps1 -Dsn postgres://ems@localhost:5432/ems_dev -Direction up
  .\apply-migrations.ps1 -Dsn postgres://ems@localhost:5432/ems_dev -Direction down -Steps 1
  (password via PGPASSWORD or the DSN; it is masked in log output)
#>
param(
    [Parameter(Mandatory = $true)][string]$Dsn,
    [Parameter(Mandatory = $true)][ValidateSet('up', 'down')][string]$Direction,
    [ValidateRange(0, 100000)][int]$Steps = 0
)
$ErrorActionPreference = 'Stop'

$psql = (Get-Command psql -ErrorAction SilentlyContinue).Source
if (-not $psql) {
    $fallback = 'C:\Program Files\PostgreSQL\17\bin\psql.exe'
    if (Test-Path $fallback) { $psql = $fallback }
    else { throw 'psql not found on PATH or at C:\Program Files\PostgreSQL\17\bin\psql.exe' }
}

$migDir = Join-Path $PSScriptRoot '..\migrations'
$masked = $Dsn -replace '(://[^:/@]*):[^@]*@', '$1:****@' -replace '([?&]password=)[^&]*', '$1****'

function Get-Ver([string]$name) { [int64]($name -replace '_.*$', '') }

function Set-VerSql([int64]$v, [string]$dirty) {
    if ($v -eq 0) { return 'DELETE FROM schema_migrations;' }
    return "DELETE FROM schema_migrations; INSERT INTO schema_migrations (version, dirty) VALUES ($v, $dirty);"
}

# Runs psql so that stderr (NOTICE/WARNING) cannot abort the script: Windows PowerShell 5.1 turns native
# stderr into a terminating error under $ErrorActionPreference='Stop'. Success is decided ONLY by the exit
# code (psql runs with ON_ERROR_STOP=1). Returns stdout lines; stderr lines are echoed to the host.
function Invoke-PsqlNative([string[]]$PsqlArgs) {
    $prevEap = $ErrorActionPreference; $prevOpts = $env:PGOPTIONS
    $ErrorActionPreference = 'Continue'
    $env:PGOPTIONS = ((@($prevOpts, '-c client_min_messages=warning') | Where-Object { $_ }) -join ' ')
    try {
        $all = @(& $psql @PsqlArgs 2>&1)
        $rc = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $prevEap
        if ($null -eq $prevOpts) { Remove-Item Env:\PGOPTIONS -ErrorAction SilentlyContinue } else { $env:PGOPTIONS = $prevOpts }
    }
    $stdout = @()
    foreach ($o in $all) {
        if ($o -is [System.Management.Automation.ErrorRecord]) { Write-Host "$o" } else { $stdout += $o }
    }
    if ($rc -ne 0) { throw "psql failed ($rc)" }
    return $stdout
}

function Invoke-Psql([string[]]$PsqlArgs) {
    $out = Invoke-PsqlNative (@('-w', '-X', '-q', '-v', 'ON_ERROR_STOP=1') + $PsqlArgs)
    foreach ($l in $out) { Write-Host "$l" }
}

function Get-Scalar([string]$sql) {
    $out = Invoke-PsqlNative @('-w', '-X', '-q', '-At', '-F', ' ', '-v', 'ON_ERROR_STOP=1', '-d', $Dsn, '-c', $sql)
    return ($out | Out-String).Trim()
}

# TimescaleDB job quiescing: a down file marked "-- ems:pause-jobs" drops objects that background jobs
# work on. Dropping them under a running job can deadlock, fail with "tuple concurrently deleted" or crash
# the server (TimescaleDB 2.32.1 refresh-policy worker segfault). Pausing inside the migration transaction
# is invisible to the scheduler, so pause in a committed statement here and wait for running workers.
$script:pausedJobs = ''
function Resume-Jobs {
    if (-not $script:pausedJobs) { return }
    try {
        Invoke-Psql @('-d', $Dsn, '-c', "SELECT alter_job(job_id, scheduled => true) FROM timescaledb_information.jobs WHERE job_id IN ($($script:pausedJobs))") | Out-Null
    } catch { Write-Warning "could not resume TimescaleDB jobs ($($script:pausedJobs)); resume them with alter_job(job_id, scheduled => true)" }
    $script:pausedJobs = ''
}
function Suspend-Jobs {
    if ((Get-Scalar "SELECT to_regclass('timescaledb_information.jobs') IS NOT NULL") -ne 't') { return }
    $ids = Get-Scalar "SELECT coalesce(string_agg(job_id::text, ','), '') FROM (SELECT job_id, alter_job(job_id, scheduled => false) FROM timescaledb_information.jobs WHERE job_id >= 1000 AND scheduled) x"
    if ($ids) { $script:pausedJobs = (@($script:pausedJobs, $ids) | Where-Object { $_ }) -join ',' }
    # A job worker of ours is named after its job with the id in brackets (e.g. "Refresh Continuous Aggregate Policy [1000]"). Only ids >= 1000 count (the jobs paused here); TimescaleDB's own jobs ("Telemetry Reporter [1]") and client sessions are not counted.
    $q = 'SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND backend_type <> ''client backend'' AND (application_name ~ ''\[[1-9][0-9]{3,}\]$'' OR backend_type ~ ''\[[1-9][0-9]{3,}\]$'')'
    $quiet = 0   # several idle checks in a row: the scheduler may still launch a job it read before the pause committed
    for ($i = 0; $i -lt 240; $i++) {
        if ((Get-Scalar $q) -eq '0') { $quiet++; if ($quiet -ge 3) { return } } else { $quiet = 0 }
        Start-Sleep -Milliseconds 500
    }
    throw 'TimescaleDB job workers still running after 120s; refusing to run the down migration'
}

# PGHOSTADDR, or PGSERVICE with a hostaddr in its service file, sends psql to that address whatever the DSN says:
# cleared for this run, put back in the finally
$prevHostAddr = $env:PGHOSTADDR; $prevService = $env:PGSERVICE
try {
$env:PGHOSTADDR = $null; $env:PGSERVICE = $null
Invoke-Psql @('-d', $Dsn, '-c', 'CREATE TABLE IF NOT EXISTS schema_migrations (version bigint NOT NULL PRIMARY KEY, dirty boolean NOT NULL)')
$row = Get-Scalar 'SELECT version, dirty FROM schema_migrations LIMIT 1'
$cur = [int64]0; $dirty = 'f'
if ($row) { $p = $row -split ' '; $cur = [int64]$p[0]; $dirty = $p[1] }
if ($dirty -eq 't') {
    throw "schema_migrations is dirty at version $cur ($masked): a previous migration failed part-way. Repair the schema by hand, then fix the state row."
}

$ups = Get-ChildItem $migDir -Filter '*.up.sql' | Sort-Object Name
if (-not $ups) { throw "no up migrations found in $migDir" }
$versions = @($ups | ForEach-Object { Get-Ver $_.Name })

if ($Direction -eq 'up') {
    $files = $ups
} else {
    $files = Get-ChildItem $migDir -Filter '*.down.sql' | Sort-Object Name -Descending
}

$n = 0
try {
foreach ($f in $files) {
    $v = Get-Ver $f.Name
    if ($Direction -eq 'up') { if ($v -le $cur) { continue } } else { if ($v -gt $cur) { continue } }
    if ($Steps -gt 0 -and $n -ge $Steps) { break }
    if ($Direction -eq 'up') { $after = $v } else {
        $lower = @($versions | Where-Object { $_ -lt $v })
        $after = if ($lower) { ($lower | Measure-Object -Maximum).Maximum } else { 0 }
    }
    Write-Host "[$Direction] $($f.Name) -> $masked"
    if (Select-String -LiteralPath $f.FullName -Pattern '^-- ems:pause-jobs' -Quiet) { Suspend-Jobs }
    $first = (Get-Content -LiteralPath $f.FullName -TotalCount 1)
    if ($first -and $first.TrimEnd("`r") -eq '-- ems:no-transaction') {
        Invoke-Psql @('-d', $Dsn, '-c', (Set-VerSql $v 'true'))
        Invoke-Psql @('-d', $Dsn, '-f', $f.FullName)
        Invoke-Psql @('-d', $Dsn, '-c', (Set-VerSql $after 'false'))
    } else {
        Invoke-Psql @('--single-transaction', '-d', $Dsn, '-f', $f.FullName, '-c', (Set-VerSql $after 'false'))
    }
    $cur = $after; $n++
}
} finally { Resume-Jobs }
Write-Host "done ($Direction, $n applied, version $cur)"
} finally {
    $env:PGHOSTADDR = $prevHostAddr; $env:PGSERVICE = $prevService
}
