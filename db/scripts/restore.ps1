<#
.SYNOPSIS
  Restore a backup.ps1/backup.sh dump into a NEW database on the server of -AdminDsn.
.DESCRIPTION
  -AdminDsn is a postgres:// URI to a maintenance DB (e.g. .../postgres) for a PostgreSQL superuser. Steps: verify
  <dump>.sha256 (-SkipChecksum to skip) -> check that every login named in the dump exists -> CREATE DATABASE
  (fails if it exists; -Force drops it first) -> CREATE EXTENSION timescaledb -> timescaledb_pre_restore()
  -> pg_restore -Fc, keeping the owners (no -j: TimescaleDB restores must be single-process)
  -> timescaledb_post_restore() -> the database is given to the owner of schema app -> schema_migrations version must equal the highest db\migrations file (-SkipVersionCheck to skip, e.g.
  when restoring an older backup on purpose) -> check-ownership.sql, ending in "ready to start the services" or
  "do not start the services" (exit code 1). A pg_restore that ends early counts as a failure: the only accepted
  non-zero end is exit code 1 after its closing line "errors ignored on restore".
  The last line names the login the copy is ready for. That login is read from the dump; -AppUser names it yourself,
  which is needed when the services really sign in as the administrator. With -SkipVersionCheck an older backup ends
  with exit code 0 and "do not start the services: run the migrations first".
  -Target: small letters, digits and _, not starting with a digit, 63 characters at most; never postgres or a template.
  -AdminDsn: after the ? only sslmode, sslrootcert, sslcert, sslkey, connect_timeout and application_name may follow.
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
    [Parameter(Mandatory = $true)][string]$Target,
    [switch]$Force,
    [string]$PasswordFile,
    [switch]$SkipVersionCheck,
    [switch]$SkipChecksum,
    [string]$AppUser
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
$masked = $AdminDsn -replace '(://[^:/@]*):[^@]*@', '$1:****@' -replace '([?&]password=)[^&]*', '$1****'

if (-not (Test-Path -LiteralPath $Backup)) { throw "dump not found: $Backup" }
if ($AdminDsn -notmatch '^postgres(ql)?://') { throw 'AdminDsn must be a postgres:// URI' }
if ($AdminDsn -match '^[a-z]+://[^:/?@]*:[^@?]*/[^?]*@') { throw 'the password in AdminDsn holds a /, so the address cannot be read. Use -PasswordFile. Nothing was restored.' }
# something like ?dbname=... (also %-encoded) would restore into another database than -Target
$query = (($AdminDsn -split '\?', 2) + '')[1]
foreach ($kv in @($query -split '&' | Where-Object { $_ })) {
    $key = ($kv -split '=', 2)[0]
    if (@('sslmode', 'sslrootcert', 'sslcert', 'sslkey', 'connect_timeout', 'application_name') -cnotcontains $key) {
        # a password with a ? in it lands here: never repeat what could be part of it
        if ($key -notmatch '^[A-Za-z0-9_%]*$' -or $query.Contains('@')) { throw 'AdminDsn has an unknown setting after the ?. Nothing was restored.' }
        throw "AdminDsn may not carry '$key' after the ?. Nothing was restored."
    }
}
# PostgreSQL cuts a name off at 63 characters and capitals get lost on the way: both would hit another database (-Force drops it)
if ($Target -cnotmatch '^[a-z_][a-z0-9_]{0,62}$' -or @('postgres', 'template0', 'template1') -ccontains $Target) {
    throw "'$Target' may not be the target: small letters, digits and _ only, not starting with a digit, 63 characters at most, and not a system database. Nothing was restored."
}
$tdsn = $AdminDsn -replace '^([a-z]+://[^/]*)/[^?]*', "`$1/$Target"
if ($tdsn -notmatch "/$Target(\?|$)") { throw 'could not build target dsn (AdminDsn needs /dbname)' }

$prevPgPassword = $env:PGPASSWORD   # put back in the finally at the end of the script
$unfinished = $false
# PGHOSTADDR, or PGSERVICE with a hostaddr in its service file, sends psql and pg_restore to that address whatever the DSN says:
# cleared for this script's calls, put back in the finally
$prevHostAddr = $env:PGHOSTADDR; $prevService = $env:PGSERVICE
try {
$env:PGHOSTADDR = $null; $env:PGSERVICE = $null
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
    if ($rc -ne 0) {
        $why = (($all | Where-Object { $_ -is [System.Management.Automation.ErrorRecord] } | ForEach-Object { $_.Exception.Message }) -join ' ').Trim()
        throw "psql failed ($rc): $sql -- $(Hide-Secrets $why $dsn)"
    }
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

# The owners, and the logins that are granted rights, must exist before anything is created: read them from the dump.
function Get-DumpText([string[]]$options) {
    $tmp = [System.IO.Path]::GetTempFileName()
    try {
        $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
        try { $null = & $pgrestore @options -f $tmp $Backup 2>&1; $rc = $LASTEXITCODE } finally { $ErrorActionPreference = $prev }
        if ($rc -ne 0) { throw "cannot read the backup file (pg_restore exit $rc): $Backup. Nothing was restored." }
        Get-Content -LiteralPath $tmp -Encoding UTF8
    } finally { Remove-Item -Force -ErrorAction SilentlyContinue $tmp }
}
$name = '("(?:[^"]|"")+"|[A-Za-z0-9_$]+)'
$needed = @(foreach ($line in (Get-DumpText @('--schema-only'))) {
    if ($line -cmatch "^(?:ALTER .* OWNER TO|GRANT .* TO|REVOKE .* FROM) $name(?: WITH GRANT OPTION)?;\s*$") { $Matches[1] }
    elseif ($line -cmatch "^ALTER DEFAULT PRIVILEGES FOR ROLE $name ") { $Matches[1] }
})
# background jobs carry their owner in the data, not in the schema
$ownerColumn = -1
foreach ($line in (Get-DumpText @('--data-only', '--table=bgw_job'))) {
    if ($line -match '^COPY \S*bgw_job \((.*)\) FROM stdin;') { $ownerColumn = [array]::IndexOf(@($Matches[1] -split ', '), 'owner') }
    elseif ($line -eq '\.') { $ownerColumn = -1 }
    elseif ($ownerColumn -ge 0 -and $line) { $needed += ($line -split "`t")[$ownerColumn] }
}
$needed = @($needed | Where-Object { $_ -cne 'PUBLIC' } |
    ForEach-Object { if ($_.StartsWith('"')) { $_.Trim('"').Replace('""', '"') } else { $_ } } | Sort-Object -Unique)
if ($needed.Count -gt 0) {
    $list = ($needed | ForEach-Object { "('" + $_.Replace("'", "''") + "')" }) -join ','
    $missing = @((Invoke-Psql $AdminDsn "SELECT n FROM (VALUES $list) v(n) WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = n) ORDER BY 1") -split '\r?\n' | Where-Object { $_ })
    if ($missing.Count -gt 0) {
        throw ("these database logins do not exist on this server: $($missing -join ', '). Nothing was restored. " +
            'On a new PC run the installer first (it creates the logins), then run this restore again. See docs\ops\restore-ownership.md.')
    }
}

if (Invoke-Psql $AdminDsn "SELECT 1 FROM pg_database WHERE datname = '$Target'") {
    if (-not $Force) { throw "database $Target already exists (use -Force to drop and recreate)" }
    Write-Host "[restore] dropping existing $Target"
    Invoke-Psql $AdminDsn "DROP DATABASE `"$Target`" WITH (FORCE)" | Out-Null
}
Write-Host "[restore] creating $Target on $masked"
Invoke-Psql $AdminDsn "CREATE DATABASE `"$Target`"" | Out-Null
$unfinished = $true   # until the check at the end has looked at the copy
Invoke-Psql $tdsn 'CREATE EXTENSION IF NOT EXISTS timescaledb' | Out-Null
Invoke-Psql $tdsn 'SELECT timescaledb_pre_restore()' | Out-Null

$errFile = [System.IO.Path]::GetTempFileName()
try {
    # the script reads pg_restore's English text, also on a PC or server set to another language
    $before = @{}; foreach ($v in 'LC_ALL', 'LC_MESSAGES', 'LANGUAGE', 'PGOPTIONS') { $before[$v] = [Environment]::GetEnvironmentVariable($v) }
    try {
        $env:LC_ALL = ''; $env:LC_MESSAGES = 'C'; $env:LANGUAGE = 'C'
        $env:PGOPTIONS = ((@($before['PGOPTIONS'], '-c lc_messages=C') | Where-Object { $_ }) -join ' ')
        $p = Start-Process -FilePath $pgrestore -ArgumentList @('-Fc', '-d', "`"$tdsn`"", "`"$Backup`"") `
            -NoNewWindow -Wait -PassThru -RedirectStandardError $errFile
    } finally { foreach ($v in $before.Keys) { [Environment]::SetEnvironmentVariable($v, $before[$v]) } }
    $rc = $p.ExitCode
    $expected = 'extension "timescaledb" already exists|^Command was: (CREATE EXTENSION|COMMENT ON EXTENSION)|^pg_restore: (warning: errors ignored on restore|while PROCESSING TOC|from TOC entry .*(EXTENSION|COMMENT))|^\s*$'
    $bad = @(Get-Content -LiteralPath $errFile | Where-Object { $_ -notmatch $expected })
    if ($bad.Count -gt 0) {
        $bad | ForEach-Object { Write-Host $_ }
        throw "pg_restore reported unexpected errors (exit $rc)"
    }
    # killed or crashed, pg_restore writes nothing: only its own closing line says it got to the end
    if ($rc -ne 0 -and -not ($rc -eq 1 -and (Select-String -LiteralPath $errFile -Pattern 'errors ignored on restore' -Quiet))) {
        throw "pg_restore ended early (exit $rc): the database is only half restored"
    }
    if ($rc -ne 0) { Write-Host "[restore] pg_restore exit $rc, only expected extension errors seen" }
}
finally { Remove-Item -Force -ErrorAction SilentlyContinue $errFile }

Invoke-Psql $tdsn 'SELECT timescaledb_post_restore()' | Out-Null
Write-Host "[restore] data restored into $Target"

# The database itself is not part of the dump: give it to the owner of schema app (the application login).
# No double quotes in the SQL: Windows PowerShell 5.1 drops them from a -c argument.
Invoke-Psql $tdsn @'
DO $$ DECLARE q text; BEGIN SELECT format('ALTER DATABASE %I OWNER TO %I', current_database(), pg_get_userbyid(nspowner)) INTO q FROM pg_namespace WHERE nspname = 'app'; IF q IS NOT NULL THEN EXECUTE q; END IF; END $$
'@ | Out-Null

$want = (Get-ChildItem (Join-Path $PSScriptRoot '..\migrations') -Filter '*.up.sql' |
    ForEach-Object { [int64]($_.Name -replace '_.*$', '') } | Measure-Object -Maximum).Maximum
$got = Invoke-Psql $tdsn "SELECT version::text || '/' || dirty::text FROM schema_migrations"
$version = [int64]($got -replace '/.*$', '')
$half = "a database update (migration) stopped half way at version $version, call the developer"
$misfit = ''
if ($got -eq "$want/false") { Write-Host "[restore] schema_migrations version $want ok" }
elseif (-not $SkipVersionCheck) {
    if ($got -like '*/true') { throw $half }
    throw "schema_migrations: the database is at version $version, the software needs version $want"
}
elseif ($got -like '*/true') { $misfit = $half }
elseif ($version -gt $want) { $misfit = "this database is newer than the software (version $version, software $want)" }
else { $misfit = "run the migrations first (version $version, software $want)" }
Write-Host ('done in {0:N0} s (restore time, for the RTO figure in docs/backup-restore.md)' -f $sw.Elapsed.TotalSeconds)

$named = @()
if ($AppUser) { $named += '-v', "app=$AppUser" }
if ($env:EMS_TEST_ALLOW_NOLOGIN -eq '1') { $named += '-v', 'allow_nologin=1' }   # the test of this script only
$report = @(& $psql -X -q -At -v ON_ERROR_STOP=1 @named -d $tdsn -f (Join-Path $PSScriptRoot 'check-ownership.sql'))
$checkRc = $LASTEXITCODE
$report | ForEach-Object { Write-Host "[restore] $_" }
if ($checkRc -eq 0 -and $report.Count -gt 0) { $unfinished = $false }
if ($checkRc -ne 0 -or $report.Count -eq 0 -or $report[0] -notlike 'OK:*') {
    Write-Host "[restore] RESULT: do not start the services on $Target. See docs\ops\restore-ownership.md." -ForegroundColor Red
    $why = if ($checkRc -ne 0 -or $report.Count -eq 0) { 'the ownership check could not run' } else { ($report | Select-Object -Skip 1 | ForEach-Object { $_.Trim(' -') }) -join '; ' }
    throw "do not start the services on ${Target}: $why"
}
if ($misfit) {
    Write-Host "[restore] RESULT: do not start the services on ${Target}: $misfit." -ForegroundColor Red
    # an older backup was asked for on purpose (-SkipVersionCheck): the restore itself succeeded
    if ($version -gt $want -or $got -like '*/true') { throw "do not start the services on ${Target}: $misfit" }
} else {
    $login = if ($report[0] -match 'application login (.+)$') { $Matches[1] } else { '?' }
    Write-Host "[restore] RESULT: ready to start the services that sign in as $login (database $Target)." -ForegroundColor Green
}
} finally {
    if ($unfinished) {
        Write-Host "[restore] The unfinished copy $Target is still on the server. Do not use it. Delete it before you try again, in psql as the administrator: DROP DATABASE $Target;" -ForegroundColor Yellow
    }
    if ($null -eq $prevPgPassword) { Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue } else { $env:PGPASSWORD = $prevPgPassword }
    $env:PGHOSTADDR = $prevHostAddr; $env:PGSERVICE = $prevService
}
