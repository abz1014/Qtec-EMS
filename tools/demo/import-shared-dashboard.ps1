<#
.SYNOPSIS
  Imports the demo Shared dashboard (shared-demo-dashboard.json) through the library API.
.DESCRIPTION
  POST /api/v1/library/items. Needs an engineer or admin: on a loopback demo with AUTH=off that is automatic.
  With auth on, sign in first and pass the session cookie value with -SessionCookie (never an argument you
  keep in shell history on a shared machine). The mock web mode seeds this dashboard by itself.
.EXAMPLE
  ./import-shared-dashboard.ps1 -BaseUrl http://127.0.0.1:3118
#>
param(
  [string]$BaseUrl = 'http://127.0.0.1:3118',
  [string]$Site = 'site1',
  [string]$SessionCookie
)
$ErrorActionPreference = 'Stop'
$body = Get-Content -Raw -Encoding UTF8 (Join-Path $PSScriptRoot 'shared-demo-dashboard.json') | ConvertFrom-Json
$body | Add-Member -NotePropertyName siteId -NotePropertyValue $Site
$headers = @{ 'X-EMS-CSRF' = '1'; 'Origin' = $BaseUrl }
if ($SessionCookie) { $headers['Cookie'] = "ems_session=$SessionCookie" }
$r = Invoke-RestMethod -Method Post -Uri "$BaseUrl/api/v1/library/items" -Headers $headers `
  -ContentType 'application/json' -Body ($body | ConvertTo-Json -Depth 12)
"Imported shared dashboard '$($r.name)' (id $($r.id), revision $($r.revision))."
