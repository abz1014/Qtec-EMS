<#
.SYNOPSIS
  Apply db/mssql/migrations up or down with sqlcmd, tracking golang-migrate's schema_migrations table.
.DESCRIPTION
  up   [-Steps N]: apply pending NNNN_*.up.sql (version > current), ascending (default all).
  down [-Steps N]: apply NNNN_*.down.sql for versions <= current, descending (default all).
  Files are GO-batch scripts. Each file and its state update run in ONE transaction
  (SET XACT_ABORT ON, sqlcmd exits on the first error, so a failure rolls everything back).
  A file whose first line is "-- ems:no-transaction" runs without one (state row dirty=1 before,
  0 after; a failure leaves the database dirty and the next run refuses to continue).
  A dirty database is refused.
  State table: dbo.schema_migrations(version bigint PK, dirty bit), the golang-migrate sqlserver layout.
.PARAMETER Dsn
  sqlserver://user:password@host[:port][/instance]?database=NAME[&TrustServerCertificate=true]
  Without user information, integrated (Windows) authentication is used. The password is passed to
  sqlcmd through SQLCMDPASSWORD (not on the command line) and is masked in output.
.EXAMPLE
  .\apply-migrations.ps1 -Dsn 'sqlserver://ems_admin:secret@localhost:1433?database=ems&TrustServerCertificate=true' -Direction up
  .\apply-migrations.ps1 -Dsn 'sqlserver://localhost/SQLEXPRESS?database=ems' -Direction down -Steps 1
#>
param(
    [Parameter(Mandatory = $true)][string]$Dsn,
    [Parameter(Mandatory = $true)][ValidateSet('up', 'down')][string]$Direction,
    [ValidateRange(0, 100000)][int]$Steps = 0
)
$ErrorActionPreference = 'Stop'

$sqlcmd = (Get-Command sqlcmd -ErrorAction SilentlyContinue).Source
if (-not $sqlcmd) { throw 'sqlcmd not found on PATH (install go-sqlcmd or the SQL Server command line tools)' }

$uri = [System.Uri]$Dsn
if ($uri.Scheme -ne 'sqlserver') { throw "Dsn must start with sqlserver:// (got '$($uri.Scheme)://')" }
$query = @{}
foreach ($pair in $uri.Query.TrimStart('?') -split '&') {
    if (-not $pair) { continue }
    $kv = $pair -split '=', 2
    $query[$kv[0].ToLowerInvariant()] = [System.Uri]::UnescapeDataString($kv[1])
}
$database = $query['database']
if (-not $database) { throw "Dsn needs ?database=NAME" }
$server = $uri.Host
if ($uri.Port -gt 0) { $server = "$server,$($uri.Port)" }
$instance = $uri.AbsolutePath.Trim('/')
if ($instance -and $uri.Port -le 0) { $server = "$($uri.Host)\$instance" }

$baseArgs = @('-S', $server, '-d', $database, '-b', '-I')
if ($uri.UserInfo) {
    $parts = $uri.UserInfo -split ':', 2
    $user = [System.Uri]::UnescapeDataString($parts[0])
    $baseArgs += @('-U', $user)
    if ($parts.Count -gt 1) { $env:SQLCMDPASSWORD = [System.Uri]::UnescapeDataString($parts[1]) }
} else {
    $baseArgs += '-E'
}
if ($query['trustservercertificate'] -eq 'true') { $baseArgs += '-C' }
$maskedUser = ''
if ($uri.UserInfo) { $maskedUser = ($uri.UserInfo -split ':')[0] + ':****@' }
$masked = 'sqlserver://{0}{1}?database={2}' -f $maskedUser, $server, $database

$migDir = Join-Path $PSScriptRoot '..\migrations'

function Get-Ver([string]$name) { [int64]($name -replace '_.*$', '') }

function Invoke-SqlcmdExe([string[]]$ExtraArgs) {
    & $sqlcmd @baseArgs @ExtraArgs
    if ($LASTEXITCODE -ne 0) { throw "sqlcmd failed ($LASTEXITCODE)" }
}

function Get-Scalar([string]$sql) {
    $out = & $sqlcmd @baseArgs -h -1 -W -Q "SET NOCOUNT ON; $sql"
    if ($LASTEXITCODE -ne 0) { throw "sqlcmd failed ($LASTEXITCODE)" }
    return ($out | Out-String).Trim()
}

function Set-VerSql([int64]$v, [int]$dirty) {
    if ($v -eq 0) { return 'DELETE FROM dbo.schema_migrations;' }
    return "DELETE FROM dbo.schema_migrations; INSERT INTO dbo.schema_migrations (version, dirty) VALUES ($v, $dirty);"
}

function New-TempScript([string]$content) {
    $p = [System.IO.Path]::GetTempFileName()
    [System.IO.File]::WriteAllText($p, $content, (New-Object System.Text.UTF8Encoding($false)))
    return $p
}

try {
    Invoke-SqlcmdExe @('-Q', "IF OBJECT_ID(N'dbo.schema_migrations', N'U') IS NULL CREATE TABLE dbo.schema_migrations (version bigint NOT NULL PRIMARY KEY, dirty bit NOT NULL)")
    $row = Get-Scalar 'SELECT TOP 1 CAST(version AS varchar(20)) + '' '' + CAST(dirty AS varchar(1)) FROM dbo.schema_migrations'
    $cur = [int64]0; $dirty = '0'
    if ($row) { $p = $row -split ' '; $cur = [int64]$p[0]; $dirty = $p[1] }
    if ($dirty -eq '1') {
        throw "schema_migrations is dirty at version $cur ($masked): a previous migration failed part-way. Repair the schema by hand, then fix the state row."
    }

    $ups = Get-ChildItem $migDir -Filter '*.up.sql' | Sort-Object Name
    if (-not $ups) { throw "no up migrations found in $migDir" }
    $versions = @($ups | ForEach-Object { Get-Ver $_.Name })

    if ($Direction -eq 'up') {
        $files = $ups
    } else {
        $files = Get-ChildItem $migDir -Filter '*.down.sql' | Sort-Object Name -Descending
    }

    $n = 0
    foreach ($f in $files) {
        $v = Get-Ver $f.Name
        if ($Direction -eq 'up') { if ($v -le $cur) { continue } } else { if ($v -gt $cur) { continue } }
        if ($Steps -gt 0 -and $n -ge $Steps) { break }
        if ($Direction -eq 'up') { $after = $v } else {
            $lower = @($versions | Where-Object { $_ -lt $v })
            $after = if ($lower) { ($lower | Measure-Object -Maximum).Maximum } else { 0 }
        }
        Write-Host "[$Direction] $($f.Name) -> $masked"
        $body = [System.IO.File]::ReadAllText($f.FullName)
        $first = (Get-Content -LiteralPath $f.FullName -TotalCount 1)
        if ($first -and $first.TrimEnd("`r") -eq '-- ems:no-transaction') {
            Invoke-SqlcmdExe @('-Q', (Set-VerSql $v 1))
            Invoke-SqlcmdExe @('-i', $f.FullName)
            Invoke-SqlcmdExe @('-Q', (Set-VerSql $after 0))
        } else {
            $script = ":on error exit`nSET XACT_ABORT ON;`nBEGIN TRANSACTION;`nGO`n$body`nGO`n$(Set-VerSql $after 0)`nGO`nCOMMIT TRANSACTION;`nGO`n"
            $tmp = New-TempScript $script
            try { Invoke-SqlcmdExe @('-i', $tmp) } finally { Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue }
        }
        $cur = $after; $n++
    }
    Write-Host "done ($Direction, $n applied, version $cur)"
} finally {
    Remove-Item Env:SQLCMDPASSWORD -ErrorAction SilentlyContinue
}
