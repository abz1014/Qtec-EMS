#Requires -Version 5.1
<#
.SYNOPSIS
  Optional demo seeding: imports an example hierarchy, sets the demo emission factor and bootstraps the first admin user.

.DESCRIPTION
  The Hierarchy, Settings and Admin steps go through the API CLI (apps/api, build first with pnpm -r build) and
  need DATABASE_URL in the environment. AlarmRules and Weather only need a running API.
    Hierarchy  cli hierarchy import <file> --site <id>   (validated like PUT /hierarchy, audited)
    Settings   cli settings set --site <id> --emission-factor 0.45   (demo grid factor, kgCO2e per kWh)
    Admin      cli users add <name> --role admin         (password from a hidden prompt, or from
               the file named by EMS_ADMIN_PASSWORD_FILE; never from the command line)
    AlarmRules POST /api/v1/alarms/rules for each rule in alarm-rules.example.json (-AlarmRulesFile) against a running
               loopback API (-ApiBase, AUTH=off). Needs no database. The rules are created even
               if the site has no meters yet and stay unresolved until meters exist. Idempotent: a rule whose name
               already exists on the site is skipped. Opt-in: not in the default steps.
    Weather    PUT /api/v1/weather/location (default Lahore 31.5204, 74.3587) against a running loopback API
               (-ApiBase, AUTH=off). Opt-in: not in the default steps.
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
    [ValidateSet('Hierarchy', 'Settings', 'Admin', 'Weather', 'AlarmRules')][string[]]$Steps = @('Hierarchy', 'Settings', 'Admin'),
    [string]$AlarmRulesFile = (Join-Path $PSScriptRoot 'alarm-rules.example.json'),
    [string]$ApiBase = 'http://127.0.0.1:3118',
    [string]$WeatherName = 'Lahore',
    [double]$WeatherLatitude = 31.5204,
    [double]$WeatherLongitude = 74.3587
)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$api = Join-Path $repo 'apps\api'
# Only the CLI steps need a database and the built CLI; AlarmRules and Weather talk to a running API.
$needsCli = @($Steps | Where-Object { $_ -in 'Hierarchy', 'Settings', 'Admin' }).Count -gt 0
if ($needsCli) {
    if (-not $env:DATABASE_URL) { throw 'DATABASE_URL is not set' }
    if (-not (Test-Path (Join-Path $api 'dist\cli.js'))) { throw 'API is not built: run pnpm -r build first' }
}
function Get-ApiErrorText($err) {
    # Windows PowerShell 5.1: the body is in the WebException response stream (PowerShell 7: ErrorDetails.Message).
    $text = $null
    if ($err.ErrorDetails -and $err.ErrorDetails.Message) { $text = $err.ErrorDetails.Message }
    elseif ($err.Exception.Response) {
        try {
            $sr = New-Object System.IO.StreamReader($err.Exception.Response.GetResponseStream())
            $text = $sr.ReadToEnd(); $sr.Close()
        } catch { }
    }
    if ($text) { return $text }
    return $err.Exception.Message
}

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
    if ($Steps -contains 'Weather') {
        # Needs the API running (AUTH=off on loopback, as start-loopback-demo.ps1 -Auth off). With AUTH=on set the
        # location in Setup instead. Not part of the default steps.
        $body = @{ name = $WeatherName; latitude = $WeatherLatitude; longitude = $WeatherLongitude } | ConvertTo-Json
        try {
            Invoke-RestMethod -Method Put -Uri "$ApiBase/api/v1/weather/location" -ContentType 'application/json' `
                -Headers @{ 'x-ems-csrf' = '1' } -Body $body | Out-Null
        } catch { throw "Weather: location update failed: $(Get-ApiErrorText $_)" }
    }
    if ($Steps -contains 'AlarmRules') {
        # Needs the API running (AUTH=off on loopback). With AUTH=on create the rules in Setup > Alarm rules instead.
        $headers = @{ 'x-ems-csrf' = '1'; 'Origin' = $ApiBase }
        try {
            $existing = Invoke-RestMethod -Method Get -Uri "$ApiBase/api/v1/alarms/rules?include=all&siteId=$Site" -Headers $headers
        } catch { throw "AlarmRules: listing existing rules failed: $(Get-ApiErrorText $_)" }
        $have = @{}
        foreach ($r in $existing.rules) { $have[$r.name] = $true }
        $file = Get-Content -Raw -Encoding UTF8 $AlarmRulesFile | ConvertFrom-Json
        foreach ($rule in $file.rules) {
            if ($have.ContainsKey($rule.name)) { "AlarmRules: '$($rule.name)' exists, skipped"; continue }
            $rule | Add-Member -NotePropertyName siteId -NotePropertyValue $Site -Force
            try {
                $made = Invoke-RestMethod -Method Post -Uri "$ApiBase/api/v1/alarms/rules" -Headers $headers `
                    -ContentType 'application/json' -Body ($rule | ConvertTo-Json -Depth 10)
            } catch { throw "AlarmRules: rule '$($rule.name)' failed: $(Get-ApiErrorText $_)" }
            "AlarmRules: created '$($rule.name)' ($($made.id))"
        }
    }
} finally { Pop-Location }
