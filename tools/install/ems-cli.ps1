#Requires -Version 5.1
<#
.SYNOPSIS
  Runs the EMS admin command line (users add, users set-password, users unlock, users list, hierarchy import, ...)
  against the installed API database, as the service sees it.
.DESCRIPTION
  Run it in an elevated PowerShell (the settings and the password file are readable by Administrators only).
  It builds the settings in memory from config\api.env and secrets\db-password.txt, runs
  "node api\dist\cli.js <arguments>" with the node.exe the API service is registered with (the one on PATH only
  if the service is not registered), and puts the environment back afterwards. Nothing is printed or stored.
.EXAMPLE
  .\ems-cli.ps1 users add alice --role admin
#>
# -InstallRoot is NOT positional: "ems-cli.ps1 users add alice --role admin" must reach node as typed.
[CmdletBinding(PositionalBinding = $false)]
param(
    [string]$InstallRoot,
    [Parameter(ValueFromRemainingArguments = $true)][string[]]$CliArgs
)
$ErrorActionPreference = 'Stop'
# the default is set here, not in the param block: under "powershell.exe -File" on 5.1 $PSScriptRoot is empty there
if (-not $InstallRoot) { $InstallRoot = Split-Path -Parent (Split-Path -Parent $PSCommandPath) }
# a relative -InstallRoot is taken from the PowerShell location (not the process folder) and made absolute before Push-Location
$InstallRoot = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($InstallRoot)
$envFile = Join-Path $InstallRoot 'config\api.env'
$pwFile = Join-Path $InstallRoot 'secrets\db-password.txt'
$cli = Join-Path $InstallRoot 'api\dist\cli.js'

# node.exe from the service registration: ImagePath = "<apihost.exe>" run -node "<node.exe>" -app ...
$node = $null
$k = 'HKLM:\SYSTEM\CurrentControlSet\Services\QtechEmsApi'
if (Test-Path $k) {
    $img = "$((Get-ItemProperty $k).ImagePath)"
    if ($img -match '\s-node\s+(?:"([^"]+)"|(\S+))') { $node = if ($Matches[1]) { $Matches[1] } else { $Matches[2] } }
}
if (-not $node -or -not (Test-Path -LiteralPath $node)) {
    $node = (Get-Command node -ErrorAction Stop).Source
    Write-Warning "service QtechEmsApi not registered: using node.exe from PATH ($node)"
}

$saved = @{}          # name -> previous value ($null = was not set)
function Set-TempEnv([string]$Name, [string]$Value) {
    if (-not $saved.ContainsKey($Name)) { $saved[$Name] = [Environment]::GetEnvironmentVariable($Name, 'Process') }
    [Environment]::SetEnvironmentVariable($Name, $Value, 'Process')
}
Push-Location (Join-Path $InstallRoot 'api')
try {
    $dsn = $null
    foreach ($line in (Get-Content -LiteralPath $envFile)) {
        $t = $line.Trim()
        if (-not $t -or $t.StartsWith('#')) { continue }
        $i = $t.IndexOf('=')
        if ($i -lt 1) { continue }
        $name = $t.Substring(0, $i).Trim(); $v = $t.Substring($i + 1).Trim()
        Set-TempEnv $name $v
        if ($name -eq 'DATABASE_URL') { $dsn = $v }
    }
    if (-not $dsn) { throw "DATABASE_URL missing in $envFile" }
    $pw = (Get-Content -LiteralPath $pwFile -TotalCount 1).Trim()
    $u = [Uri]$dsn
    $user = [Uri]::UnescapeDataString($u.UserInfo.Split(':')[0])
    Set-TempEnv 'DATABASE_URL' ('{0}://{1}:{2}@{3}{4}' -f $u.Scheme, [Uri]::EscapeDataString($user), [Uri]::EscapeDataString($pw), $u.Authority.Substring($u.Authority.IndexOf('@') + 1), $u.PathAndQuery)
    $pw = $null
    & $node $cli @CliArgs
    $code = $LASTEXITCODE
} finally {
    foreach ($n in $saved.Keys) { [Environment]::SetEnvironmentVariable($n, $saved[$n], 'Process') }
    Pop-Location
}
exit $code
