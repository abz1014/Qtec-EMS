<#
.SYNOPSIS
  Restore a backup.ps1/backup.sh dump into a NEW database on the server of -AdminDsn.
.DESCRIPTION
  -AdminDsn is a postgres:// URI to a maintenance DB (e.g. .../postgres) for a role that may CREATE DATABASE
  and CREATE EXTENSION timescaledb. Steps: verify <dump>.sha256 (-SkipChecksum to skip) -> CREATE DATABASE
  (fails if it exists; -Force drops it first) -> CREATE EXTENSION timescaledb -> timescaledb_pre_restore()
  -> pg_restore -Fc --no-owner (no -j: TimescaleDB restores must be single-process) -> timescaledb_post_restore()
  -> schema_migrations version must equal the highest db\migrations file (-SkipVersionCheck to skip, e.g.
  when restoring an older backup on purpose).
  Expected, filtered pg_restore errors: 'extension "timescaledb" already exists' (step 3 created it) and its
  COMMENT ON EXTENSION. Anything else fails the restore.
  Password: PGPASSWORD, or -PasswordFile (first line), or inside the DSN.
.EXAMPLE
  .\restore.ps1 -Backup D:\Backups\ems\ems_dev-20261201-020000.dump `
      -AdminDsn postgres://postgres@127.0.0.1:5432/postgres -Target ems_restored
#>
param(
    [Parameter(Mandatory = $true)][string]$Backup,
    [Parameter(Mandatory = $true)][string]$AdminDsn,
    [Parameter(Mandatory = $true)][ValidatePattern('^[A-Za-z0-9_]+$')][string]$Target,
    [switch]$Force,
    [string]$PasswordFile,
    [switch]$SkipVersionCheck,
    [switch]$SkipChecksum
)
$ErrorActionPreference = 'Stop'
$sw = [System.Diagnostics.Stopwatch]::StartNew()

function Find-PgTool([string]$name) {
    $c = (Get-Command $name -ErrorAction SilentlyContinue).Source
    if ($c) { return $c }
    $f = "C:\Program Files\PostgreSQL\17\bin\$name.exe"
    if (Test-Path $f) { return $f }
    throw "$name not found on PATH or at $f"
}
$psql = Find-PgTool 'psql'
$pgrestore = Find-PgTool 'pg_restore'
$masked = $AdminDsn -replace '(://[^:/@]*):[^@]*@', '$1:****@' -replace '([?&]password=)[^&]*', '$1****'

if (-not (Test-Path -LiteralPath $Backup)) { throw "dump not found: $Backup" }
if ($AdminDsn -notmatch '^postgres(ql)?://') { throw 'AdminDsn must be a postgres:// URI' }
$tdsn = $AdminDsn -replace '^([a-z]+://[^/]*)/[^?]*', "`$1/$Target"
if ($tdsn -notmatch "/$Target(\?|$)") { throw 'could not build target dsn (AdminDsn needs /dbname)' }

$prevPgPassword = $env:PGPASSWORD   # put back in the finally at the end of the script
try {
if ($PasswordFile) {
    if (-not (Test-Path $PasswordFile)) { throw "password file not found: $PasswordFile" }
    $env:PGPASSWORD = "$(Get-Content -LiteralPath $PasswordFile -TotalCount 1)".Trim()
    if (-not $env:PGPASSWORD) { throw "password file is empty: $PasswordFile. Put the password of the login on its first line." }
}

function Invoke-Psql([string]$dsn, [string]$sql) {
    # stderr NOTICE/WARNING must not abort under Windows PowerShell 5.1: relax EAP, quiet notices, judge by exit code only
    $prevEap = $ErrorActionPreference; $prevOpts = $env:PGOPTIONS
    $ErrorActionPreference = 'Continue'
    $env:PGOPTIONS = ((@($prevOpts, '-c client_min_messages=warning') | Where-Object { $_ }) -join ' ')
    try {
        $all = @(& $psql -w -X -q -At -v ON_ERROR_STOP=1 -d $dsn -c $sql 2>&1)
        $rc = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $prevEap
        if ($null -eq $prevOpts) { Remove-Item Env:\PGOPTIONS -ErrorAction SilentlyContinue } else { $env:PGOPTIONS = $prevOpts }
    }
    if ($rc -ne 0) { throw "psql failed ($rc): $sql" }
    (($all | Where-Object { $_ -isnot [System.Management.Automation.ErrorRecord] }) | Out-String).Trim()
}

if (-not $SkipChecksum) {
    $sumFile = "$Backup.sha256"
    if (-not (Test-Path -LiteralPath $sumFile)) { throw "missing $sumFile (use -SkipChecksum to skip verification)" }
    $want = ((Get-Content -LiteralPath $sumFile -TotalCount 1) -split '\s+')[0].ToLower()
    $got = (Get-FileHash -Algorithm SHA256 -LiteralPath $Backup).Hash.ToLower()
    if ($want -ne $got) { throw "CHECKSUM MISMATCH for $Backup (expected $want, got $got)" }
    Write-Host '[restore] checksum ok'
}

if (Invoke-Psql $AdminDsn "SELECT 1 FROM pg_database WHERE datname = '$Target'") {
    if (-not $Force) { throw "database $Target already exists (use -Force to drop and recreate)" }
    Write-Host "[restore] dropping existing $Target"
    Invoke-Psql $AdminDsn "DROP DATABASE `"$Target`" WITH (FORCE)" | Out-Null
}
Write-Host "[restore] creating $Target on $masked"
Invoke-Psql $AdminDsn "CREATE DATABASE `"$Target`"" | Out-Null
Invoke-Psql $tdsn 'CREATE EXTENSION IF NOT EXISTS timescaledb' | Out-Null
Invoke-Psql $tdsn 'SELECT timescaledb_pre_restore()' | Out-Null

$errFile = [System.IO.Path]::GetTempFileName()
try {
    $p = Start-Process -FilePath $pgrestore -ArgumentList @('-Fc', '--no-owner', '-d', "`"$tdsn`"", "`"$Backup`"") `
        -NoNewWindow -Wait -PassThru -RedirectStandardError $errFile
    $rc = $p.ExitCode
    $expected = 'extension "timescaledb" already exists|^Command was: (CREATE EXTENSION|COMMENT ON EXTENSION)|^pg_restore: (warning: errors ignored on restore|while PROCESSING TOC|from TOC entry .*(EXTENSION|COMMENT))|^\s*$'
    $bad = @(Get-Content -LiteralPath $errFile | Where-Object { $_ -notmatch $expected })
    if ($bad.Count -gt 0) {
        $bad | ForEach-Object { Write-Host $_ }
        throw "pg_restore reported unexpected errors (exit $rc)"
    }
    if ($rc -ne 0) { Write-Host "[restore] pg_restore exit $rc, only expected extension errors seen" }
}
finally { Remove-Item -Force -ErrorAction SilentlyContinue $errFile }

Invoke-Psql $tdsn 'SELECT timescaledb_post_restore()' | Out-Null
Write-Host "[restore] data restored into $Target"

if (-not $SkipVersionCheck) {
    $want = (Get-ChildItem (Join-Path $PSScriptRoot '..\migrations') -Filter '*.up.sql' |
        ForEach-Object { [int64]($_.Name -replace '_.*$', '') } | Measure-Object -Maximum).Maximum
    $got = Invoke-Psql $tdsn "SELECT version::text || '/' || dirty::text FROM schema_migrations"
    if ($got -ne "$want/false") { throw "schema_migrations is '$got', expected '$want/false'" }
    Write-Host "[restore] schema_migrations version $want ok"
}
Write-Host ('done in {0:N0} s (restore time, for the RTO figure in docs/backup-restore.md)' -f $sw.Elapsed.TotalSeconds)
} finally {
    if ($null -eq $prevPgPassword) { Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue } else { $env:PGPASSWORD = $prevPgPassword }
}
