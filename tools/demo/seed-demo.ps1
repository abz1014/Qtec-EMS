#Requires -Version 5.1
<#
.SYNOPSIS
  Optional demo seeding: imports an example hierarchy, sets the demo emission factor and bootstraps the first admin user.

.DESCRIPTION
  Both steps go through the API CLI (apps/api, build first with pnpm -r build) and need
  DATABASE_URL in the environment.
    Hierarchy  cli hierarchy import <file> --site <id>   (validated like PUT /hierarchy, audited)
    Settings   cli settings set --site <id> --emission-factor 0.45   (demo grid factor, kgCO2e per kWh)
    Admin      cli users add <name> --role admin         (password from a hidden prompt, or from
               the file named by EMS_ADMIN_PASSWORD_FILE; never from the command line)
  The default hierarchy file is an EXAMPLE for the emssim meters (mtr-10..13). The EMS itself is
  meter-agnostic; real sites build their hierarchy in Setup > Hierarchy.

.EXAMPLE
  .\tools\demo\seed-demo.ps1 -Site showcase -Steps Hierarchy
  $env:EMS_ADMIN_PASSWORD_FILE = "$env:USERPROFILE\.qtech-ems\demo-admin.txt"; .\tools\demo\seed-demo.ps1 -Site showcase -Steps Admin
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Site,
    [string]$HierarchyFile = (Join-Path $PSScriptRoot 'hierarchy.emssim.json'),
    [string]$AdminUser = 'admin',
    [double]$EmissionFactor = 0.45,
    [ValidateSet('Hierarchy', 'Settings', 'Admin')][string[]]$Steps = @('Hierarchy', 'Settings', 'Admin')
)
$ErrorActionPreference = 'Stop'
if (-not $env:DATABASE_URL) { throw 'DATABASE_URL is not set' }
$repo = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$api = Join-Path $repo 'apps\api'
if (-not (Test-Path (Join-Path $api 'dist\cli.js'))) { throw 'API is not built: run pnpm -r build first' }

Push-Location $api
try {
    if ($Steps -contains 'Hierarchy') {
        node dist/cli.js hierarchy import $HierarchyFile --site $Site
        if ($LASTEXITCODE -ne 0) { throw "hierarchy import failed ($LASTEXITCODE)" }
    }
    if ($Steps -contains 'Settings') {
        node dist/cli.js settings set --site $Site --emission-factor $EmissionFactor
        if ($LASTEXITCODE -ne 0) { throw "settings set failed ($LASTEXITCODE)" }
    }
    if ($Steps -contains 'Admin') {
        node dist/cli.js users add $AdminUser --role admin --display-name 'Administrator'
        if ($LASTEXITCODE -ne 0) { throw "users add failed ($LASTEXITCODE)" }
    }
} finally { Pop-Location }
