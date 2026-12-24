<#
.SYNOPSIS
  Restore drill: restore one backup into a NEW scratch database, compare it with the source, time it, record pass or fail.
.DESCRIPTION
  Plan item E-2. This script does not restore or compare anything itself: it calls db\scripts\restore.ps1 and
  db\scripts\verify-restore.ps1 and records what they report. See docs\ops\restore-drill-record.md.

  It refuses a target that is named ems_demo or that already exists, so it never writes into a database with data.
  It never passes -Force or -SkipChecksum to restore.ps1.

  Result:
    PASS        restore worked, row counts and energy totals match the source, and it was inside the time target.
    FAIL        anything went wrong, the numbers differ, or it took longer than the target.
    INCOMPLETE  everything that was checked passed, but energy totals were not compared (-Scope app).
  Exit code: 0 = PASS, 1 = FAIL or refused, 2 = INCOMPLETE.

  It does NOT check that the application can run on the restored copy.

  Password: -PasswordFile (first line) or PGPASSWORD. A DSN that contains a password is refused.
.PARAMETER Backup
  The .dump file to restore. Its .sha256 file must be next to it. Use a copy from the second location (NAS).
.PARAMETER SourceDsn
  The database the backup was made from. It is only read.
.PARAMETER AdminDsn
  A maintenance database (/postgres) on the server to restore on, for a role that may create databases.
.PARAMETER Scope
  all (default): row counts and energy totals. The source must not have changed since the backup.
  app: settings tables only, for a live source that has moved on. The result can then only be INCOMPLETE.
.PARAMETER RecordFile
  A markdown file to add one table row to.
.PARAMETER ScriptsDir
  Folder with restore.ps1 and verify-restore.ps1. On an installed PC: C:\ProgramData\QtecEMS\db\scripts.
.PARAMETER RemoveDrillDatabase
  Delete the scratch database at the end. Only a database that this run created is deleted.
.EXAMPLE
  .\restore-drill.ps1 -Backup \\nas\share\ems-20261224-020000.dump -SourceDsn postgres://postgres@127.0.0.1:5432/ems `
      -AdminDsn postgres://postgres@127.0.0.1:5432/postgres -PasswordFile C:\secure\pgadmin.txt -RemoveDrillDatabase
#>
param(
    [Parameter(Mandatory = $true)][string]$Backup,
    [Parameter(Mandatory = $true)][string]$SourceDsn,
    [Parameter(Mandatory = $true)][string]$AdminDsn,
    [ValidatePattern('^[A-Za-z0-9_]+$')][string]$Target = 'ems_drill',
    [ValidateSet('all', 'app')][string]$Scope = 'all',
    [string]$PasswordFile,
    [string]$RecordFile,
    [string]$ScriptsDir,
    [ValidateRange(1, 1000000)][int]$TargetSeconds = 14400,   # 4 hours (owner answers 5 and 188)
    [switch]$RemoveDrillDatabase
)
$ErrorActionPreference = 'Stop'

function Stop-Drill([string]$why) { Write-Host "[drill] REFUSED: $why" -ForegroundColor Red; exit 1 }

if ($Target -ieq 'ems_demo') { Stop-Drill 'ems_demo is never a restore target.' }
foreach ($d in @($SourceDsn, $AdminDsn)) {
    if ($d -notmatch '^postgres(ql)?://') { Stop-Drill 'both DSNs must be postgres:// addresses.' }
    if ($d -match '://[^/@]*:[^/@]*@' -or $d -match '[?&]password=') { Stop-Drill 'do not put a password in a DSN. Use -PasswordFile or PGPASSWORD.' }
}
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
try {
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

    # Case-insensitive on purpose: a name that differs only in capitals is too easy to confuse with a real database.
    try { $found = Invoke-DrillPsql $AdminDsn @('-c', "SELECT datname FROM pg_database WHERE lower(datname) = lower('$Target')") }
    catch { Stop-Drill "cannot look at the database server, so nothing was restored. $($_.Exception.Message)" }
    if ($found) { Stop-Drill "database $Target already exists. Choose another -Target; the drill only restores into a new database." }

    Write-Host "[drill] dump   : $($dump.Name) ($($dump.Length) bytes)"
    Write-Host "[drill] copy at: $($dump.DirectoryName)"
    $problem = $null
    $counts = 'not reached'; $energy = 'not reached'; $energyLines = @()
    $restoreSeconds = $null
    $total = [System.Diagnostics.Stopwatch]::StartNew()
    try {
        if ($dump.Length -eq 0) { throw "the backup file is empty (0 bytes): $($dump.FullName)" }
        & $restore -Backup $dump.FullName -AdminDsn $AdminDsn -Target $Target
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
        if ($null -eq $restoreSeconds) { $counts = 'restore failed'; $energy = 'restore failed' }
    }
    $total.Stop()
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
    Write-Host "Energy totals    : $energy"
    $energyLines | ForEach-Object { Write-Host "    $_" }
    if ($problem) { Write-Host "Problem          : $problem" }
    $colour = switch ($result) { 'PASS' { 'Green' } 'FAIL' { 'Red' } default { 'Yellow' } }
    Write-Host "RESULT           : $result" -ForegroundColor $colour
    Write-Host 'Not checked      : whether the application can run on the restored copy.'

    if ($RecordFile) {
        try {
            $note = if ($problem) { ($problem -replace '[\r\n|]+', ' ') } else { '' }
            $row = '| {0} | {1} | {2} | {3} | {4} | {5} | {6} | {7} | {8} | {9} |' -f (Get-Date -Format 'yyyy-MM-dd HH:mm'),
                $dump.Name, $dump.DirectoryName, $dump.Length, $restoreText, $totalSeconds, $counts, $energy, $result, $note
            Add-Content -LiteralPath $RecordFile -Value $row -Encoding UTF8
            Write-Host "[drill] row added to $RecordFile"
        } catch {
            Write-Host "[drill] could not write ${RecordFile}: $($_.Exception.Message). Copy the record above by hand." -ForegroundColor Red
            $code = 1
        }
    }

    # The database did not exist before this run (checked above), so whatever is there now was made by it.
    if (Invoke-DrillPsql $AdminDsn @('-c', "SELECT 1 FROM pg_database WHERE datname = '$Target'")) {
        if ($RemoveDrillDatabase) {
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
}
exit $code
