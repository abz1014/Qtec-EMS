<#
.SYNOPSIS
  Custom-format pg_dump of one database into <Dir>\<db>-<yyyyMMdd-HHmmss>.dump (+ .dump.sha256), keep newest N.
.DESCRIPTION
  Password: PGPASSWORD, or -PasswordFile (first line), or inside the DSN. It is never printed or placed on a
  command line by this script; the DSN is masked in output. Exit code is non-zero on any failure and a
  failed dump leaves no partial file behind. The dump is written to <name>.dump.part, checked with
  pg_restore --list, and gets its final name only after its checksum is written, so a power cut never leaves a
  half-written dump that looks good. The .sha256 file uses "<hash>  <filename>" (sha256sum format).
  Retention (-Keep) counts only dumps that have their .sha256 and never removes the dump of this run, even when
  the PC clock was set back. -NoPrune removes nothing (used by install.ps1 and upgrade.ps1 before a change).
  -CopyTo <path> (second disk or NAS share) is optional: after the local dump and checksum are written, both files
  are copied there, the copy's SHA-256 is re-computed and must match, and the same -Keep retention is applied
  there. If the copy fails the local backup still stands, an error is printed and the exit code is 3.
  -CopyOnly (with -Database, -Dir and -CopyTo; no database connection, no password) copies the newest complete dump
  already in -Dir. When a dump is still being written, or the newest one is older than 24 hours (the PC was off at
  night), it first waits up to -WaitMinutes (default 60) for the new dump. It also exits 3 when the dump it copies
  is older than 36 hours: the nightly dump has failed.
  A dump dated more than 2 hours ahead of the clock is never taken as the newest, counted by -Keep, or removed.
.EXAMPLE
  .\backup.ps1 -Dsn postgres://postgres@127.0.0.1:5432/ems_dev -Dir D:\Backups\ems -Keep 14 `
      -PasswordFile $env:USERPROFILE\.qtech-ems\pgpass.txt
#>
param(
    [string]$Dsn,
    [Parameter(Mandatory = $true)][string]$Dir,
    [ValidateRange(1, 100000)][int]$Keep = 14,
    [string]$PasswordFile,
    [string]$CopyTo,
    [switch]$CopyOnly,
    [switch]$NoPrune,
    # -CopyOnly: how long to wait for a dump that is running or missing, and how often to look
    [ValidateRange(0, 100)][int]$WaitMinutes = 60,
    [ValidateRange(1, 600)][int]$PollSeconds = 30,
    [ValidatePattern('^([A-Za-z_][A-Za-z0-9_]*)?$')][string]$Database
)
$ErrorActionPreference = 'Stop'

function Find-PgTool([string]$name) {
    $c = (Get-Command $name -ErrorAction SilentlyContinue).Source
    if ($c) { return $c }
    $f = "C:\Program Files\PostgreSQL\17\bin\$name.exe"
    if (Test-Path -LiteralPath $f) { return $f }
    throw "$name not found on PATH or at $f"
}
# New-Item fails on a share root such as \\nas\share on Windows PowerShell 5.1 ("path is not of a legal form")
function Confirm-Folder([string]$path) {
    if (-not (Test-Path -LiteralPath $path -PathType Container)) { [void][System.IO.Directory]::CreateDirectory($path) }
}

# the time in the name of a dump
function Get-DumpTime([string]$name) {
    [datetime]::ParseExact(($name -replace '^.*-(\d{8}-\d{6})\.dump(\.part)?$', '$1'), 'yyyyMMdd-HHmmss', [Globalization.CultureInfo]::InvariantCulture)
}
# complete dumps of this database in a folder: those that have their checksum, newest name first
function Get-CompleteDumps([string]$folder) {
    Get-ChildItem -LiteralPath $folder -File |
        Where-Object { $_.Name -match $pattern -and (Test-Path -LiteralPath "$($_.FullName).sha256") } | Sort-Object Name -Descending
}
# A dump dated ahead of the clock (the clock was wrong once, or has been set back since) is never "the newest": it
# would be copied every night and would hide that the dump task fails. 2 hours cover a daylight-saving change.
function Test-DumpInFuture([string]$name) { ((Get-DumpTime $name) - (Get-Date)).TotalHours -gt 2 }
# Keeps $Keep complete dumps: the one of this run ($current) and the newest others. The one of this run is never
# removed, even when its name sorts as the oldest (PC clock set back). A dump without a checksum, or dated in the
# future, is neither counted nor removed: it must not push a good one out.
function Remove-OldDumps([string]$folder, [string]$current) {
    $ahead = @(Get-CompleteDumps $folder | Where-Object { $_.Name -ne $current -and (Test-DumpInFuture $_.Name) })
    if ($ahead.Count) { Write-Warning "[backup] $($ahead.Count) dump(s) in $folder are dated in the future: not counted and not removed. Check the PC clock, then check or remove them by hand." }
    Get-CompleteDumps $folder | Where-Object { $_.Name -ne $current -and -not (Test-DumpInFuture $_.Name) } | Select-Object -Skip ($Keep - 1) | ForEach-Object {
        Write-Host "[backup] prune $($_.Name) in $folder"
        Remove-Item -Force -ErrorAction SilentlyContinue -LiteralPath $_.FullName, "$($_.FullName).sha256"
    }
}

$prevPgPassword = $env:PGPASSWORD   # put back in the finally below, so an in-process caller keeps its own value
# PGHOSTADDR, or PGSERVICE with a hostaddr in its service file, sends psql and pg_dump to that address whatever the DSN says:
# cleared for this script's calls, put back in the finally
$prevHostAddr = $env:PGHOSTADDR; $prevService = $env:PGSERVICE
try {
$env:PGHOSTADDR = $null; $env:PGSERVICE = $null
if ($CopyOnly) {
    if (-not $Database -or -not $CopyTo) { throw '-CopyOnly needs -Database and -CopyTo' }
    $db = $Database
    $pattern = '^' + [regex]::Escape($db) + '-\d{8}-\d{6}\.dump$'
    # After a night switched off both tasks start together: wait for the dump instead of copying yesterday's.
    $deadline = (Get-Date).AddMinutes($WaitMinutes)
    $said = $false
    while ($true) {
        $last = Get-CompleteDumps $Dir | Where-Object { -not (Test-DumpInFuture $_.Name) } | Select-Object -First 1
        $running = @(Get-ChildItem -LiteralPath $Dir -File | Where-Object {
                $_.Name -match ('^' + [regex]::Escape($db) + '-\d{8}-\d{6}\.dump\.part$') -and -not (Test-DumpInFuture $_.Name) -and ((Get-Date) - (Get-DumpTime $_.Name)).TotalHours -lt 2 }).Count -gt 0
        $old = (-not $last) -or (((Get-Date) - (Get-DumpTime $last.Name)).TotalHours -gt 24)
        if ((-not $running -and -not $old) -or (Get-Date) -ge $deadline) { break }
        if (-not $said) { Write-Host "[backup] waiting up to $WaitMinutes minutes for the new dump"; $said = $true }
        Start-Sleep -Seconds $PollSeconds
    }
    $ahead = @(Get-CompleteDumps $Dir | Where-Object { Test-DumpInFuture $_.Name })
    if ($ahead.Count) { Write-Warning "[backup] $($ahead.Count) dump(s) in $Dir are dated in the future and are not treated as the newest: check the PC clock, then check or remove them." }
    if (-not $last) { [Console]::Error.WriteLine("[backup] ERROR: no complete dump of $db in $Dir"); exit 3 }
    $out = $last.FullName
    $hash = ((Get-Content -LiteralPath "$out.sha256" -TotalCount 1) -split '\s+')[0].ToLower()
    $taken = Get-DumpTime $last.Name
    $stale = ((Get-Date) - $taken).TotalHours -gt 36   # owner answers 5 and 188
} else {
    if (-not $Dsn) { throw '-Dsn is required' }
    $psql = Find-PgTool 'psql'
    $pgdump = Find-PgTool 'pg_dump'
    $pgrestore = Find-PgTool 'pg_restore'
    if ($Dsn -notmatch '^postgres(ql)?://') { throw 'Dsn must be a postgres:// URI' }
    $masked = $Dsn -replace '(://[^:/@]*):[^@]*@', '$1:****@' -replace '([?&]password=)[^&]*', '$1****'

    if ($PasswordFile) {
        if (-not (Test-Path -LiteralPath $PasswordFile)) { throw "password file not found: $PasswordFile" }
        $env:PGPASSWORD = "$(Get-Content -LiteralPath $PasswordFile -TotalCount 1)".Trim()
        if (-not $env:PGPASSWORD) { throw "password file is empty: $PasswordFile. Put the password of the login on its first line." }
    }

    Confirm-Folder $Dir
    # psql stderr (NOTICE/WARNING) must not abort under Windows PowerShell 5.1: relax EAP, quiet notices, judge by exit code only
    $prev = $ErrorActionPreference; $prevOpts = $env:PGOPTIONS
    $ErrorActionPreference = 'Continue'
    $env:PGOPTIONS = ((@($prevOpts, '-c client_min_messages=warning') | Where-Object { $_ }) -join ' ')
    try {
        $dbOut = @(& $psql -w -X -q -At -v ON_ERROR_STOP=1 -d $Dsn -c 'SELECT current_database()' 2>&1)
        $dbRc = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $prev
        if ($null -eq $prevOpts) { Remove-Item Env:\PGOPTIONS -ErrorAction SilentlyContinue } else { $env:PGOPTIONS = $prevOpts }
    }
    $db = (($dbOut | Where-Object { $_ -isnot [System.Management.Automation.ErrorRecord] }) | Out-String).Trim()
    if ($dbRc -ne 0 -or -not $db) { throw 'could not determine database name' }

    $pattern = '^' + [regex]::Escape($db) + '-\d{8}-\d{6}\.dump$'
    # left by a run that was cut off (power cut): never complete. A young one may belong to a run that is still going.
    Get-ChildItem -LiteralPath $Dir -File |
        Where-Object { $_.Name -match ('^' + [regex]::Escape($db) + '-\d{8}-\d{6}\.dump\.part$') -and ((Get-Date) - $_.LastWriteTime).TotalHours -gt 3 } |
        ForEach-Object { Remove-Item -Force -ErrorAction SilentlyContinue -LiteralPath $_.FullName }

    $out = Join-Path $Dir ("{0}-{1}.dump" -f $db, (Get-Date -Format 'yyyyMMdd-HHmmss'))
    $part = "$out.part"
    Write-Host "[backup] $masked -> $out"
    try {
        $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
        & $pgdump -w -Fc -d $Dsn -f $part
        $rc = $LASTEXITCODE
        $ErrorActionPreference = $prev
        if ($rc -ne 0 -or -not (Test-Path -LiteralPath $part) -or (Get-Item -LiteralPath $part).Length -eq 0) { throw "pg_dump failed (exit $rc)" }
        # the archive must be readable before it is called a backup
        $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
        $null = & $pgrestore --list $part 2>&1
        $rc = $LASTEXITCODE
        $ErrorActionPreference = $prev
        if ($rc -ne 0) { throw "the dump cannot be read back (pg_restore --list exit $rc)" }
        $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $part).Hash.ToLower()
        # ASCII, LF, no BOM: byte-compatible with sha256sum -c
        [System.IO.File]::WriteAllText("$out.sha256", "$hash  $(Split-Path -Leaf $out)`n", (New-Object System.Text.ASCIIEncoding))
        Move-Item -LiteralPath $part -Destination $out -Force
    } catch {
        Remove-Item -Force -ErrorAction SilentlyContinue -LiteralPath $part
        if (-not (Test-Path -LiteralPath $out)) { Remove-Item -Force -ErrorAction SilentlyContinue -LiteralPath "$out.sha256" }
        throw
    }
    Write-Host "[backup] $((Get-Item -LiteralPath $out).Length) bytes, sha256 $hash"

    $unchecked = @(Get-ChildItem -LiteralPath $Dir -File | Where-Object { $_.Name -match $pattern -and -not (Test-Path -LiteralPath "$($_.FullName).sha256") })
    if ($unchecked.Count -gt 0) { Write-Warning "[backup] $($unchecked.Count) dump(s) without a .sha256 file in $Dir are not counted and not removed: check them by hand." }
    if (-not $NoPrune) { Remove-OldDumps $Dir (Split-Path -Leaf $out) }
}

# optional second copy: copy dump and checksum to .part names, verify, then rename the checksum first and the dump
# last, so a dump that is visible in the second location always has its checksum next to it
if ($CopyTo) {
    $name = Split-Path -Leaf $out
    $partDump = $null; $partSum = $null
    try {
        # the second location must already exist (never create it: an unmounted NAS would silently fill the local disk)
        if (-not (Test-Path -LiteralPath $CopyTo -PathType Container)) { throw 'second location not found - is the NAS mounted?' }
        $rootDir = [System.IO.Path]::GetPathRoot([System.IO.Path]::GetFullPath($Dir)); $rootCopy = [System.IO.Path]::GetPathRoot([System.IO.Path]::GetFullPath($CopyTo))
        if ($rootDir -ieq $rootCopy) { Write-Warning "[backup] -CopyTo is on the same volume as -Dir ($rootDir): this does not protect against a disk failure." }
        # leftovers of an earlier interrupted copy
        Get-ChildItem -LiteralPath $CopyTo -File | Where-Object { $_.Name -match ('^' + [regex]::Escape($db) + '-\d{8}-\d{6}\.dump(\.sha256)?\.part$') } |
            ForEach-Object { Remove-Item -Force -LiteralPath $_.FullName -ErrorAction SilentlyContinue }
        $dest = Join-Path $CopyTo $name
        $partDump = "$dest.part"; $partSum = "$dest.sha256.part"
        Copy-Item -LiteralPath $out -Destination $partDump -Force
        $copyHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $partDump).Hash.ToLower()
        if ($copyHash -ne $hash) { throw "checksum of the copy does not match (expected $hash, got $copyHash)" }
        Copy-Item -LiteralPath "$out.sha256" -Destination $partSum -Force
        $want = ((Get-Content -LiteralPath $partSum -TotalCount 1) -split '\s+')[0].ToLower()
        if ($want -ne $hash) { throw 'the copied .sha256 file does not match the dump' }
        Move-Item -LiteralPath $partSum -Destination "$dest.sha256" -Force
        $partSum = $null
        Move-Item -LiteralPath $partDump -Destination $dest -Force
        $partDump = $null
        Write-Host "[backup] copied and verified: $dest"
        if (-not $NoPrune) { Remove-OldDumps $CopyTo $name }
    } catch {
        foreach ($p in @($partDump, $partSum)) { if ($p) { Remove-Item -Force -ErrorAction SilentlyContinue $p } }
        $why = $_.Exception.Message.Trim(); if ($why -notmatch '[.?!]$') { $why += '.' }
        [Console]::Error.WriteLine("[backup] ERROR: copy to '$CopyTo' failed: $why The local backup $out is fine; fix the second location and run again.")
        exit 3
    }
}
if ($CopyOnly -and $stale) {
    [Console]::Error.WriteLine("[backup] ERROR: the newest dump ($(Split-Path -Leaf $out)) is older than 36 hours: the nightly dump has failed. Check the dump task.")
    exit 3
}
Write-Host 'done'
} finally {
    if ($null -eq $prevPgPassword) { Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue } else { $env:PGPASSWORD = $prevPgPassword }
    $env:PGHOSTADDR = $prevHostAddr; $env:PGSERVICE = $prevService
}
