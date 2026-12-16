#Requires -Version 5.1
<#
.SYNOPSIS
  Runs the EMS admin command line (users add, users set-password, users unlock, users list, hierarchy import, ...)
  against the installed API database, as the service sees it.
.DESCRIPTION
  Run it in an elevated PowerShell (the settings and the password file are readable by Administrators only).
  It builds the settings in memory from config\api.env and secrets\db-password.txt, runs
  "node api\dist\cli.js <arguments>" and clears them. Nothing is printed or stored.
.EXAMPLE
  .\ems-cli.ps1 users add alice --role admin
#>
param(
    [string]$InstallRoot = (Split-Path -Parent $PSScriptRoot),
    [Parameter(ValueFromRemainingArguments = $true)][string[]]$CliArgs
)
$ErrorActionPreference = 'Stop'
$envFile = Join-Path $InstallRoot 'config\api.env'
$pwFile = Join-Path $InstallRoot 'secrets\db-password.txt'
$node = (Get-Command node -ErrorAction Stop).Source
$cli = Join-Path $InstallRoot 'api\dist\cli.js'
$dsn = $null
foreach ($line in (Get-Content -LiteralPath $envFile)) {
    $t = $line.Trim()
    if (-not $t -or $t.StartsWith('#')) { continue }
    $i = $t.IndexOf('=')
    if ($i -lt 1) { continue }
    $k = $t.Substring(0, $i).Trim(); $v = $t.Substring($i + 1).Trim()
    Set-Item -Path "Env:$k" -Value $v
    if ($k -eq 'DATABASE_URL') { $dsn = $v }
}
if (-not $dsn) { throw "DATABASE_URL missing in $envFile" }
$pw = (Get-Content -LiteralPath $pwFile -TotalCount 1).Trim()
$u = [Uri]$dsn
$user = [Uri]::UnescapeDataString($u.UserInfo.Split(':')[0])
$env:DATABASE_URL = '{0}://{1}:{2}@{3}{4}' -f $u.Scheme, [Uri]::EscapeDataString($user), [Uri]::EscapeDataString($pw), $u.Authority.Substring($u.Authority.IndexOf('@') + 1), $u.PathAndQuery
Push-Location (Join-Path $InstallRoot 'api')
try { & $node $cli @CliArgs; exit $LASTEXITCODE } finally { Pop-Location; Remove-Item Env:\DATABASE_URL -ErrorAction SilentlyContinue }
