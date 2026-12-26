#Requires -Version 5.1
<#
.SYNOPSIS
  Installs (or repairs) Q-Tech EMS on one Windows PC: database, API service (with the web app), collector service.
  Plan item D-1, gap G4.
.DESCRIPTION
  Run it from an unpacked release folder (made by tools\install\build-release.ps1), in an elevated PowerShell.
  Safe to run again: every step checks what is already there and only fixes what differs. It never installs a
  database engine: PostgreSQL with TimescaleDB must already be installed (the script checks).

  Steps: Prerequisites, Folders, Database, Files, Config, Services, Summary.
  -WhatIf shows every change and makes none (it still reads the PC and the database server).

  The install root is checked before anything is written (see docs\ops\install.md, "Who may touch the install folder"):
  a folder or file owned by another account is refused, a program folder with anything suspicious inside is moved aside to
  quarantine\. Setting the role password needs a PostgreSQL superuser as -AdminUser (statement logging is switched off for
  that session; pg_stat_statements with track_utility may still keep the CREATE ROLE text).

  Passwords: the database administrator password is read from a file (-AdminPasswordFile: first line) or typed at a
  hidden prompt. The password of the application login is a strong random one made by the installer (F-14, answer 155)
  unless -DbPasswordFile gives one. Nothing is put on a command line, printed, or written into the repo. The application
  password is stored once, in <InstallRoot>\secrets\db-password.txt (only SYSTEM and Administrators can read it); both
  services read it there. The installer never changes the password of a login that already exists unless
  -ResetDbPassword is given (answer 192).

  If the run fails, services that were running are started again only when the program files and the database are
  intact (no migration applied, or it was rolled back). Otherwise they are left stopped and the script says what to
  do (answer H2). -DbPasswordFile needs at least 16 characters, and a kept password is tested (answer H6).

  A different version is never installed over an existing one: the script refuses and points to upgrade.ps1, which
  takes a backup first (answer 164). Running the same version again is a repair.

  Node.js: a release made with Node bundled (node\node.exe) uses that copy, installed to <InstallRoot>\node (answer
  156). -NodePath overrides it. A release without it uses node.exe from PATH.

  Weather: the installer writes WEATHER_ENABLED=0 to a new api.env (answer 206). Turn it on with
  -ApiSettings @{ WEATHER_ENABLED = '1' }.

  Nothing here is a decision about the site: names, ports and folders that the repo does not already fix are
  parameters. The defaults are the values the repo uses today (C:\ProgramData\QtecEMS, API port 3000 on loopback,
  services run as LocalSystem, PostgreSQL on 127.0.0.1:5432).
.PARAMETER ReleaseDir
  The unpacked release folder. Default: the folder above this script.
.PARAMETER InstallRoot
  Where the program, config, data and logs go. Default: C:\ProgramData\QtecEMS.
.PARAMETER DbName
  Application database name (required: the repo fixes no production name).
.PARAMETER DbUser
  Application database login (created if missing). Default: ems.
.PARAMETER PgHost
  PostgreSQL server address. Default: 127.0.0.1.
.PARAMETER PgPort
  PostgreSQL server port. Default: 5432.
.PARAMETER AdminUser
  PostgreSQL superuser used to create the login role and the database. Default: postgres. It must be a superuser:
  setting the role password with statement logging switched off needs one.
.PARAMETER AdminPasswordFile
  A file whose first line is the password of -AdminUser. Without it the script asks (hidden). Not used with -SkipDatabase.
.PARAMETER DbPasswordFile
  A file whose first line is the password for the application login (-DbUser). Without it the installer makes a random
  password (a stored one from an earlier run is kept). If the login already exists, a password different from the stored
  one is refused unless -ResetDbPassword is given.
.PARAMETER ResetDbPassword
  Allow the installer to set a NEW password for a database login that already exists (from -DbPasswordFile, or a random
  one). Other tools that use that login stop working until they get the new password.
.PARAMETER NodePath
  Full path of node.exe (Node.js 22 or newer) for the API service. Default: the Node.js bundled in the release
  (node\node.exe), or the node.exe found on PATH when the release has none.
.PARAMETER ApiPort
  TCP port of the API (web app and REST). Default: 3000. Only used when config\api.env is first written: an existing
  api.env is kept, edit it to change the port later (the script warns if the two differ).
.PARAMETER KeepBackups
  How many database backups to keep in -BackupDir. Default: 14.
.PARAMETER CollectorConfig
  A finished site.yaml for this site (meters). Copied to <InstallRoot>\config\site.yaml and checked with
  "collector.exe validate". Without it the collector files are installed but the collector service is not.
.PARAMETER ApiSettings
  Extra API settings as a hashtable, written to config\api.env, for example @{ API_PORT = '3001' }.
.PARAMETER BackupDir
  Backup folder (required, on a local NTFS or ReFS drive). The installer locks it: only SYSTEM, Administrators and
  the backup account can read it. A dump is written here before anything changes when the database already holds data (required then,
  unless -NoBackup). It is also where the nightly backup task, registered by this installer, writes (a task that
  already exists is left as it is).
.PARAMETER BackupCopyTo
  Second place for the nightly backup (a share such as \\nas\qtec-ems\<site>\<server>, or a second disk). The folder
  must exist. On a domain PC give the computer account write access on the share; on a workgroup PC the local account
  svc-qtec-backup does the copy: a new account gets a random password that is shown once on screen; for an existing
  one the installer asks for its password (see docs\backup-restore.md).
.PARAMETER BackupTime
  When the nightly backup runs (HH:mm). Default: 02:00.
.PARAMETER BackupDbUser
  The read-only database login the nightly backup uses (created if missing). Default: ems_backup.
.PARAMETER ResetBackupPassword
  Allow a NEW password for a backup login that already exists but has no working stored password.
.PARAMETER NoBackup
  You have your own, checked backup: no backup is taken before this run changes the database. -BackupDir is still
  required and the nightly backup is still set up. (A different release is better installed with upgrade.ps1.)
.PARAMETER SkipDatabase
  Do not touch the database (files and services only). -BackupDir is still required, but no backup login or task is
  set up and no folder is locked.
.PARAMETER SkipServices
  Do not register or start services (files, config and database only).
.PARAMETER NoStart
  Register the services but do not start them.
.PARAMETER RepairAcl
  Lock the root and the data folders (config, secrets, data, logs, templates) again even when nothing looks wrong.
.EXAMPLE
  .\install.ps1 -DbName ems_site -BackupDir D:\Backups\ems -WhatIf
.EXAMPLE
  .\install.ps1 -DbName ems_site -AdminPasswordFile C:\secure\pgadmin.txt `
      -CollectorConfig C:\secure\site.yaml -BackupDir D:\Backups\ems
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [string]$ReleaseDir,
    [string]$InstallRoot = (Join-Path $env:ProgramData 'QtecEMS'),
    [ValidatePattern('^[A-Za-z0-9][A-Za-z0-9._:\[\]-]{0,252}$')][string]$PgHost = '127.0.0.1',
    [ValidateRange(1, 65535)][int]$PgPort = 5432,
    [Parameter(Mandatory = $true)][ValidatePattern('^[A-Za-z_][A-Za-z0-9_]{0,62}$')][string]$DbName,
    [ValidatePattern('^[A-Za-z_][A-Za-z0-9_]{0,62}$')][string]$DbUser = 'ems',
    [ValidatePattern('^[A-Za-z_][A-Za-z0-9_]{0,62}$')][string]$AdminUser = 'postgres',
    [string]$AdminPasswordFile,
    [string]$DbPasswordFile,
    [string]$NodePath,
    [ValidateRange(1, 65535)][int]$ApiPort = 3000,
    [hashtable]$ApiSettings = @{},
    [string]$CollectorConfig,
    [string]$BackupDir,
    [ValidateRange(1, 100000)][int]$KeepBackups = 14,
    [string]$BackupCopyTo,
    [ValidatePattern('^([01]\d|2[0-3]):[0-5]\d$')][string]$BackupTime = '02:00',
    [ValidatePattern('^[A-Za-z_][A-Za-z0-9_]{0,62}$')][string]$BackupDbUser = 'ems_backup',
    [switch]$ResetBackupPassword,
    [switch]$NoBackup,
    [switch]$ResetDbPassword,
    [switch]$SkipDatabase,
    [switch]$SkipServices,
    [switch]$NoStart,
    [switch]$RepairAcl
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib.ps1')

$results = [ordered]@{}
$failed = $false
$logFile = $null
$transcriptOn = $false
$adminPw = $null; $dbPw = $null
# what answer H2 needs to know when a run fails
$run = @{ WasRunning = @(); Quarantined = $false; FilesStarted = $false; FilesDone = $false; MigrationStarted = $false; SchemaBefore = ''; Healthy = $false; Dumped = $false; SetByHand = @() }
$interrupted = $null
$taskPlan = $null; $backupLogin = $null; $copyPlan = $null; $copyCred = $null; $backupNotes = @(); $newAccountPw = $null

function Set-Result([string]$Step, [string]$Text) { $results[$Step] = $Text }
$givenOptions = @($PSBoundParameters.Keys)   # which options were typed (the others are defaults)

# PGHOSTADDR, or PGSERVICE with a hostaddr in its service file, sends psql to that address whatever the DSN says:
# cleared for this run, put back in the finally
$prevHostAddr = $env:PGHOSTADDR; $prevService = $env:PGSERVICE
try {
    $env:PGHOSTADDR = $null; $env:PGSERVICE = $null
    if (-not $WhatIfPreference -and -not (Test-Elevated)) {
        Write-Host 'ERROR: run this in an elevated (Administrator) PowerShell. Use -WhatIf to preview without elevation.' -ForegroundColor Red
        exit 1
    }
    if (-not $ReleaseDir) { $ReleaseDir = Split-Path -Parent $PSScriptRoot }
    $ReleaseDir = (Resolve-Path -LiteralPath $ReleaseDir).Path
    $Root = [IO.Path]::GetFullPath($InstallRoot)
    $LogDir = Join-Path $Root 'logs'
    Write-Host "Q-Tech EMS installer  (WhatIf=$WhatIfPreference)"
    Write-Host "Release: $ReleaseDir   Install root: $Root"
    # an upgrade that was cut off (power cut) left program folders half copied: upgrade.ps1 puts them back first
    $interrupted = Get-UpgradeMarker $Root
    if ($interrupted) {
        if ($SkipDatabase) { throw 'an upgrade of this install is unfinished, so -SkipDatabase is not possible: the database must be brought to the new program files. Nothing was changed.' }
        if (@('files', 'back') -contains $interrupted.Phase) {
            throw "an upgrade of this install was interrupted. Run upgrade.ps1 (of the release you were upgrading to): it puts the previous program files back first. Nothing was changed."
        }
        $v = (Get-ReleaseInfo $ReleaseDir).version
        if (@('migrate', 'start') -contains $interrupted.Phase -and $interrupted.Release -and $interrupted.Release -ne $v) {
            throw "an upgrade to release $($interrupted.Release) was interrupted: finish it with that release (this one is $v). Nothing was changed."
        }
    }
    # answer 164: read-only check, before any folder, file, service or database is touched
    $conflict = Get-VersionConflict $Root (Get-ReleaseInfo $ReleaseDir).version
    if ($conflict) { throw $conflict }
    # answer 63: no backup folder, no install. It holds with -NoBackup and -SkipDatabase too.
    if (-not $BackupDir) { throw 'a backup folder is required: pass -BackupDir <folder> (also with -NoBackup or -SkipDatabase). Nothing was changed.' }
    if ($BackupDir) { $BackupDir = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($BackupDir) }   # the task needs a full path
    if ($BackupDbUser -eq $DbUser) { throw '-BackupDbUser must not be the application login: the backup login is read-only' }
    if ($BackupCopyTo) { $p = Get-CopyTargetProblem $BackupCopyTo; if ($p) { throw $p } }
    if (-not $SkipDatabase) {
        # answer 66: both local backup folders get locked, so both must be lockable without harm
        foreach ($f in @($BackupDir, $(if ($BackupCopyTo -and -not $BackupCopyTo.StartsWith('\\')) { $BackupCopyTo }))) {
            if ($f) { $p = Get-BackupFolderProblem $f; if ($p) { throw $p } }
        }
    }
    if ($ResetBackupPassword -and (-not $BackupDir -or $SkipDatabase)) { throw '-ResetBackupPassword needs -BackupDir and the database (not -SkipDatabase). Nothing was changed.' }
    $run.WasRunning = @(foreach ($n in @($script:ApiService, $script:CollectorService)) {
        $s = Get-Service -Name $n -ErrorAction SilentlyContinue
        if ($s -and $s.Status -ne 'Stopped') { $n }
    })
    # The root is under ProgramData, where users can create folders: every folder is created locked, an existing one
    # is checked (owner, entries) before anything is put in it. This must come before the first file is written.
    Write-Head 'Folders'
    if ($WhatIfPreference -and -not (Test-Elevated)) {
        Write-Warn 'folder permission checks skipped in this preview: they need an elevated PowerShell (private folders cannot be read otherwise)'
    } else {
        Initialize-InstallLayout $Root -Force:$RepairAcl -BeforeQuarantine {
            $run.Quarantined = $true; Stop-EmsServices
            # the program folders are about to be emptied: they must not be started by a restart of the PC
            $run.SetByHand = @($run.SetByHand) + @(Set-ServicesStartByHandForReplace)
            Write-Warn 'If the power fails now, EMS will not start by itself: run install.ps1 again.'
        }
    }
    Set-Result 'Folders' $(if ($WhatIfPreference -and -not (Test-Elevated)) { 'not checked (preview without elevation)' } else { 'ok (created locked or checked)' })
    if (-not $WhatIfPreference) {
        $logFile = Join-Path $LogDir ("install-{0}.log" -f (Get-Date -Format 'yyyyMMdd-HHmmss'))
        $null = Start-Transcript -Path $logFile -Force; $transcriptOn = $true
    }

    # ------------------------------------------------------------ Prerequisites
    Write-Head 'Prerequisites'
    $info = Get-ReleaseInfo $ReleaseDir
    Write-Info "release version: $($info.version) (built $($info.built))"
    $bad = @(Test-ReleaseFolder $ReleaseDir)
    if ($bad.Count -gt 0) { throw ("release folder is incomplete or changed:`n    " + ($bad -join "`n    ")) }
    Write-Info 'release files present and match SHA256SUMS'

    $nodeRun = $null; $nodeFrom = ''
    $bundled = Get-BundledNode $ReleaseDir
    if ($NodePath) {
        if (-not (Test-Path -LiteralPath $NodePath)) { throw "node.exe not found: $NodePath" }
        $NodePath = (Resolve-Path -LiteralPath $NodePath).Path; $nodeRun = $NodePath; $nodeFrom = '-NodePath'
    } elseif ($bundled) {
        $nodeRun = $bundled; $NodePath = Join-Path $Root 'node\node.exe'; $nodeFrom = 'bundled with this release, installed to the install root'
    } else {
        $c = Get-Command node -ErrorAction SilentlyContinue
        if ($c) { $NodePath = $c.Source; $nodeRun = $NodePath; $nodeFrom = 'PATH' }
    }
    if (-not $nodeRun) { throw 'node.exe (Node.js 22 or newer) not found. Use a release that bundles Node.js, install Node.js 22 LTS for all users, or pass -NodePath.' }
    $nv = (Invoke-Native $nodeRun @('--version')).Out
    $np = Get-NodeVersionProblem $nv
    if ($np) { throw $np }
    Write-Info "node: $nv ($nodeFrom) -> $NodePath"
    Write-Info "PowerShell $($PSVersionTable.PSVersion)"

    $psql = $null
    if (-not $SkipDatabase -or -not $SkipServices) { $psql = Get-PsqlPath }
    if ($psql) { Write-Info "psql: $psql" }

    $apiSvc = Get-Service -Name $script:ApiService -ErrorAction SilentlyContinue
    if (-not $apiSvc -and -not $SkipServices) {
        Import-NetTcpModule
        $busy = Get-NetTCPConnection -LocalPort $ApiPort -State Listen -ErrorAction SilentlyContinue
        if ($busy) { throw "TCP port $ApiPort is already used by another program; choose another with -ApiPort" }
        Write-Info "API port $ApiPort is free"
    }
    if ($CollectorConfig) {
        if (-not (Test-Path -LiteralPath $CollectorConfig)) { throw "collector config not found: $CollectorConfig" }
        Test-CollectorConfig $ReleaseDir (Resolve-Path -LiteralPath $CollectorConfig).Path   # a bad site.yaml fails here, before anything changes
        Write-Info 'collector config is valid (collector.exe validate)'
    }
    Set-Result 'Prerequisites' 'ok'

    # ----------------------------------------------------------------- Database
    $secretFile = Join-Path $Root 'secrets\db-password.txt'
    if ($SkipDatabase) {
        Set-Result 'Database' 'skipped (-SkipDatabase)'
        if ($BackupDir) { Set-Result 'Nightly backup' 'NOT scheduled: -SkipDatabase sets up no backup login or task' }
    } else {
        Write-Head 'Database'
        $adminPw = Read-SecretValue $AdminPasswordFile "PostgreSQL password of '$AdminUser' (hidden)"
        $q = @{ Psql = $psql; HostName = $PgHost; Port = $PgPort }
        $ver = Invoke-PsqlSql @q -User $AdminUser -Db 'postgres' -Password $adminPw -Sql 'SHOW server_version_num;'
        Write-Info "PostgreSQL server_version_num $ver"
        if ([int]$ver -lt 150000) { throw "PostgreSQL 15 or newer is needed (the repo targets 17), found $ver" }
        $ts = Invoke-PsqlSql @q -User $AdminUser -Db 'postgres' -Password $adminPw -Sql "SELECT default_version FROM pg_available_extensions WHERE name='timescaledb';"
        if (-not $ts) { throw 'The TimescaleDB extension is not installed on this PostgreSQL server. Install TimescaleDB for your PostgreSQL version first (the installer does not install database software).' }
        $spl = Invoke-PsqlSql @q -User $AdminUser -Db 'postgres' -Password $adminPw -Sql 'SHOW shared_preload_libraries;'
        if ($spl -notmatch 'timescaledb') { throw "timescaledb is not in shared_preload_libraries (now: '$spl'). Add it to postgresql.conf and restart PostgreSQL." }
        Write-Info "TimescaleDB $ts available and preloaded"

        # The application login and its password come first, before anything is stopped or changed: a refusal (answer 192)
        # must leave the PC as it was. Nothing in this block prints a password.
        $uq = ConvertTo-SqlIdent $DbUser
        $roleExists = (Invoke-PsqlSql @q -User $AdminUser -Db 'postgres' -Password $adminPw -Sql "SELECT 1 FROM pg_roles WHERE rolname=$(ConvertTo-SqlLiteral $DbUser);") -eq '1'
        $secState = Get-PathState $secretFile
        if ($secState -eq 'denied') {
            if (-not $WhatIfPreference) { throw "cannot look at ${secretFile}: this account has no access. Run in an elevated (Administrator) PowerShell." }
            Write-Warn "cannot look at ${secretFile}: a preview needs an elevated PowerShell to see whether a password is stored; assuming one is stored"
        }
        # the login check uses the site database when it exists (pg_hba may let the login in there only), else postgres
        $dbExists = (Invoke-PsqlSql @q -User $AdminUser -Db 'postgres' -Password $adminPw -Sql "SELECT 1 FROM pg_database WHERE datname=$(ConvertTo-SqlLiteral $DbName);") -eq '1'
        $probeDb = if ($dbExists) { $DbName } else { 'postgres' }
        $resolved = Resolve-DbPassword -RoleExists $roleExists -SecretState $secState -SecretFile $secretFile -DbPasswordFile $DbPasswordFile `
            -DbUser $DbUser -Reset ([bool]$ResetDbPassword) -Preview ([bool]$WhatIfPreference) `
            -Probe { param($pw) $null = Invoke-PsqlSql @q -User $DbUser -Db $probeDb -Password $pw -Sql 'SELECT 1;' }
        $pwPlan = $resolved.Plan; $dbPw = $resolved.Password
        Write-Info ("application login $DbUser : " + $(switch ($pwPlan.Action) {
            'Create' { "will be created, password $(if ($pwPlan.Source -eq 'generated') { 'random (made now, stored in secrets\db-password.txt, never shown)' } elseif ($pwPlan.Source -eq 'file') { 'from -DbPasswordFile' } else { 'the stored one' })" }
            'Keep'   { 'exists, the stored password is kept' }
            'Store'  { 'exists, the password from -DbPasswordFile works and is stored as it is (nothing changed in the database)' }
            'Alter'  { 'exists, a NEW password is set (-ResetDbPassword)' }
        }))

        # The nightly backup (answers 158, H1): decided and checked before anything is stopped. An existing task is
        # never replaced; each of the two tasks is checked on its own and what was not applied is reported.
        if ($BackupDir) {
            $cs = Get-CimInstance -ClassName Win32_ComputerSystem
            $copyPlan = Get-BackupCopyPlan -CopyTo $BackupCopyTo -PartOfDomain ([bool]$cs.PartOfDomain) -Domain $cs.Domain -ComputerName $env:COMPUTERNAME
            $taskPlan = Get-BackupTaskPlan -Root $Root -BackupDir $BackupDir -CopyTo $BackupCopyTo -CopyMode $copyPlan.Mode `
                -KeepBackups $KeepBackups -BackupTime $BackupTime -Dsn (Get-DbUrl $BackupDbUser $PgHost $PgPort $DbName) `
                -Given $givenOptions `
                -DumpTask (Get-ScheduledTask -TaskName $script:BackupTask -ErrorAction SilentlyContinue) `
                -CopyTask (Get-ScheduledTask -TaskName "$($script:BackupTask)-Copy" -ErrorAction SilentlyContinue)
            if ($taskPlan.Stop) { throw $taskPlan.Stop }
            $backupNotes = @($taskPlan.Notes)
            if ($ResetBackupPassword -and -not $taskPlan.UseLogin) { throw '-ResetBackupPassword has no effect: the existing backup task does not use the login of this install. Nothing was changed.' }
            # a server that does not answer makes Test-Path fail with an error, not say "no"
            $seen = $false; if ($BackupCopyTo) { try { $seen = Test-Path -LiteralPath $BackupCopyTo -PathType Container } catch { $seen = $false } }
            if (($taskPlan.RegisterDump -or $taskPlan.RegisterCopy) -and $BackupCopyTo -and -not $seen) {
                Write-Warn "the account running this installer cannot see $BackupCopyTo; the backup task needs the folder to exist and be writable"
            }
            if ($taskPlan.UseLogin) {
                $p = Get-BackupRoleProblem -Query $q -AdminUser $AdminUser -AdminPassword $adminPw -DbUser $DbUser -Role $BackupDbUser
                if ($p) { throw $p }
                $buExists = (Invoke-PsqlSql @q -User $AdminUser -Db 'postgres' -Password $adminPw -Sql "SELECT 1 FROM pg_roles WHERE rolname=$(ConvertTo-SqlLiteral $BackupDbUser);") -eq '1'
                $buFile = Join-Path $Root $script:BackupSecretName
                $buState = Get-PathState $buFile
                if ($buState -eq 'denied' -and -not $WhatIfPreference) { throw "cannot look at ${buFile}: run in an elevated PowerShell" }
                # this also tests a stored password that is kept, whether or not a task has to be made
                $backupLogin = Resolve-DbPassword -RoleExists $buExists -SecretState $buState -SecretFile $buFile -DbPasswordFile '' `
                    -DbUser $BackupDbUser -Reset ([bool]$ResetBackupPassword) -Preview ([bool]$WhatIfPreference) `
                    -SecretName $script:BackupSecretName -ResetSwitch '-ResetBackupPassword' `
                    -Probe { param($pw) $null = Invoke-PsqlSql @q -User $BackupDbUser -Db $probeDb -Password $pw -Sql 'SELECT 1;' }
            }
            if ($taskPlan.RegisterCopy -and -not $WhatIfPreference) {
                if ([bool](Get-LocalUser -Name $script:BackupAccount -ErrorAction SilentlyContinue)) {
                    # an existing account stays as it is: only its password is asked for, and checked
                    $p1 = Read-Host -Prompt "Password of the local account $($script:BackupAccount) (it exists) (hidden)" -AsSecureString
                    if ($p1.Length -eq 0) { throw 'an empty password is not accepted' }
                    $copyCred = New-Object Management.Automation.PSCredential("$env:COMPUTERNAME\$($script:BackupAccount)", $p1)
                    if (-not (Test-LocalAccountPassword $copyCred)) { throw "that is not the password of the local account $($script:BackupAccount). Nothing was changed." }
                } else {
                    # answer 64: a new account gets a long random password, shown once after the account is made
                    $newAccountPw = New-AccountPassword
                    $p1 = New-Object Security.SecureString
                    $newAccountPw.ToCharArray() | ForEach-Object { $p1.AppendChar($_) }
                    $copyCred = New-Object Management.Automation.PSCredential("$env:COMPUTERNAME\$($script:BackupAccount)", $p1)
                }
            }
        }

        # read before anything is stopped or a folder is locked: a dirty or unreadable database is refused
        $hasData = $dbExists -and ((Invoke-PsqlSql @q -User $AdminUser -Db $DbName -Password $adminPw -Sql "SELECT to_regclass('public.schema_migrations') IS NOT NULL;") -eq 't')
        if ($hasData) {
            $state0 = Get-SchemaState -Psql $psql -Dsn (Get-DbUrl $AdminUser $PgHost $PgPort $DbName) -Password $adminPw
            $p = Get-DatabaseStateProblem $state0
            if (-not $p) { $p = Get-NewerDatabaseProblem $state0 (Join-Path $ReleaseDir 'db\migrations') }
            if ($p) { throw $p }
        }

        # answer 66: lock the folders before the first dump is written into them
        if ($taskPlan.UseLogin) {
            $reader = if ($copyPlan.Mode -eq 'Account' -or (Get-ScheduledTask -TaskName "$($script:BackupTask)-Copy" -ErrorAction SilentlyContinue)) { Get-BackupAccountSid } else { '' }
            foreach ($f in @($BackupDir, $taskPlan.Dir, $(if ($copyPlan.Mode -eq 'Direct') { $BackupCopyTo })) | Where-Object { $_ } | Select-Object -Unique) {
                $p = Get-BackupFolderProblem $f
                if ($p) { $backupNotes += "NOT LOCKED: $p" } else { Protect-BackupFolder $f $reader }
            }
        } else {
            $backupNotes += 'the backup folder was NOT locked: the existing backup task is not one of this install and could lose its access.'
        }

        # An existing database with data: stop the services and take the D-2 backup BEFORE anything changes.
        if ($hasData) {
            Write-Info "database $DbName already holds data"
            Stop-EmsServices
            if ($NoBackup) { Write-Warn '-NoBackup: no backup is taken before this run changes the database' }
            else {
                Invoke-Act "back up $DbName into $BackupDir before changing anything (db\scripts\backup.ps1)" {
                    $env:PGPASSWORD = $adminPw
                    try {
                        & (Join-Path $ReleaseDir 'db\scripts\backup.ps1') -Dsn (Get-DbUrl $AdminUser $PgHost $PgPort $DbName) -Dir $BackupDir -NoPrune
                        if ($null -ne $LASTEXITCODE -and $LASTEXITCODE -ne 0) { throw "backup.ps1 failed (exit $LASTEXITCODE)" }
                        $run.Dumped = $true
                    } finally { Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue }
                }
            }
        }

        # Store a NEW password (a random one, or from the file) BEFORE the login is created: if a later step fails, the next run
        # finds the stored password and the login does not exist yet, so nothing is lost. For an existing login the database
        # is changed first and the file second (one short statement), so the stored password is never one the login lacks.
        # one hashtable, splatted: no line continuations to get wrong
        $saveArgs = @{
            StoreSecret = {
                Invoke-Act 'write secrets\db-password.txt (private ACL)' {
                    Write-Utf8NoBom $secretFile ($dbPw + "`n")
                    Set-InstallAcl $secretFile 'Private'; Set-AdminOwner $secretFile
                }
            }
            CreateRole = {
                Invoke-Act "create login role $DbUser" {
                    $null = Invoke-PsqlSql @q -User $AdminUser -Db 'postgres' -Password $adminPw -Hide @($dbPw) -Sql ($script:QuietSql + "CREATE ROLE $uq LOGIN PASSWORD $(ConvertTo-SqlLiteral $dbPw);")
                }
            }
            AlterRole = {
                Write-Warn 'Changing the database password. If the power fails now, EMS may not be able to log in: run install.ps1 -ResetDbPassword again.'
                Invoke-Act "set the NEW password of login role $DbUser (-ResetDbPassword)" {
                    $null = Invoke-PsqlSql @q -User $AdminUser -Db 'postgres' -Password $adminPw -Hide @($dbPw) -Sql ($script:QuietSql + "ALTER ROLE $uq PASSWORD $(ConvertTo-SqlLiteral $dbPw);")
                }
            }
            Note = { Write-Info "login role $DbUser exists" }
        }
        Save-DbPassword $resolved @saveArgs

        # the NOLOGIN group role of the API (migration 0007 creates it if missing; docs/db-contract.md: deployment grants it to the API login)
        Invoke-Act 'ensure group role ems_app_rw exists and is granted to the login role' {
            $null = Invoke-PsqlSql @q -User $AdminUser -Db 'postgres' -Password $adminPw -Sql @"
DO `$`$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ems_app_rw') THEN CREATE ROLE ems_app_rw NOLOGIN; END IF;
END `$`$;
GRANT ems_app_rw TO $uq;
"@
        }

        if (-not $dbExists) {
            Invoke-Act "create database $DbName owned by $DbUser" {
                $null = Invoke-PsqlSql @q -User $AdminUser -Db 'postgres' -Password $adminPw -Sql "CREATE DATABASE $(ConvertTo-SqlIdent $DbName) OWNER $uq;"
            }
        } else {
            $owner = Invoke-PsqlSql @q -User $AdminUser -Db 'postgres' -Password $adminPw -Sql "SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname=$(ConvertTo-SqlLiteral $DbName);"
            if ($owner -ne $DbUser) { Write-Warn "database $DbName exists and is owned by '$owner', not '$DbUser'; it is left as it is" }
            else { Write-Info "database $DbName exists" }
        }
        if ($dbExists -or -not $WhatIfPreference) {
            Invoke-Act "ensure the timescaledb extension exists in $DbName" {
                $null = Invoke-PsqlSql @q -User $AdminUser -Db $DbName -Password $adminPw -Sql 'CREATE EXTENSION IF NOT EXISTS timescaledb;'
            }
        } else {
            Write-Host "  [WHATIF] would: create the timescaledb extension in $DbName (after the database exists)" -ForegroundColor Yellow
        }

        if ($backupLogin) {
            Save-BackupLogin -Resolved $backupLogin -Query $q -AdminUser $AdminUser -AdminPassword $adminPw `
                -BackupUser $BackupDbUser -SecretFile (Join-Path $Root $script:BackupSecretName)
        }

        $adminPw = $null

        # migrations
        $dsn = Get-DbUrl $DbUser $PgHost $PgPort $DbName
        $mig = Join-Path $ReleaseDir 'db\scripts\apply-migrations.ps1'
        if ($WhatIfPreference) {
            Write-Host "  [WHATIF] would: apply pending migrations from $ReleaseDir\db\migrations to $DbName (as $DbUser)" -ForegroundColor Yellow
        } else {
            Stop-EmsServices   # never migrate under running services
            $run.SetByHand = @($run.SetByHand) + @(Set-ServicesStartByHandForReplace)
            if ($run.SetByHand.Count) { Write-Warn 'If the power fails now, EMS will not start by itself: run install.ps1 again.' }
            Write-Info 'applying pending migrations (up)'
            $run.SchemaBefore = Get-SchemaState -Psql $psql -Dsn $dsn -Password $dbPw
            if (-not $run.SchemaBefore) { throw "cannot read the schema version of $DbName; no migration was run" }
            $run.MigrationStarted = $true
            $env:PGPASSWORD = $dbPw
            try { & $mig -Dsn $dsn -Direction up } finally { Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue }
        }
        Set-Result 'Database' 'ok'
    }

    # -------------------------------------------------------------------- Files
    Write-Head 'Files'
    Stop-EmsServices
    if (-not $WhatIfPreference) {
        $run.SetByHand = @($run.SetByHand) + @(Set-ServicesStartByHandForReplace)
        if ($run.SetByHand.Count) { Write-Warn 'If the power fails now, EMS will not start by itself: run install.ps1 again.' }
    }
    $run.FilesStarted = $true
    Install-ReleaseFiles $ReleaseDir $Root -Force:([bool]$interrupted)
    $run.FilesDone = $true
    Set-Result 'Files' "release $($info.version)"

    # ------------------------------------------------------------------- Config
    Write-Head 'Config'
    $envFile = Join-Path $Root 'config\api.env'
    $settings = [ordered]@{
        DATABASE_URL = (Get-DbUrl $DbUser $PgHost $PgPort $DbName)
        API_PORT     = "$ApiPort"
        WEB_DIST     = (Join-Path $Root 'web')
        WEATHER_ENABLED = '0'   # answer 206: off by default (plant PCs usually have no internet); -ApiSettings can turn it on
    }
    foreach ($k in $ApiSettings.Keys) { $settings[$k] = "$($ApiSettings[$k])" }
    $envState = Get-PathState $envFile
    if ($envState -eq 'absent') {
        Invoke-Act "write $envFile (no password in it)" {
            Write-Utf8NoBom $envFile (ConvertTo-EnvFileText $settings "Q-Tech EMS API settings (read by apihost). No password here: it is in secrets\db-password.txt.`nEdit and restart the service $($script:ApiService).")
            Set-InstallAcl $envFile 'Private'; Set-AdminOwner $envFile
        }
    } elseif ($envState -eq 'denied') {
        Write-Warn "cannot look at ${envFile} (needs an elevated PowerShell); assuming it exists and is kept"
    } else {
        Write-Info "$envFile exists: kept (delete it and run again to regenerate)"
        $cur = Read-EnvFile $envFile
        if ($cur['DATABASE_URL'] -and $cur['DATABASE_URL'] -ne $settings['DATABASE_URL']) { Write-Warn "DATABASE_URL in api.env differs from the parameters of this run; api.env was not changed" }
        if (-not $cur.Contains('WEATHER_ENABLED')) { Write-Info 'WEATHER_ENABLED is not set in this api.env, so weather stays as it is (on). Add WEATHER_ENABLED=0 to turn it off.' }
        $curPort = if ($cur['API_PORT']) { $cur['API_PORT'] } else { '3000' }
        if ($PSBoundParameters.ContainsKey('ApiPort') -and "$ApiPort" -ne $curPort) { Write-Warn "-ApiPort $ApiPort is ignored: api.env keeps API_PORT=$curPort. Edit api.env and restart $($script:ApiService) to change the port." }
    }
    $siteYaml = Join-Path $Root 'config\site.yaml'
    if ($CollectorConfig) {
        $src = (Resolve-Path -LiteralPath $CollectorConfig).Path
        if ((Get-PathState $siteYaml) -ne 'present' -or (-not (Test-SameFile $src $siteYaml))) {
            Invoke-Act "copy the collector config to $siteYaml" { Copy-Item -LiteralPath $src -Destination $siteYaml -Force; Set-InstallAcl $siteYaml 'Private'; Set-AdminOwner $siteYaml }
        }
    }
    Set-Result 'Config' 'ok'

    # ----------------------------------------------------------------- Services
    if ($SkipServices) {
        Set-Result 'Services' 'skipped (-SkipServices)'
        # what this run set to start by hand goes back; a service an earlier failure left so stays (see the end)
        if ($run.SetByHand.Count) { $auto = Restore-ServicesStartAutomatic -Names $run.SetByHand; if ($auto) { Set-Result 'Start type' $auto } }
        if ($interrupted -and -not $WhatIfPreference -and -not (Get-ManualStartNote)) { Clear-UpgradeMarker $Root }
    } else {
        Write-Head 'Services'
        if (-not $WhatIfPreference -and -not (Test-Path $secretFile)) { throw "$secretFile is missing: run without -SkipDatabase first or create it" }
        $haveSite = ((Get-PathState $siteYaml) -ne 'absent') -or [bool]$CollectorConfig
        if ($WhatIfPreference) {
            Write-Host "  [WHATIF] would: register $($script:ApiService) (apihost.exe) and start it" -ForegroundColor Yellow
            if ($haveSite) { Write-Host "  [WHATIF] would: register $($script:CollectorService) and start it" -ForegroundColor Yellow }
        } else {
            Install-ApiService $Root $NodePath
            if ($haveSite) { Install-CollectorService $Root $siteYaml }
            else { Write-Warn "no collector config: $($script:CollectorService) not installed. Put the site config at $siteYaml and run this script again (or pass -CollectorConfig)." }
            if (-not $NoStart) {
                foreach ($n in @($script:ApiService, $script:CollectorService)) {
                    $s = Get-Service -Name $n -ErrorAction SilentlyContinue
                    if ($s -and $s.Status -ne 'Running') { Invoke-Act "start service $n" { Start-Service -Name $n } }
                }
                $live = if ((Get-PathState $envFile) -eq 'present') { Read-EnvFile $envFile } else { $settings }
                $healthUrl = Get-ApiHealthUrl $live "$ApiPort"
                $okApi = Wait-HttpOk $healthUrl 90
                Write-Info "API health: $(if ($okApi) { 'ok' } else { 'NOT OK (see logs\api.log)' })"
                if (-not $okApi) { throw "the API did not become healthy; see $Root\logs\api.log" }
                $run.Healthy = $true
                if (Get-Service -Name $script:CollectorService -ErrorAction SilentlyContinue) {
                    $okCol = Wait-HttpOk 'http://127.0.0.1:9108/healthz' 60
                    Write-Info "collector health: $(if ($okCol) { 'ok' } else { 'NOT OK (see logs\collector.log; meters or database may be offline)' })"
                }
            }
        }
        Set-Result 'Services' 'ok'
        $auto = Restore-ServicesStartAutomatic   # answer 65: an earlier failed run may have set them to start by hand
        if ($auto) { Set-Result 'Start type' $auto }
        # the unfinished upgrade is finished only now, with the start type set
        if ($interrupted -and -not $WhatIfPreference -and $auto -notmatch 'COULD NOT') { Clear-UpgradeMarker $Root }
    }

    # ----------------------------------------------------------- Nightly backup
    if ($taskPlan) {
        Write-Head 'Nightly backup'
        if ($taskPlan.RegisterDump -or $taskPlan.RegisterCopy) {
            $makesAccount = [bool]$newAccountPw
            try {
            if ($taskPlan.RegisterCopy) {
                Initialize-BackupAccount -Password $(if ($copyCred) { $copyCred.Password }) -BackupDir $taskPlan.Dir
                if ($newAccountPw) {
                    Show-SecretOnce "Password of the new account $($script:BackupAccount)" $newAccountPw
                    $null = Read-Host -Prompt 'Put it in your password safe now (you need it to store the NAS login), then press Enter' -AsSecureString
                    $newAccountPw = $null
                }
            }
            $what = @(); if ($taskPlan.RegisterDump) { $what += $script:BackupTask }; if ($taskPlan.RegisterCopy) { $what += "$($script:BackupTask)-Copy" }
            Invoke-Act "register $($what -join ' and ') (daily, dump at $($taskPlan.Time)) for $($taskPlan.Dir)" {
                $t = @{ Dsn = (Get-DbUrl $BackupDbUser $PgHost $PgPort $DbName); Dir = $taskPlan.Dir; Keep = $KeepBackups; Time = $taskPlan.Time
                    PasswordFile = (Join-Path $Root $script:BackupSecretName) }
                # in workgroup mode the dump task never copies: the copy task does
                if ($BackupCopyTo -and ($copyPlan.Mode -ne 'Account' -or $copyCred)) { $t.CopyTo = $BackupCopyTo }
                if ($copyCred) { $t.CopyCredential = $copyCred; if (-not $taskPlan.RegisterDump) { $t.CopyTaskOnly = $true } }
                & (Join-Path $Root 'db\scripts\install-nightly-backup.ps1') @t
            }
            } catch {
                if ($makesAccount) {
                    $backupNotes += "the local account $($script:BackupAccount) may have been made by this run, and its password cannot be shown again. Before you run the installer again, remove it: Remove-LocalUser -Name $($script:BackupAccount) (the next run makes it again and shows a new password)."
                }
                throw
            }
            if ($copyPlan.Mode -eq 'Computer') { Write-Info "give $($copyPlan.Writer) write access to $BackupCopyTo (on the NAS: share and folder permissions)" }
            if ($taskPlan.RegisterCopy) { Write-Info "NEXT: store the NAS login in the Credential Manager of $($copyPlan.Writer) (docs\backup-restore.md, 'Workgroup PC')" }
        } else {
            Write-Info 'the backup task(s) exist: none was replaced'
        }
        foreach ($f in @($taskPlan.Dir, $(if ($copyPlan.Mode -eq 'Direct') { $BackupCopyTo }))) {
            if ($f) { $w = Get-FolderWriteWarning $f; if ($w) { $backupNotes += $w } }
        }
        Set-Result 'Nightly backup' $(if (@($taskPlan.Notes).Count) { 'NOT AS ASKED: read the lines below' } else { 'ok (test it once: docs\backup-restore.md)' })
    }
} catch {
    Write-Host "  ERROR: $($_.Exception.Message)" -ForegroundColor Red
    $failed = $true
    # answer H2; a failure after the services answered (the backup task) leaves them running
    if (-not $WhatIfPreference -and -not $run.Healthy) {
        $after = ''
        if ($run.MigrationStarted) { $after = Get-SchemaState -Psql $psql -Dsn (Get-DbUrl $DbUser $PgHost $PgPort $DbName) -Password $dbPw }
        $text = Restore-ServicesAfterFailure -WasRunning $run.WasRunning `
            -FilesIntact ((-not $run.Quarantined) -and ((-not $run.FilesStarted) -or $run.FilesDone)) `
            -DatabaseIntact (Test-DatabaseIntact $run.MigrationStarted $run.SchemaBefore $after) `
            -SchemaBefore $run.SchemaBefore -SchemaAfter $after -BackupDir $(if ($run.Dumped) { $BackupDir }) `
            -Start { param($n) Start-Service -Name $n } -Stop { param($n) Stop-ServiceWait $n 90 } `
            -AlreadyStopped @(foreach ($n in @($script:ApiService, $script:CollectorService)) { if ($run.WasRunning -notcontains $n -and (Get-ServiceStatusText $n) -eq 'Stopped') { $n } })
        if ($text) { Set-Result 'After failure' $text }
        # intact files and database: the services start with the PC again, as before this run
        $intact = (-not $run.Quarantined) -and ((-not $run.FilesStarted) -or $run.FilesDone) -and (Test-DatabaseIntact $run.MigrationStarted $run.SchemaBefore $after)
        if ($intact -and $run.SetByHand.Count) { $auto = Restore-ServicesStartAutomatic -Names $run.SetByHand; if ($auto) { Set-Result 'Start type' $auto } }
    }
} finally {
    $env:PGHOSTADDR = $prevHostAddr; $env:PGSERVICE = $prevService
    $adminPw = $null; $dbPw = $null
    if (-not $WhatIfPreference) { $t = Get-ManualStartNote $InstallRoot; if ($t) { $results['Start by hand'] = $t } }
    $t = Get-FutureDumpNote @($BackupDir, $BackupCopyTo); if ($t) { $results['Future dumps'] = $t }
    Write-Head 'Summary'
    foreach ($k in $results.Keys) { Write-Host ('  {0,-14} {1}' -f $k, $results[$k]) }
    foreach ($t in $backupNotes) { Write-Warn $t }
    if ($failed) { Write-Host '  The install stopped on an error. Fix the cause and run the script again: it repairs, it does not duplicate.' -ForegroundColor Red }
    elseif ($WhatIfPreference) { Write-Host '  WhatIf: nothing was changed.' }
    else {
        Write-Host "  Install root : $Root"
        Write-Host "  Web + API    : $((Get-ApiHealthUrl $(if ((Get-PathState $envFile) -eq 'present') { Read-EnvFile $envFile } else { $settings }) "$ApiPort") -replace '/api/v1/health$', '/')   (health: /api/v1/health)"
        Write-Host ('  Next         : create the first administrator:  & "{0}" users add <name> --role admin' -f (Join-Path $Root 'bin\ems-cli.ps1'))
        Write-Host '                 then follow docs\ops\install.md (backup task, meters, remote access).'
    }
    if ($logFile) { Write-Host "  Log          : $logFile" }
    if ($transcriptOn) { $null = Stop-Transcript; try { Set-AdminOwner $logFile } catch { Write-Warn "could not set the owner of the log: $($_.Exception.Message)" } }
}
if ($failed) { exit 1 }
exit 0
