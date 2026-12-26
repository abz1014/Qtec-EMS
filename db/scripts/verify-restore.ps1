<#
.SYNOPSIS
  Compare a restored database with its source (or with the live database) using db\scripts\restore-facts.sql.
.DESCRIPTION
  Runs the same read-only SQL on both databases and compares the output line by line. Each line is a row count and
  an md5 of the rows (never the row values), so password hashes and report files are never printed.
  -Scope all : public schema (readings, energy, events, jobs, chunks) and app schema (users, hierarchy, tariff and
               other settings, library/report templates, report runs, alarms, audit). Use it when the source did
               not change since the backup (a test source, or a live database with the collector stopped).
  -Scope app : app schema only, without the volatile tables (alarm, alarm_transition, incident, user_session,
               login_attempt) and columns (app_user.failed_count, locked_until). Use it to compare a restored
               backup with a LIVE database that has moved on; audit_event and report_run grow and are trimmed by retention, so they may differ live.
  Exit code 0 = identical, 1 = a difference or an error. Password: PGPASSWORD, -PasswordFile (first line), or inside the DSN.
.EXAMPLE
  .\verify-restore.ps1 -SourceDsn postgres://postgres@127.0.0.1:5432/ems_dev -RestoredDsn postgres://postgres@127.0.0.1:5432/ems_drill -Scope all -PasswordFile C:\ProgramData\QtecEMS\pgpass.txt
#>
param(
    [Parameter(Mandatory = $true)][string]$SourceDsn,
    [Parameter(Mandatory = $true)][string]$RestoredDsn,
    [ValidateSet('all', 'app')][string]$Scope = 'all',
    [string]$PasswordFile
)
$ErrorActionPreference = 'Stop'
$psql = (Get-Command psql -ErrorAction SilentlyContinue).Source
if (-not $psql) { $psql = 'C:\Program Files\PostgreSQL\17\bin\psql.exe' }
if (-not (Test-Path $psql)) { throw 'psql not found on PATH or in C:\Program Files\PostgreSQL\17\bin' }
$sql = Join-Path $PSScriptRoot 'restore-facts.sql'
if (-not (Test-Path $sql)) { throw "missing $sql" }
$prevPgPassword = $env:PGPASSWORD   # put back in the finally at the end of the script
# PGHOSTADDR, or PGSERVICE with a hostaddr in its service file, sends psql to that address whatever the DSN says:
# cleared for this script's calls, put back in the finally
$prevHostAddr = $env:PGHOSTADDR; $prevService = $env:PGSERVICE
try {
$env:PGHOSTADDR = $null; $env:PGSERVICE = $null
if ($PasswordFile) {
    if (-not (Test-Path $PasswordFile)) { throw "password file not found: $PasswordFile" }
    $env:PGPASSWORD = "$(Get-Content -LiteralPath $PasswordFile -TotalCount 1)".Trim()
    if (-not $env:PGPASSWORD) { throw "password file is empty: $PasswordFile. Put the password of the login on its first line." }
}

# psql's own text can quote a piece of an address: no password may come with it
function Hide-Secrets([string]$text, [string]$dsn) {
    # libpq's own words for an address it cannot read; the letters alone are also in "security" and "during"
    if ($text -match '(?i)\bURI\b|percent-encoded') { return 'the database address could not be read (check how it is written)' }
    # an unencoded @ or / in the password: psql then quotes a part of it as a server name or port (it reads # and ? correctly)
    if ($dsn -match '^[a-z]+://[^:/?@]*:(.*)@' -and $Matches[1] -match '[@/]') { return 'the database address could not be read (check how it is written)' }
    $secrets = @($env:PGPASSWORD)
    if ($dsn -match '^[a-z]+://[^:/?@]*:(.*)@') { $secrets += $Matches[1]; $secrets += [uri]::UnescapeDataString($Matches[1]) }
    foreach ($s in $secrets) { if ($s) { $text = $text.Replace($s, '****') } }
    $text -replace '(://[^:/@\s]*):[^@\s]*@', '$1:****@' -replace '(password=)[^&\s]*', '$1****'
}
function Get-Facts([string]$dsn) {
    # psql stderr (NOTICE) must not abort under Windows PowerShell 5.1: judge by exit code only
    $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    try { $all = @(& $psql -w -X -q -At -v ON_ERROR_STOP=1 -v "scope=$Scope" -d $dsn -f $sql 2>&1); $rc = $LASTEXITCODE }
    finally { $ErrorActionPreference = $prev }
    if ($rc -ne 0) {
        $err = ($all | Where-Object { $_ -is [System.Management.Automation.ErrorRecord] } | ForEach-Object { "$_" }) -join ' | '
        throw "psql failed ($rc) while reading the facts: $(Hide-Secrets $err $dsn)"
    }
    @($all | Where-Object { $_ -isnot [System.Management.Automation.ErrorRecord] } | ForEach-Object { "$_" })
}
$a = Get-Facts $SourceDsn
$b = Get-Facts $RestoredDsn
if ($a.Count -lt 5) { throw "only $($a.Count) facts read from the source; wrong database?" }
$diff = @(Compare-Object -ReferenceObject $a -DifferenceObject $b)
Write-Host "[verify] scope=$Scope, $($a.Count) facts compared"
$a | Where-Object { $_ -like '*rows+md5*' } | ForEach-Object { Write-Host ('  ' + ($_ -replace '^(.* = \d+( empty)?).*$', '$1')) }
if ($diff.Count -gt 0) {
    $diff | Select-Object -First 20 | ForEach-Object { $side = if ($_.SideIndicator -eq '<=') { 'source  ' } else { 'restored' }; Write-Host "  DIFF $side $($_.InputObject)" }
    throw "restored database differs from the source ($($diff.Count) differing facts)"
}
Write-Host '[verify] OK: restored database matches the source'
} finally {
    if ($null -eq $prevPgPassword) { Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue } else { $env:PGPASSWORD = $prevPgPassword }
    $env:PGHOSTADDR = $prevHostAddr; $env:PGSERVICE = $prevService
}
