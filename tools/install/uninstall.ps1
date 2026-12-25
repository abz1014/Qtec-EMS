#Requires -Version 5.1
<#
.SYNOPSIS
  Removes the Q-Tech EMS services. Keeps all data unless told otherwise. Plan item D-1, gap G4.
.DESCRIPTION
  By default only the two Windows services (QtechEmsApi, QtechEmsCollector) are stopped and removed.
  Every file, the config, the secrets, the buffer, the logs and the database stay.
    -RemoveProgramFiles  also deletes bin, api, web, db, node (the bundled Node.js), previous and VERSION.json (program
                         files; the config and data stay). Without this switch VERSION.json stays, so install.ps1 of a
                         different version refuses until you remove the program files or use upgrade.ps1.
    -RemoveData          also deletes config, secrets, data, templates and logs of the install root.
                         Needs -ConfirmRemoveData with the install root path typed again.
  The database is never dropped by this script, and the nightly backup task (install-nightly-backup.ps1)
  is not touched: remove them by hand if you really want that (docs\ops\install.md).
  -WhatIf shows what would be done.
.EXAMPLE
  .\uninstall.ps1 -WhatIf
.EXAMPLE
  .\uninstall.ps1 -RemoveProgramFiles -RemoveData -ConfirmRemoveData C:\ProgramData\QtecEMS
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [string]$InstallRoot = (Join-Path $env:ProgramData 'QtecEMS'),
    [switch]$RemoveProgramFiles,
    [switch]$RemoveData,
    [string]$ConfirmRemoveData
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib.ps1')

$Root = [IO.Path]::GetFullPath($InstallRoot)
# Before any service call, program run or delete: the root (and every folder above it) must not be a link, and must not
# belong to someone else. The deletes below would otherwise go through a link and remove the real folders behind it.
try { Assert-InstallRootSafe $Root } catch { Write-Host "ERROR: $($_.Exception.Message)" -ForegroundColor Red; Write-Host '  Nothing was changed.'; exit 1 }
if (-not $WhatIfPreference -and -not (Test-Elevated)) {
    Write-Host 'ERROR: run this in an elevated (Administrator) PowerShell. Use -WhatIf to preview.' -ForegroundColor Red
    exit 1
}
if ($RemoveData) {
    if ($ConfirmRemoveData -ne $Root) {
        Write-Host "ERROR: -RemoveData deletes the config, secrets, buffered readings and logs and cannot be undone. Type the install root again to confirm: -ConfirmRemoveData $Root" -ForegroundColor Red
        exit 1
    }
}
Write-Host "Q-Tech EMS uninstall  (WhatIf=$WhatIfPreference)   Install root: $Root"

Write-Head 'Services'
foreach ($n in @($script:CollectorService, $script:ApiService)) {
    $s = Get-Service -Name $n -ErrorAction SilentlyContinue
    if (-not $s) { Write-Info "$n is not installed"; continue }
    if ($s.Status -ne 'Stopped') { Invoke-Act "stop service $n (the API can take up to about 40 s)" { Stop-ServiceWait $n 90 } }
    $exe = if ($n -eq $script:ApiService) { Join-Path $Root 'bin\apihost.exe' } else { Join-Path $Root 'bin\collector.exe' }
    if ((Test-Path $exe) -and -not (Test-IsLink (Split-Path -Parent $exe))) {
        $uargs = if ($n -eq $script:ApiService) { @('uninstall') } else { @('uninstall', '-config', (Join-Path $Root 'config\site.yaml')) }
        Invoke-Act "remove service $n" { $null = Invoke-Native $exe $uargs -Fail }
    } else {
        $why = if (Test-IsLink (Join-Path $Root 'bin')) { 'bin is a link: its program is not run' } else { 'its exe is gone' }
        Invoke-Act "remove service $n (sc.exe delete; $why)" { $null = Invoke-Native 'sc.exe' @('delete', $n) -Fail }
    }
}

$script:RefusedFolders = @()    # folders not deleted because a link is in the way, or they could not be checked (a delete could go through a link)
if ($RemoveProgramFiles) {
    Write-Head 'Program files'
    foreach ($d in 'bin', 'api', 'web', 'db', 'node', 'previous') {
        $p = Join-Path $Root $d
        Remove-InstallFolder $p
    }
    # the version record goes with the program files: left behind it would make install.ps1 refuse a fresh install of another version
    $vf = Join-Path $Root 'VERSION.json'
    if (Test-Path -LiteralPath $vf) { Invoke-Act "delete $vf" { Remove-Item -LiteralPath $vf -Force } }
}
if ($RemoveData) {
    Write-Head 'Data'
    foreach ($d in 'config', 'secrets', 'data', 'templates', 'logs') {
        $p = Join-Path $Root $d
        Remove-InstallFolder $p
    }
}
Write-Head 'Summary'
if ($script:RefusedFolders.Count -gt 0) { Write-Host "  NOT deleted (a link is in the way, or a folder could not be checked): $($script:RefusedFolders -join ', ')" -ForegroundColor Yellow }
if ($script:UncheckedFolders.Count -gt 0) { Write-Host "  Not checked for links in this preview (needs an elevated PowerShell): $($script:UncheckedFolders -join ', ')" }
if ($RemoveProgramFiles -and ($WhatIfPreference -or -not (Test-Path -LiteralPath (Join-Path $Root 'db\scripts\backup.ps1')))) {
    $when = if ($WhatIfPreference) { 'would no longer run' } else { 'no longer runs' }
    Write-Host "  The nightly backup $when`: its script (db\scripts\backup.ps1) is deleted with the program files. Its task stays: see docs\backup-restore.md, 'Removing the backup setup'." -ForegroundColor Yellow
}
if ($WhatIfPreference) { Write-Host '  WhatIf: nothing was changed.' }
else {
    Write-Host '  Services removed. Kept: ' -NoNewline
    $kept = @('database'); if (-not $RemoveProgramFiles) { $kept += 'program files' }; if (-not $RemoveData) { $kept += 'config, secrets, buffer, logs' }
    foreach ($r in $script:RefusedFolders) { $kept += "$(Split-Path -Leaf $r) (not deleted)" }
    Write-Host ($kept -join ', ')
}
exit $(if ($script:RefusedFolders.Count -gt 0) { 1 } else { 0 })
