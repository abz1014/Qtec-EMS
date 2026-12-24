<#
.SYNOPSIS
  Custom-format pg_dump of one database into <Dir>\<db>-<yyyyMMdd-HHmmss>.dump (+ .dump.sha256), keep newest N.
.DESCRIPTION
  Password: PGPASSWORD, or -PasswordFile (first line), or inside the DSN. It is never printed or placed on a
  command line by this script; the DSN is masked in output. Exit code is non-zero on any failure and a
  failed dump leaves no partial file behind. The .sha256 file uses "<hash>  <filename>" (sha256sum format).
  -CopyTo <path> (second disk or NAS share) is optional: after the local dump and checksum are written, both files
  are copied there, the copy's SHA-256 is re-computed and must match, and the same -Keep retention is applied
  there. If the copy fails the local backup still stands, an error is printed and the exit code is 3.
  -CopyOnly (with -Database, -Dir and -CopyTo; no database connection, no password) copies the newest complete dump
  already in -Dir. It also exits 3 when that dump is older than 36 hours: the nightly dump has failed.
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
    [ValidatePattern('^([A-Za-z_][A-Za-z0-9_]*)?$')][string]$Database
)
$ErrorActionPreference = 'Stop'

function Find-PgTool([string]$name) {
    $c = (Get-Command $name -ErrorAction SilentlyContinue).Source
    if ($c) { return $c }
    $f = "C:\Program Files\PostgreSQL\17\bin\$name.exe"
    if (Test-Path $f) { return $f }
    throw "$name not found on PATH or at $f"
}
# New-Item fails on a share root such as \\nas\share on Windows PowerShell 5.1 ("path is not of a legal form")
function Confirm-Folder([string]$path) {
    if (-not (Test-Path -LiteralPath $path -PathType Container)) { [void][System.IO.Directory]::CreateDirectory($path) }
}

$prevPgPassword = $env:PGPASSWORD   # put back in the finally below, so an in-process caller keeps its own value
try {
if ($CopyOnly) {
    if (-not $Database -or -not $CopyTo) { throw '-CopyOnly needs -Database and -CopyTo' }
    $db = $Database
    $pattern = '^' + [regex]::Escape($db) + '-\d{8}-\d{6}\.dump$'
    # complete dumps only: the .sha256 is written after the dump has finished
    $last = Get-ChildItem -LiteralPath $Dir -File | Where-Object { $_.Name -match $pattern -and (Test-Path -LiteralPath "$($_.FullName).sha256") } |
        Sort-Object Name -Descending | Select-Object -First 1
    if (-not $last) { [Console]::Error.WriteLine("[backup] ERROR: no complete dump of $db in $Dir"); exit 3 }
    $out = $last.FullName
    $hash = ((Get-Content -LiteralPath "$out.sha256" -TotalCount 1) -split '\s+')[0].ToLower()
    $taken = [datetime]::ParseExact(($last.Name -replace '^.*-(\d{8}-\d{6})\.dump$', '$1'), 'yyyyMMdd-HHmmss', [Globalization.CultureInfo]::InvariantCulture)
    $stale = ((Get-Date) - $taken).TotalHours -gt 36   # owner answers 5 and 188
} else {
    if (-not $Dsn) { throw '-Dsn is required' }
    $psql = Find-PgTool 'psql'
    $pgdump = Find-PgTool 'pg_dump'
    if ($Dsn -notmatch '^postgres(ql)?://') { throw 'Dsn must be a postgres:// URI' }
    $masked = $Dsn -replace '(://[^:/@]*):[^@]*@', '$1:****@' -replace '([?&]password=)[^&]*', '$1****'

    if ($PasswordFile) {
        if (-not (Test-Path $PasswordFile)) { throw "password file not found: $PasswordFile" }
        $env:PGPASSWORD = ((Get-Content -LiteralPath $PasswordFile -TotalCount 1) -as [string]).Trim()
    }

    Confirm-Folder $Dir
    # psql stderr (NOTICE/WARNING) must not abort under Windows PowerShell 5.1: relax EAP, quiet notices, judge by exit code only
    $prev = $ErrorActionPreference; $prevOpts = $env:PGOPTIONS
    $ErrorActionPreference = 'Continue'
    $env:PGOPTIONS = ((@($prevOpts, '-c client_min_messages=warning') | Where-Object { $_ }) -join ' ')
    try {
        $dbOut = @(& $psql -X -q -At -v ON_ERROR_STOP=1 -d $Dsn -c 'SELECT current_database()' 2>&1)
        $dbRc = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $prev
        if ($null -eq $prevOpts) { Remove-Item Env:\PGOPTIONS -ErrorAction SilentlyContinue } else { $env:PGOPTIONS = $prevOpts }
    }
    $db = (($dbOut | Where-Object { $_ -isnot [System.Management.Automation.ErrorRecord] }) | Out-String).Trim()
    if ($dbRc -ne 0 -or -not $db) { throw 'could not determine database name' }

    $out = Join-Path $Dir ("{0}-{1}.dump" -f $db, (Get-Date -Format 'yyyyMMdd-HHmmss'))
    Write-Host "[backup] $masked -> $out"
    $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    & $pgdump -Fc -d $Dsn -f $out
    $rc = $LASTEXITCODE
    $ErrorActionPreference = $prev
    if ($rc -ne 0 -or -not (Test-Path $out) -or (Get-Item $out).Length -eq 0) {
        Remove-Item -Force -ErrorAction SilentlyContinue $out
        throw "pg_dump failed (exit $rc)"
    }
    $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $out).Hash.ToLower()
    # ASCII, LF, no BOM: byte-compatible with sha256sum -c
    [System.IO.File]::WriteAllText("$out.sha256", "$hash  $(Split-Path -Leaf $out)`n", (New-Object System.Text.ASCIIEncoding))
    Write-Host "[backup] $((Get-Item $out).Length) bytes, sha256 $hash"

    # retention: newest $Keep dumps of this database (names sort chronologically)
    $pattern = '^' + [regex]::Escape($db) + '-\d{8}-\d{6}\.dump$'
    $all = Get-ChildItem -LiteralPath $Dir -File | Where-Object { $_.Name -match $pattern } | Sort-Object Name -Descending
    $all | Select-Object -Skip $Keep | ForEach-Object {
        Write-Host "[backup] prune $($_.Name)"
        Remove-Item -Force $_.FullName, "$($_.FullName).sha256" -ErrorAction SilentlyContinue
    }
}

# retention for a folder: newest $Keep dumps of this database (names sort chronologically)
function Remove-OldDumps([string]$folder) {
    Get-ChildItem -LiteralPath $folder -File | Where-Object { $_.Name -match $pattern } | Sort-Object Name -Descending |
        Select-Object -Skip $Keep | ForEach-Object {
            Write-Host "[backup] prune $($_.Name) in $folder"
            Remove-Item -Force $_.FullName, "$($_.FullName).sha256" -ErrorAction SilentlyContinue
        }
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
        Remove-OldDumps $CopyTo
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
}
