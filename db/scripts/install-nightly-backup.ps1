<#
.SYNOPSIS
  Register (or replace) the nightly Windows scheduled task that runs backup.ps1, with an optional second copy.
.DESCRIPTION
  Idempotent: running it again replaces the task of the same name. Supports -WhatIf (shows what would be registered,
  changes nothing). No password is stored anywhere by this script: the task runs backup.ps1 with -PasswordFile, a
  one-line file that only the account running the task may read. Restrict it, for example:
    icacls C:\ProgramData\QtecEMS\pgpass.txt /inheritance:r /grant:r "SYSTEM:R" "BUILTIN\Administrators:F"
  The DSN must not contain a password (use a password file). If -CopyTo is a network share, the account that runs
  the task must be able to write to it (SYSTEM has no access to most shares: use -RunAs with a service account, and
  give that account the password when Windows asks; this script never sees it).
  Needs an elevated PowerShell (-WhatIf does not check this: the real run fails with "access denied" if it is not elevated).
  The task points at this script's folder, so install from a permanent folder (for example C:\QtecEMS\db\scripts), not a temporary copy. Remove the task with: Unregister-ScheduledTask -TaskName QtecEMS-DB-Backup -Confirm:$false
.EXAMPLE
  .\install-nightly-backup.ps1 -Dsn postgres://postgres@127.0.0.1:5432/ems_dev -Dir D:\Backups\ems `
      -CopyTo \\nas\ems-backup -PasswordFile C:\ProgramData\QtecEMS\pgpass.txt -WhatIf
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [Parameter(Mandatory = $true)][string]$Dsn,
    [Parameter(Mandatory = $true)][string]$Dir,
    [Parameter(Mandatory = $true)][string]$PasswordFile,
    [string]$CopyTo,
    [ValidateRange(1, 100000)][int]$Keep = 14,
    [ValidatePattern('^([01]\d|2[0-3]):[0-5]\d$')][string]$Time = '02:00',
    [string]$TaskName = 'QtecEMS-DB-Backup',
    [string]$RunAs = 'SYSTEM'
)
$ErrorActionPreference = 'Stop'

if ($Dsn -notmatch '^postgres(ql)?://') { throw 'Dsn must be a postgres:// URI' }
if ($Dsn -match '^[a-z]+://[^/@]*:[^@]+@' -or $Dsn -match '(?i)[?&]password=') { throw 'Dsn contains a password. Remove it and use -PasswordFile instead.' }
foreach ($v in @($Dsn, $Dir, $PasswordFile, $CopyTo)) { if ($v -and $v.Contains('"')) { throw 'quotes are not allowed in the arguments' } }
$backup = Join-Path $PSScriptRoot 'backup.ps1'
if (-not (Test-Path $backup)) { throw "backup.ps1 not found next to this script: $backup" }

if (-not (Test-Path -LiteralPath $PasswordFile)) {
    Write-Warning "password file not found yet: $PasswordFile (create it before the first run)"
} else {
    # warn if broad groups can read it
    $broad = @(Get-Acl -LiteralPath $PasswordFile).Access | Where-Object {
        $_.AccessControlType -eq 'Allow' -and $_.IdentityReference.Value -match '(^|\\)(Everyone|Users|Authenticated Users)$' }
    if ($broad) { Write-Warning "password file is readable by $(($broad | ForEach-Object { $_.IdentityReference.Value }) -join ', '): restrict its ACL to $RunAs (icacls <file> /inheritance:r /grant:r ""${RunAs}:R"" ""BUILTIN\Administrators:F"")" }
}

# Windows command-line rule: backslashes right before a closing quote must be doubled, otherwise a path such as
# D:\ or \\nas\share\ turns the quote into a literal and the task gets broken arguments.
function Format-Arg([string]$v) { '"' + ($v -replace '(\\+)$', '$1$1') + '"' }
$argText = '-NoProfile -ExecutionPolicy Bypass -File {0} -Dsn {1} -Dir {2} -Keep {3} -PasswordFile {4}' -f (Format-Arg $backup), (Format-Arg $Dsn), (Format-Arg $Dir), $Keep, (Format-Arg $PasswordFile)
if ($CopyTo) { $argText += ' -CopyTo {0}' -f (Format-Arg $CopyTo) }

Write-Host "Task      : $TaskName (daily $Time, run as $RunAs)"
Write-Host "Command   : powershell.exe $argText"
if ($RunAs -ne 'SYSTEM') { Write-Host "Note      : Windows will ask for the password of $RunAs; it is stored by Task Scheduler, not by this script." }

if ($PSCmdlet.ShouldProcess($TaskName, "register nightly backup at $Time as $RunAs")) {
    $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $argText
    $trigger = New-ScheduledTaskTrigger -Daily -At $Time
    $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Hours 2) -MultipleInstances IgnoreNew
    if ($RunAs -eq 'SYSTEM') {
        $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
        Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
    } else {
        $cred = Get-Credential -UserName $RunAs -Message "Password of $RunAs for the scheduled task (kept by Task Scheduler only)"
        Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings `
            -User $cred.UserName -Password $cred.GetNetworkCredential().Password -RunLevel Highest -Force | Out-Null
    }
    Write-Host "Registered. Test it: schtasks /Run /TN `"$TaskName`"; then schtasks /Query /TN `"$TaskName`" /V /FO LIST (Last Result must be 0)."
}
