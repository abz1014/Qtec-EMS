<#
.SYNOPSIS
  CI check (no Pester): apply-migrations.ps1 must survive psql NOTICE output on Windows PowerShell 5.1 and pwsh 7.
.DESCRIPTION
  Copies db/scripts next to a throwaway migrations dir whose files emit NOTICEs ("already exists, skipping"),
  runs up, resets schema_migrations and runs up again (second run hits the NOTICEs), then down, and finally
  checks that a genuinely failing migration still fails the script (exit code decides, not stderr).
  Needs psql on PATH and a scratch database reachable via -Dsn (PGPASSWORD from the environment if required).
#>
param([Parameter(Mandatory = $true)][string]$Dsn)
$ErrorActionPreference = 'Stop'
$psql = (Get-Command psql).Source
$root = Join-Path ([IO.Path]::GetTempPath()) ("ems-mig-" + [guid]::NewGuid().ToString('N'))
$scripts = Join-Path $root 'scripts'; $mig = Join-Path $root 'migrations'
New-Item -ItemType Directory -Force -Path $scripts, $mig | Out-Null
Copy-Item (Join-Path $PSScriptRoot '..\scripts\apply-migrations.ps1') $scripts
$apply = Join-Path $scripts 'apply-migrations.ps1'

function Put([string]$name, [string[]]$lines) { Set-Content -LiteralPath (Join-Path $mig $name) -Value $lines -Encoding ascii }
Put '0001_base.up.sql' @('CREATE EXTENSION IF NOT EXISTS plpgsql;', 'CREATE TABLE IF NOT EXISTS ems_notice_t1 (id int);', 'CREATE TABLE IF NOT EXISTS ems_notice_t1 (id int);')
Put '0001_base.down.sql' @('DROP TABLE IF EXISTS ems_notice_t1;', 'DROP TABLE IF EXISTS ems_notice_t1;')
Put '0002_nt.up.sql' @('-- ems:no-transaction', 'CREATE EXTENSION IF NOT EXISTS plpgsql;', 'CREATE TABLE IF NOT EXISTS ems_notice_t2 (id int);')
Put '0002_nt.down.sql' @('-- ems:no-transaction', 'DROP TABLE IF EXISTS ems_notice_t2;')

function Psql-Out([string]$sql) {
    $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    try { $o = & $psql -X -q -At -v ON_ERROR_STOP=1 -d $Dsn -c $sql 2>&1 | ForEach-Object { "$_" }; $rc = $LASTEXITCODE } finally { $ErrorActionPreference = $prev }
    if ($rc -ne 0) { throw "psql failed: $o" }
    (@($o) -join "`n").Trim()
}
function Check([bool]$ok, [string]$what) { if (-not $ok) { throw "FAILED: $what" }; Write-Host "ok: $what" }

Write-Host "PowerShell $($PSVersionTable.PSVersion)"
try {
    & $apply -Dsn $Dsn -Direction up
    Check ((Psql-Out 'SELECT version FROM schema_migrations') -eq '2') 'first up reaches version 2'

    # second run: reset the tracking row so every file re-runs against existing objects -> "already exists, skipping" NOTICEs
    Psql-Out 'DELETE FROM schema_migrations' | Out-Null
    & $apply -Dsn $Dsn -Direction up
    Check ((Psql-Out 'SELECT version::text || chr(32) || CASE WHEN dirty THEN ''dirty'' ELSE ''clean'' END FROM schema_migrations') -eq '2 clean') 'second up (with NOTICEs) reaches version 2, clean'

    & $apply -Dsn $Dsn -Direction up   # nothing pending
    & $apply -Dsn $Dsn -Direction down
    Check ((Psql-Out 'SELECT count(*) FROM schema_migrations') -eq '0') 'down returns to version 0'

    # an existing PGOPTIONS must be preserved for the caller
    $env:PGOPTIONS = '-c application_name=keepme'
    & $apply -Dsn $Dsn -Direction up -Steps 1
    Check ($env:PGOPTIONS -eq '-c application_name=keepme') 'PGOPTIONS restored after run'
    Remove-Item Env:\PGOPTIONS -ErrorAction SilentlyContinue
    & $apply -Dsn $Dsn -Direction down

    # a real SQL error must still fail the script
    Put '0003_bad.up.sql' @('SELECT * FROM ems_table_that_does_not_exist;')
    Put '0003_bad.down.sql' @('SELECT 1;')
    $failed = $false
    try { & $apply -Dsn $Dsn -Direction up } catch { $failed = $true }
    Check $failed 'failing migration is reported as a failure'
    Psql-Out 'DROP TABLE IF EXISTS schema_migrations' | Out-Null
} finally {
    Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $root
}
Write-Host 'all checks passed'
