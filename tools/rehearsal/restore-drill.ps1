<#
.SYNOPSIS
  Restore drill: restore one backup into a NEW scratch database, compare it with the source, time it, record pass or fail.
.DESCRIPTION
  Plan item E-2. This script does not restore or compare anything itself: it calls db\scripts\restore.ps1 and
  db\scripts\verify-restore.ps1 and records what they report. See docs\ops\restore-drill-record.md.

  It refuses a target that is named ems_demo or that already exists, so it never writes into a database with data.
  It never passes -Force or -SkipChecksum to restore.ps1.

  It also compares, by name and definition, the database rules of source and copy: constraints, indexes, triggers,
  functions, number counters (sequences, -Scope all only) and whether each background job is switched on.

  Matching numbers are not enough: it then checks, on the scratch copy, that the EMS could run on it as the application
  login (-AppUser): the login owns the restored objects, the collector and API can write, a schema change (what an
  upgrade does) works, and every background job (energy, compression, retention) runs. The login is taken on with
  SET ROLE, so -AdminDsn must be a superuser and no password for the login is needed.

  Result:
    PASS        restore worked, row counts, energy totals and database rules match the source, the EMS could run on the copy,
                and it was inside the time target.
    FAIL        anything went wrong, the numbers differ, the EMS could not run on the copy, or it took too long.
    INCOMPLETE  everything that was checked passed, but energy totals were not compared (-Scope app).
  Exit code: 0 = PASS, 1 = FAIL or refused, 2 = INCOMPLETE.

  It does not start the API or collector services against the copy; it checks the database rights they need.

  Password: -PasswordFile (first line) or PGPASSWORD. A DSN that contains a password is refused. After the ? of a DSN
  only the connection settings sslmode, sslrootcert, sslcert, sslkey, connect_timeout and application_name may follow.
.PARAMETER Backup
  The .dump file to restore. Its .sha256 file must be next to it. Use a copy from the second location (NAS).
.PARAMETER SourceDsn
  The database the backup was made from. It is only read.
.PARAMETER AdminDsn
  A maintenance database (/postgres) on the server to restore on, for a role that may create databases.
.PARAMETER Scope
  all (default): row counts and energy totals. The source must not have changed since the backup: stop BOTH services
  (collector, then API) before the backup is taken; the API writes to the database by itself.
  app: settings tables only, for a live source that has moved on. The result can then only be INCOMPLETE.
.PARAMETER Target
  Name of the new scratch database (default ems_drill): small letters, digits and _, 63 characters at most.
  It must not be the source database.
.PARAMETER AppUser
  The database login the API and collector use (installer default: ems).
.PARAMETER RecordFile
  A markdown file to add one table row to.
.PARAMETER ScriptsDir
  Folder with restore.ps1 and verify-restore.ps1. On an installed PC: C:\ProgramData\QtecEMS\db\scripts.
.PARAMETER RemoveDrillDatabase
  Delete the scratch database at the end. Only a database that this run's restore made is deleted.
.EXAMPLE
  .\restore-drill.ps1 -Backup \\nas\share\ems-20261224-020000.dump -SourceDsn postgres://postgres@127.0.0.1:5432/ems `
      -AdminDsn postgres://postgres@127.0.0.1:5432/postgres -PasswordFile C:\secure\pgadmin.txt -RemoveDrillDatabase
#>
param(
    [Parameter(Mandatory = $true)][string]$Backup,
    [Parameter(Mandatory = $true)][string]$SourceDsn,
    [Parameter(Mandatory = $true)][string]$AdminDsn,
    [string]$Target = 'ems_drill',
    [ValidateSet('all', 'app')][string]$Scope = 'all',
    [ValidatePattern('^[A-Za-z_][A-Za-z0-9_]*$')][string]$AppUser = 'ems',
    [string]$PasswordFile,
    [string]$RecordFile,
    [string]$ScriptsDir,
    [ValidateRange(1, 1000000)][int]$TargetSeconds = 14400,   # 4 hours (owner answers 5 and 188)
    [switch]$RemoveDrillDatabase
)
$ErrorActionPreference = 'Stop'

function Stop-Drill([string]$why) { Write-Host "[drill] REFUSED: $why" -ForegroundColor Red; exit 1 }

if ($Target -ieq 'ems_demo') { Stop-Drill 'ems_demo is never a restore target.' }
# PostgreSQL cuts a name off at 63 characters, and capitals get lost on the way: both would hit another database.
if ($Target -cnotmatch '^[a-z_][a-z0-9_]{0,62}$') { Stop-Drill '-Target may hold small letters, digits and _ only, not start with a digit, 63 characters at most.' }
foreach ($d in @($SourceDsn, $AdminDsn)) {
    if ($d -notmatch '^postgres(ql)?://') { Stop-Drill 'both DSNs must be postgres:// addresses.' }
    # everything up to the LAST @ is the login: a password may itself hold / or @
    if (($d -match '^[a-z]+://(.*)@' -and $Matches[1] -match ':') -or $d -match '[?&]password=') { Stop-Drill 'do not put a password in a DSN. Use -PasswordFile or PGPASSWORD.' }
    # something like ?dbname=... would silently point the same address at another database
    foreach ($kv in @((($d -split '\?', 2) + '')[1] -split '&' | Where-Object { $_ })) {
        if (@('sslmode', 'sslrootcert', 'sslcert', 'sslkey', 'connect_timeout', 'application_name') -cnotcontains ($kv -split '=', 2)[0]) {
            Stop-Drill "a DSN may not carry '$(($kv -split '=', 2)[0])' after the ?. Put the database name after the /."
        }
    }
}
if ($SourceDsn -notmatch '^postgres(ql)?://[^/?]*/([^/?]+)(\?|$)') { Stop-Drill '-SourceDsn must name the database, for example /ems.' }
if ([uri]::UnescapeDataString($Matches[2]) -ieq $Target) { Stop-Drill '-Target is the source database itself. Choose another name.' }
if (-not $ScriptsDir) { $ScriptsDir = Join-Path $PSScriptRoot '..\..\db\scripts' }
$restore = Join-Path $ScriptsDir 'restore.ps1'
$verify = Join-Path $ScriptsDir 'verify-restore.ps1'
foreach ($f in @($restore, $verify)) { if (-not (Test-Path -LiteralPath $f)) { Stop-Drill "script not found: $f (use -ScriptsDir)." } }
if (-not (Test-Path -LiteralPath $Backup -PathType Leaf)) { Stop-Drill "backup file not found: $Backup" }
$dump = Get-Item -LiteralPath $Backup
$psql = (Get-Command psql -ErrorAction SilentlyContinue).Source
if (-not $psql) { $psql = 'C:\Program Files\PostgreSQL\17\bin\psql.exe' }
if (-not (Test-Path $psql)) { Stop-Drill 'psql not found on PATH or in C:\Program Files\PostgreSQL\17\bin.' }
$restoredDsn = $AdminDsn -replace '^([a-z]+://[^/]*)/[^?]*', "`$1/$Target"
if ($restoredDsn -notmatch "/$Target(\?|$)") { Stop-Drill '-AdminDsn must end in a database name, for example /postgres.' }

$prevPgPassword = $env:PGPASSWORD
$code = 1
# PGHOSTADDR, or PGSERVICE with a hostaddr in its service file, sends psql and the restore scripts (-ScriptsDir may hold older ones) to that address whatever the DSN says:
# cleared for this script's calls, put back in the finally
$prevHostAddr = $env:PGHOSTADDR; $prevService = $env:PGSERVICE
try {
    $env:PGHOSTADDR = $null; $env:PGSERVICE = $null
    if ($PasswordFile) {
        if (-not (Test-Path -LiteralPath $PasswordFile)) { Stop-Drill "password file not found: $PasswordFile" }
        $env:PGPASSWORD = ((Get-Content -LiteralPath $PasswordFile -TotalCount 1) -as [string]).Trim()
    }

    function Invoke-DrillPsql([string]$dsn, [string[]]$rest) {
        $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
        try { $all = @(& $psql -X -w -q -At -v ON_ERROR_STOP=1 -d $dsn @rest 2>&1); $rc = $LASTEXITCODE }
        finally { $ErrorActionPreference = $prev }
        if ($rc -ne 0) { throw "psql failed ($rc): $(($all | ForEach-Object { "$_" }) -join ' ')" }
        @($all | Where-Object { $_ -isnot [System.Management.Automation.ErrorRecord] } | ForEach-Object { "$_" })
    }

    # Returns one plain sentence for each reason the EMS could not run on the restored copy. Changes only the scratch copy.
    function Get-AppProblems([string]$dsn) {
        $mine = "'$AppUser'"
        if (-not (Invoke-DrillPsql $dsn @('-c', "SELECT 1 FROM pg_roles WHERE rolname = $mine"))) { return "the login $AppUser does not exist on this server" }
        $asApp = @('-c', "SET ROLE `"$AppUser`"")

        $foreign = @(Invoke-DrillPsql $dsn @('-c', @"
SELECT count(*) FROM (
  SELECT c.relowner AS o FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname IN ('public', 'app') AND c.relkind IN ('r', 'v', 'm', 'S')
     AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')
  UNION ALL
  SELECT p.proowner FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname IN ('public', 'app')
     AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
) x WHERE pg_get_userbyid(o) <> $mine
"@))[0]
        if ($foreign -ne '0') { "$foreign restored tables, views and functions are not owned by $AppUser" }

        # what the collector (the public ones) and the API (the app ones) write
        $noWrite = @(Invoke-DrillPsql $dsn ($asApp + @('-c', @"
SELECT t FROM unnest(ARRAY['public.site', 'public.device', 'public.tag', 'public.config_revision', 'public.counter_reading',
    'public.sample', 'public.sample_1m', 'public.event', 'public.collector_heartbeat', 'public.device_last_good',
    'app.app_user', 'app.user_session', 'app.audit_event']) t
 WHERE to_regclass(t) IS NULL OR NOT has_table_privilege(current_user, to_regclass(t), 'INSERT')
    OR NOT has_table_privilege(current_user, to_regclass(t), 'UPDATE')
"@)))
        if ($noWrite.Count -gt 0) { "$AppUser cannot write to: $($noWrite -join ', ')" }

        # an upgrade runs its migrations as the application login; try the same kinds of change and undo them
        $probe = 'BEGIN; ALTER TABLE public.device ADD COLUMN e2_drill_probe int; ALTER TABLE app.app_user ADD COLUMN e2_drill_probe int; ' +
            'CREATE TABLE public.e2_drill_probe (x int); CREATE TABLE app.e2_drill_probe (x int); ROLLBACK'
        try { Invoke-DrillPsql $dsn ($asApp + @('-c', $probe)) | Out-Null }
        catch { "$AppUser cannot change the schema, so the next upgrade would fail: $(Get-FirstError $_.Exception.Message)" }

        $jobs = @(Invoke-DrillPsql $dsn @('-c', "SELECT job_id || ' ' || proc_name || ' ' || owner::text FROM timescaledb_information.jobs WHERE job_id >= 1000 ORDER BY job_id"))
        if ($jobs.Count -eq 0) { 'no background jobs were restored' }
        $otherOwner = 0; $failed = @()
        foreach ($j in $jobs) {
            $id, $name, $owner = $j -split ' ', 3
            if ($owner.Trim('"') -cne $AppUser) { $otherOwner++ }
            try { Invoke-DrillPsql $dsn ($asApp + @('-c', "CALL run_job($([int]$id))")) | Out-Null }
            catch { $failed += "$name (job $id)"; Write-Host "[drill] job $id $name failed: $(Get-FirstError $_.Exception.Message)" }
        }
        if ($otherOwner -gt 0) { "$otherOwner background jobs belong to another login than $AppUser" }
        if ($failed.Count -gt 0) { "$($failed.Count) of $($jobs.Count) background jobs fail when run as ${AppUser}: $($failed -join ', ')" }
    }

    # One line for each rule of a database, so that a copy that lost one shows it. Read only.
    function Get-Rules([string]$dsn) {
        $sql = @"
SELECT regexp_replace(line, '\s+', ' ', 'g') FROM (
  SELECT 'constraint ' || n.nspname || '.' || c.relname || ' ' || x.conname || ' ' || pg_get_constraintdef(x.oid, true) AS line
    FROM pg_constraint x JOIN pg_class c ON c.oid = x.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname IN ('public', 'app')
  UNION ALL SELECT 'index ' || schemaname || '.' || indexname || ' ' || indexdef FROM pg_indexes WHERE schemaname IN ('public', 'app')
  UNION ALL SELECT 'trigger ' || n.nspname || '.' || c.relname || ' ' || t.tgname || ' enabled=' || t.tgenabled::text || ' ' || pg_get_triggerdef(t.oid)
    FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE NOT t.tgisinternal AND n.nspname IN ('public', 'app')
  UNION ALL SELECT 'function ' || p.oid::regprocedure::text || ' ' || md5(pg_get_functiondef(p.oid))
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname IN ('public', 'app') AND p.prokind IN ('f', 'p')
     AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
  UNION ALL SELECT 'number counter ' || schemaname || '.' || sequencename || ' at ' || coalesce(last_value::text, 'unused')
    FROM pg_sequences WHERE schemaname IN ('public', 'app') AND '$Scope' = 'all'
  UNION ALL SELECT 'job ' || job_id || ' ' || proc_name || ' ' || coalesce(hypertable_name::text, '') || ' switched ' || CASE WHEN scheduled THEN 'on' ELSE 'off' END
    FROM timescaledb_information.jobs WHERE job_id >= 1000
) r ORDER BY 1
"@
        # an empty search_path makes both databases write every name in full
        Invoke-DrillPsql $dsn @('-c', 'SET search_path = pg_catalog', '-c', $sql)
    }

    function Get-FirstError([string]$text) { if ($text -match 'ERROR:\s+([^\r\n]*?)(\s+(DETAIL|HINT|CONTEXT|LINE \d+):|$)') { $Matches[1] } else { $text } }

    # Case-insensitive on purpose: a name that differs only in capitals is too easy to confuse with a real database.
    try { $found = Invoke-DrillPsql $AdminDsn @('-c', "SELECT datname FROM pg_database WHERE lower(datname) = lower('$Target')") }
    catch { Stop-Drill "cannot look at the database server, so nothing was restored. $($_.Exception.Message)" }
    if ($found) { Stop-Drill "database $Target already exists. Choose another -Target; the drill only restores into a new database. If an earlier drill that was stopped half way left it behind, delete it first: DROP DATABASE $Target;" }

    Write-Host "[drill] dump   : $($dump.Name) ($($dump.Length) bytes)"
    Write-Host "[drill] copy at: $($dump.DirectoryName)"
    $problem = $null
    $counts = 'not reached'; $energy = 'not reached'; $energyLines = @()
    $canRun = 'not checked'; $appProblems = @()
    $restoreSeconds = $null
    # true only when this run's restore made the database: someone else may create one of the same name meanwhile
    $creating = $false; $made = $false
    $total = [System.Diagnostics.Stopwatch]::StartNew()
    try {
        if ($dump.Length -eq 0) { throw "the backup file is empty (0 bytes): $($dump.FullName)" }
        # a login named to the drill is named to restore.ps1 too (older ones have no -AppUser)
        $named = @{}
        if ($PSBoundParameters.ContainsKey('AppUser')) {
            if ((Get-Command $restore).Parameters.ContainsKey('AppUser')) { $named['AppUser'] = $AppUser }
        }
        & $restore -Backup $dump.FullName -AdminDsn $AdminDsn -Target $Target @named 6>&1 | ForEach-Object {
            if ("$_" -like "*creating $Target on *") { $creating = $true }
            Write-Host "$_"
        }
        $made = $true
        $restoreSeconds = [int][math]::Ceiling($total.Elapsed.TotalSeconds)
        try {
            & $verify -SourceDsn $SourceDsn -RestoredDsn $restoredDsn -Scope $Scope
        } catch {
            if ($_.Exception.Message -like '*differs from the source*') {
                $counts = 'DIFFERENT'
                if ($Scope -eq 'all') { $energy = 'see DIFF lines above' }
            }
            throw
        }
        $counts = 'match'
        if ($Scope -eq 'all') {
            $sql = Join-Path $ScriptsDir 'restore-facts.sql'
            $energyLines = @(Invoke-DrillPsql $restoredDsn @('-v', 'scope=all', '-f', $sql) | Where-Object { $_ -like 'sum energy*' })
            $energy = if ($energyLines.Count -gt 0) { 'match' } else { 'NONE FOUND' }
        } else { $counts = 'match (settings tables only)'; $energy = 'not compared' }
    } catch {
        $problem = $_.Exception.Message
        if ($creating -and $problem -notlike '*CREATE DATABASE "*' -and $problem -notlike '*already exists (use -Force*') { $made = $true }
        if ($null -eq $restoreSeconds) { $counts = 'restore failed'; $energy = 'restore failed' }
    }
    $total.Stop()   # the time target covers restore and compare, not the checks below
    $rules = 'not checked'
    if ($null -ne $restoreSeconds) {
        try {
            $delta = @(Compare-Object -CaseSensitive @(Get-Rules $SourceDsn) @(Get-Rules $restoredDsn))
            if ($delta.Count -eq 0) { $rules = 'match' }
            else {
                $rules = 'DIFFERENT'
                $lines = @($delta | ForEach-Object {
                    $where = if ($_.SideIndicator -eq '<=') { 'missing in the copy' } else { 'only in the copy' }
                    $text = [string]$_.InputObject
                    "${where}: $(if ($text.Length -gt 120) { $text.Substring(0, 120) + '...' } else { $text })"
                })
                $lines | ForEach-Object { Write-Host "[drill] $_" }
                $shown = ($lines | Select-Object -First 5) -join ', '
                $problem = (@($problem, "the database rules of the copy differ from the source ($($lines.Count) lines): $shown") | Where-Object { $_ }) -join '; '
            }
        } catch { $problem = (@($problem, "could not compare the database rules: $($_.Exception.Message)") | Where-Object { $_ }) -join '; ' }
        Write-Host "[drill] checking that the EMS could run on the copy, as the login $AppUser"
        try {
            $appProblems = @(Get-AppProblems $restoredDsn)
            $canRun = if ($appProblems.Count -eq 0) { 'yes' } else { 'NO' }
        } catch { $canRun = 'NOT CHECKED'; $appProblems = @("could not check whether the EMS can run: $($_.Exception.Message)") }
        if ($appProblems.Count -gt 0) { $problem = (@($problem) + $appProblems | Where-Object { $_ }) -join '; ' }
    }
    $totalSeconds = [int][math]::Ceiling($total.Elapsed.TotalSeconds)

    if (-not $problem -and $energy -eq 'NONE FOUND') { $problem = 'no energy totals were found to compare' }
    if (-not $problem -and $totalSeconds -gt $TargetSeconds) { $problem = "took $totalSeconds s, longer than the target of $TargetSeconds s" }
    if ($problem) { $result = 'FAIL'; $code = 1 }
    elseif ($Scope -ne 'all') { $result = 'INCOMPLETE'; $code = 2 }
    else { $result = 'PASS'; $code = 0 }

    $restoreText = if ($null -eq $restoreSeconds) { '-' } else { "$restoreSeconds" }
    Write-Host ''
    Write-Host '========== Restore drill record =========='
    Write-Host "Date and time    : $(Get-Date -Format 'yyyy-MM-dd HH:mm')"
    Write-Host "Dump             : $($dump.Name) ($($dump.Length) bytes)"
    Write-Host "Where the copy was: $($dump.DirectoryName)"
    Write-Host "Restored into    : $Target"
    Write-Host "Restore seconds  : $restoreText"
    Write-Host "Total seconds    : $totalSeconds (restore and compare; target $TargetSeconds)"
    Write-Host "Row counts       : $counts"
    Write-Host "Database rules   : $rules"
    Write-Host "Energy totals    : $energy"
    $energyLines | ForEach-Object { Write-Host "    $_" }
    Write-Host "EMS can run on it: $canRun"
    $appProblems | ForEach-Object { Write-Host "    - $_" }
    if ($problem) { Write-Host "Problem          : $problem" }
    $colour = switch ($result) { 'PASS' { 'Green' } 'FAIL' { 'Red' } default { 'Yellow' } }
    Write-Host "RESULT           : $result" -ForegroundColor $colour

    if ($RecordFile) {
        try {
            $note = if ($problem) { ($problem -replace '[\r\n|]+', ' ') } else { '' }
            $row = '| {0} | {1} | {2} | {3} | {4} | {5} | {6} | {11} | {7} | {8} | {9} | {10} |' -f (Get-Date -Format 'yyyy-MM-dd HH:mm'),
                $dump.Name, $dump.DirectoryName, $dump.Length, $restoreText, $totalSeconds, $counts, $energy, $canRun, $result, $note, $rules
            if ((Test-Path -LiteralPath $RecordFile) -and ([IO.File]::ReadAllText((Resolve-Path -LiteralPath $RecordFile).ProviderPath) -match '[^\n]\z')) {
                Add-Content -LiteralPath $RecordFile -Value '' -Encoding UTF8   # else the row is glued to the last line
            }
            Add-Content -LiteralPath $RecordFile -Value $row -Encoding UTF8
            Write-Host "[drill] row added to $RecordFile"
        } catch {
            Write-Host "[drill] could not write ${RecordFile}: $($_.Exception.Message). Copy the row by hand; the result stands." -ForegroundColor Red
            Write-Host $row
        }
    }

    if (Invoke-DrillPsql $AdminDsn @('-c', "SELECT 1 FROM pg_database WHERE datname = '$Target'")) {
        if (-not $made) {
            Write-Host "[drill] a database $Target is on the server, but this run did not make it. It is left as it is." -ForegroundColor Yellow
        } elseif ($RemoveDrillDatabase) {
            try {
                Invoke-DrillPsql $AdminDsn @('-c', "DROP DATABASE `"$Target`"") | Out-Null
                Write-Host "[drill] scratch database $Target deleted"
            } catch { Write-Host "[drill] could not delete $Target; delete it by hand. $($_.Exception.Message)" -ForegroundColor Yellow }
        } else {
            Write-Host "[drill] scratch database $Target is still there. Delete it when you have finished: DROP DATABASE $Target;"
        }
    }
} finally {
    if ($null -eq $prevPgPassword) { Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue } else { $env:PGPASSWORD = $prevPgPassword }
    $env:PGHOSTADDR = $prevHostAddr; $env:PGSERVICE = $prevService
}
exit $code
