<#
.SYNOPSIS
  Register (or replace) the nightly Windows scheduled task that runs backup.ps1, with an optional second copy.
.DESCRIPTION
  Idempotent: running it again replaces the task of the same name. Supports -WhatIf (shows what would be registered,
  changes nothing). No password is stored anywhere by this script: the task runs backup.ps1 with -PasswordFile, a
  one-line file that only the account running the task may read. Restrict it, for example:
    icacls C:\ProgramData\QtecEMS\pgpass.txt /inheritance:r /grant:r "*S-1-5-18:R" "*S-1-5-32-544:F"
  The DSN must not contain a password (use a password file). If -CopyTo is a network share, the account that runs
  the task must be able to write to it. SYSTEM reaches a share as the computer account (DOMAIN\PCNAME$) on a domain
  PC. On a workgroup PC pass -CopyCredential: the dump stays a SYSTEM task and a second task "<TaskName>-Copy", run
  as that local account, copies the newest dump (the NAS login is in that account's Credential Manager).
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
    [string]$RunAs = 'SYSTEM',
    # workgroup PC: the second copy is made by a separate task that runs as this local account
    [pscredential]$CopyCredential,
    # register only the copy task (the dump task exists already and is left as it is); needs -CopyCredential
    [switch]$CopyTaskOnly
)
$ErrorActionPreference = 'Stop'

if ($Dsn -notmatch '^postgres(ql)?://') { throw 'Dsn must be a postgres:// URI' }
$database = ''
if ($CopyTaskOnly -and -not $CopyCredential) { throw '-CopyTaskOnly needs -CopyCredential' }
if ($CopyCredential) {
    if (-not $CopyTo) { throw '-CopyCredential needs -CopyTo' }
    if ($Dsn -notmatch '^postgres(ql)?://[^/]+/([A-Za-z_][A-Za-z0-9_]*)(\?|$)') { throw 'with -CopyCredential the Dsn must end in /<database>' }
    $database = $Matches[2]
}
if ($Dsn -match '^[a-z]+://[^/@]*:[^@]+@' -or $Dsn -match '(?i)[?&]password=') { throw 'Dsn contains a password. Remove it and use -PasswordFile instead.' }
foreach ($v in @($Dsn, $Dir, $PasswordFile, $CopyTo)) { if ($v -and $v.Contains('"')) { throw 'quotes are not allowed in the arguments' } }
$backup = Join-Path $PSScriptRoot 'backup.ps1'
if (-not (Test-Path -LiteralPath $backup)) { throw "backup.ps1 not found next to this script: $backup" }

if (-not (Test-Path -LiteralPath $PasswordFile)) {
    Write-Warning "password file not found yet: $PasswordFile (create it before the first run)"
} else {
    # warn if broad groups can read it
    $broad = @(Get-Acl -LiteralPath $PasswordFile).Access | Where-Object {
        $_.AccessControlType -eq 'Allow' -and $_.IdentityReference.Value -match '(^|\\)(Everyone|Users|Authenticated Users)$' }
    # SIDs for SYSTEM and Administrators: their names differ on a Windows that is not in English
    $who = if ($RunAs -eq 'SYSTEM') { '*S-1-5-18' } else { $RunAs }
    if ($broad) { Write-Warning "password file is readable by $(($broad | ForEach-Object { $_.IdentityReference.Value }) -join ', '): restrict its ACL to $RunAs (icacls <file> /inheritance:r /grant:r ""${who}:R"" ""*S-1-5-32-544:F"")" }
}

# Windows command-line rule: backslashes right before a closing quote must be doubled, otherwise a path such as
# D:\ or \\nas\share\ turns the quote into a literal and the task gets broken arguments.
function Format-Arg([string]$v) { '"' + ($v -replace '(\\+)$', '$1$1') + '"' }
$argText = '-NoProfile -ExecutionPolicy Bypass -File {0} -Dsn {1} -Dir {2} -Keep {3} -PasswordFile {4}' -f (Format-Arg $backup), (Format-Arg $Dsn), (Format-Arg $Dir), $Keep, (Format-Arg $PasswordFile)
if ($CopyTo -and -not $CopyCredential) { $argText += ' -CopyTo {0}' -f (Format-Arg $CopyTo) }

if (-not $CopyTaskOnly) {
    Write-Host "Task      : $TaskName (daily $Time, run as $RunAs)"
    Write-Host "Command   : powershell.exe $argText"
}
$copyTask = "$TaskName-Copy"
if ($CopyCredential) {
    # 2 hours after the dump: the dump task is stopped after 2 hours, so it is finished by then
    $copyTime = [datetime]::ParseExact($Time, 'HH:mm', [Globalization.CultureInfo]::InvariantCulture).AddHours(2).ToString('HH:mm', [Globalization.CultureInfo]::InvariantCulture)
    $copyArgs = '-NoProfile -ExecutionPolicy Bypass -File {0} -CopyOnly -Database {1} -Dir {2} -Keep {3} -CopyTo {4}' -f (Format-Arg $backup), (Format-Arg $database), (Format-Arg $Dir), $Keep, (Format-Arg $CopyTo)
    Write-Host "Copy task : $copyTask (daily $copyTime, run as $($CopyCredential.UserName))"
    Write-Host "Command   : powershell.exe $copyArgs"
}
if ($RunAs -ne 'SYSTEM') { Write-Host "Note      : Windows will ask for the password of $RunAs; it is stored by Task Scheduler, not by this script." }

if ($PSCmdlet.ShouldProcess($TaskName, "register nightly backup at $Time as $RunAs")) {
    # a UPS that Windows sees as a battery must not silently stop the backup
    $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 2) -MultipleInstances IgnoreNew
    if (-not $CopyTaskOnly) {
        $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $argText
        $trigger = New-ScheduledTaskTrigger -Daily -At $Time
        if ($RunAs -eq 'SYSTEM') {
            $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
            Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
        } else {
            $cred = Get-Credential -UserName $RunAs -Message "Password of $RunAs for the scheduled task (kept by Task Scheduler only)"
            Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings `
                -User $cred.UserName -Password $cred.GetNetworkCredential().Password -RunLevel Highest -Force | Out-Null
        }
    }
    if ($CopyCredential) {
        $copyAction = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $copyArgs
        $copyTrigger = New-ScheduledTaskTrigger -Daily -At $copyTime
        # the password goes to Task Scheduler inside this process, never on a command line
        Register-ScheduledTask -TaskName $copyTask -Action $copyAction -Trigger $copyTrigger -Settings $settings `
            -User $CopyCredential.UserName -Password $CopyCredential.GetNetworkCredential().Password -RunLevel Limited -Force | Out-Null
    }
    Write-Host "Registered. Test it: schtasks /Run /TN `"$TaskName`"; then schtasks /Query /TN `"$TaskName`" /V /FO LIST (Last Result must be 0)."
}
