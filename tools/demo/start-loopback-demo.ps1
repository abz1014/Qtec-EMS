#Requires -Version 5.1
<#
.SYNOPSIS
  Runs the EMS API (and the built web UI, if present) in the foreground on loopback with AUTH=off.

.DESCRIPTION
  For local demos and development only. AUTH=off is refused by the API unless it binds to loopback.
  DATABASE_URL must already be set in the environment (it carries the DB password, so this script
  never reads or prints secrets itself). Build first: pnpm -r build.
  Use -Auth on to run the same demo with login enforced (create an admin with seed-demo.ps1).

  Not related to any collector or simulator: start those separately. This script does not touch
  running services or databases other than the one DATABASE_URL names.

.EXAMPLE
  $env:DATABASE_URL = '<your dsn>'; .\tools\demo\start-loopback-demo.ps1 -Port 3118
#>
[CmdletBinding()]
param(
    [int]$Port = 3000,
    [ValidateSet('off', 'on')][string]$Auth = 'off',
    [string]$LiveUrl = ''
)
$ErrorActionPreference = 'Stop'
if (-not $env:DATABASE_URL) { throw 'DATABASE_URL is not set' }
$repo = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$api = Join-Path $repo 'apps\api'
if (-not (Test-Path (Join-Path $api 'dist\main.js'))) { throw 'API is not built: run pnpm -r build first' }

$env:API_HOST = '127.0.0.1'
$env:API_PORT = "$Port"
$env:AUTH = $Auth
if ($LiveUrl) { $env:LIVE_URL = $LiveUrl }
$dist = Join-Path $repo 'apps\web\dist'
if (Test-Path $dist) { $env:WEB_DIST = $dist }

"EMS API on http://127.0.0.1:$Port (AUTH=$Auth). Ctrl+C to stop."
Push-Location $api
try { node dist/main.js } finally { Pop-Location }
