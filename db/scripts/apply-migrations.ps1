<#
.SYNOPSIS
  Apply db/migrations up or down with psql.
.EXAMPLE
  .\apply-migrations.ps1 -Dsn postgres://ems@localhost:5432/ems_dev -Direction up
  (password via PGPASSWORD or the DSN; it is masked in log output)
#>
param(
    [Parameter(Mandatory = $true)][string]$Dsn,
    [Parameter(Mandatory = $true)][ValidateSet('up', 'down')][string]$Direction
)
$ErrorActionPreference = 'Stop'

$psql = (Get-Command psql -ErrorAction SilentlyContinue).Source
if (-not $psql) {
    $fallback = 'C:\Program Files\PostgreSQL\17\bin\psql.exe'
    if (Test-Path $fallback) { $psql = $fallback }
    else { throw 'psql not found on PATH or at C:\Program Files\PostgreSQL\17\bin\psql.exe' }
}

$migDir = Join-Path $PSScriptRoot '..\migrations'
$masked = $Dsn -replace '(://[^:/@]*):[^@]*@', '$1:****@'

if ($Direction -eq 'up') {
    $files = Get-ChildItem $migDir -Filter '*.up.sql' | Sort-Object Name
} else {
    $files = Get-ChildItem $migDir -Filter '*.down.sql' | Sort-Object Name -Descending
}
if (-not $files) { throw "no $Direction migrations found in $migDir" }

foreach ($f in $files) {
    Write-Host "[$Direction] $($f.Name) -> $masked"
    & $psql -v ON_ERROR_STOP=1 --single-transaction -d $Dsn -f $f.FullName
    if ($LASTEXITCODE -ne 0) { throw "psql failed ($LASTEXITCODE) on $($f.Name)" }
}
Write-Host "done ($Direction)"
