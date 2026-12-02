<#
.SYNOPSIS
  Custom-format pg_dump of one database into <Dir>\<db>-<yyyyMMdd-HHmmss>.dump (+ .dump.sha256), keep newest N.
.DESCRIPTION
  Password: PGPASSWORD, or -PasswordFile (first line), or inside the DSN. It is never printed or placed on a
  command line by this script; the DSN is masked in output. Exit code is non-zero on any failure and a
  failed dump leaves no partial file behind. The .sha256 file uses "<hash>  <filename>" (sha256sum format).
.EXAMPLE
  .\backup.ps1 -Dsn postgres://postgres@127.0.0.1:5432/ems_dev -Dir D:\Backups\ems -Keep 14 `
      -PasswordFile $env:USERPROFILE\.qtech-ems\pgpass.txt
#>
param(
    [Parameter(Mandatory = $true)][string]$Dsn,
    [Parameter(Mandatory = $true)][string]$Dir,
    [ValidateRange(1, 100000)][int]$Keep = 14,
    [string]$PasswordFile
)
$ErrorActionPreference = 'Stop'

function Find-PgTool([string]$name) {
    $c = (Get-Command $name -ErrorAction SilentlyContinue).Source
    if ($c) { return $c }
    $f = "C:\Program Files\PostgreSQL\17\bin\$name.exe"
    if (Test-Path $f) { return $f }
    throw "$name not found on PATH or at $f"
}
$psql = Find-PgTool 'psql'
$pgdump = Find-PgTool 'pg_dump'
$masked = $Dsn -replace '(://[^:/@]*):[^@]*@', '$1:****@'

if ($PasswordFile) {
    if (-not (Test-Path $PasswordFile)) { throw "password file not found: $PasswordFile" }
    $env:PGPASSWORD = ((Get-Content -LiteralPath $PasswordFile -TotalCount 1) -as [string]).Trim()
}

New-Item -ItemType Directory -Force -Path $Dir | Out-Null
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
Write-Host 'done'
