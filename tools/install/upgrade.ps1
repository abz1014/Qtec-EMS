#Requires -Version 5.1
<#
.SYNOPSIS
  Upgrades an installed Q-Tech EMS to a new release folder: stop, back up, replace, migrate, start, check, and
  put the old program files back if the check fails. Plan item D-1, gap G4.
.DESCRIPTION
  A stopped collector reads no meters: readings of the time the services are stopped are NOT recorded. Meter counters
  keep counting, so energy totals catch up; power, voltage and other momentary values of that time are missing.
  Order:
    1. checks   elevated, release complete (SHA256SUMS), install present
    2. stop     collector, then API (the API needs up to about 35 s to finish a catch-up). Before that the database
                state is read; a database that cannot be read or is marked dirty is refused.
    3. backup   db\scripts\backup.ps1 of the new release into -BackupDir (nothing is pruned); stops if it fails
    4. replace  the old bin\ api\ web\ db\ folders are MOVED to previous\<time>\ and the new ones are copied in
    5. migrate  apply pending database migrations (the new release's db\migrations)
    6. start    API, then collector
    7. check    API /api/v1/health and collector /healthz must answer 200
  If a step fails and no migration was applied (or it was rolled back), the old program files are put back and
  started again. If a migration WAS applied, the services are left stopped with the new program files in place and
  the script says what to do (answer H2). Database changes are never undone by this script; to reverse a release
  with migrations, restore the backup taken in step 3 (docs\backup-restore.md).
  The config, secrets, data and logs are never touched, and no backup login or task is created or changed
  (answer H4: existing sites keep their settings). Older folders in previous\ beyond -KeepPrevious are deleted.
  While the program files are replaced and the database is migrated, both services are set to start by hand, and
  previous\upgrade-in-progress.json names the old files. If an upgrade was cut off in that time (power cut), this
  script first puts the old files back; when the database had already been changed, it keeps the new ones and
  finishes the upgrade.
  -WhatIf shows every step and changes nothing. It reads config\api.env, which only Administrators can read: without
  elevation the preview warns and uses placeholder settings. It never reads the database password.
.PARAMETER ReleaseDir
  The unpacked NEW release folder. Default: the folder above this script.
.PARAMETER BackupDir
  Folder for the pre-upgrade database dump (required; nothing is decided for you).
.EXAMPLE
  .\upgrade.ps1 -BackupDir D:\Backups\ems -WhatIf
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [string]$ReleaseDir,
    [string]$InstallRoot = (Join-Path $env:ProgramData 'QtecEMS'),
    [Parameter(Mandatory = $true)][string]$BackupDir,
    [string]$CopyTo,
    [ValidateRange(0, 100)][int]$KeepPrevious = 2
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib.ps1')

$results = [ordered]@{}
$failed = $false
$transcriptOn = $false
$moved = @()          # folders moved to previous\<stamp>
$prevDir = $null
$oldExes = @()
$haveCollector = $false
$wasRunning = @()
$migrationStarted = $false
$schemaBefore = ''
$upgraded = $false
$dumped = $false        # this run made a database dump
$setByHand = @()        # services this run set to start by hand while it replaced the files
$markerSet = $false
$forward = $false       # an interrupted upgrade whose database is already changed: finish it, never put the old files back
$healthUrl = 'http://127.0.0.1:3000/api/v1/health'
$apiPort = '3000'

function Set-Result([string]$Step, [string]$Text) { $results[$Step] = $Text }

try {
    if (-not $WhatIfPreference -and -not (Test-Elevated)) {
        Write-Host 'ERROR: run this in an elevated (Administrator) PowerShell. Use -WhatIf to preview (a full preview also needs elevation: the settings are readable by Administrators only).' -ForegroundColor Red
        exit 1
    }
    if (-not $ReleaseDir) { $ReleaseDir = Split-Path -Parent $PSScriptRoot }
    $ReleaseDir = (Resolve-Path -LiteralPath $ReleaseDir).Path
    $Root = [IO.Path]::GetFullPath($InstallRoot)
    Write-Host "Q-Tech EMS upgrade  (WhatIf=$WhatIfPreference)   Release: $ReleaseDir   Install root: $Root"
    # VERSION.json is readable by everyone: when it is missing there is no install here (nothing is created or checked)
    if ((Get-PathState (Join-Path $Root 'VERSION.json')) -ne 'present') { throw "not an installed EMS (no VERSION.json in $Root): run install.ps1 first" }
    # an upgrade that was cut off while it replaced the files: put the previous ones back before anything else
    $marker = Get-UpgradeMarker $Root
    $servicesUp = @(foreach ($n in @($script:CollectorService, $script:ApiService)) { if ((Get-ServiceStatusText $n) -notin '', 'Stopped') { $n } })
    $wasRunning = $servicesUp
    if ($marker) {
        Write-Head 'Interrupted upgrade'
        if ($WhatIfPreference) { Write-Host "  [WHATIF] would: put the previous program files back from $($marker.PrevDir)" -ForegroundColor Yellow }
        else {
            Assert-InstallRootSafe $Root
            foreach ($d in (Join-Path $Root 'previous'), $marker.PrevDir) {
                $bad = @(Get-FolderTrustProblems $d)
                if ($bad.Count) { throw "$d is not as the installer left it ($($bad -join '; ')). $(Get-RestoreSteps $Root $marker.PrevDir)" }
            }
            $now = ''
            if ($marker.Migrating) {
                # cut off while the database was being changed: the old files fit only an unchanged database
                $cur = Read-EnvFile (Join-Path $Root 'config\api.env')
                $now = Get-SchemaState -Psql (Get-PsqlPath) -Dsn $cur['DATABASE_URL'] -Password (Get-Content -LiteralPath (Join-Path $Root 'secrets\db-password.txt') -TotalCount 1).Trim()
                if (-not $now) { throw 'an upgrade was interrupted while the database was being changed, and the database cannot be read now: no file was put back. Start PostgreSQL and run upgrade.ps1 again.' }
                $forward = $now -ne $marker.Schema
            }
            Stop-EmsServices
            if ($forward) {
                $wasRunning = @()
                $schemaBefore = $marker.Schema
                Set-Result 'Interrupted' "the database was already changed (schema before $($marker.Schema), now $now): the old files in $($marker.PrevDir) do not fit it and are NOT put back; this run finishes the upgrade"
            } else {
                try { Restore-PreviousFiles -Root $Root -PrevDir $marker.PrevDir -Dirs $marker.Dirs }
                catch { throw "could not put the previous files back: $($_.Exception.Message) $(Get-RestoreSteps $Root $marker.PrevDir)" }
                Clear-UpgradeMarker $Root
                # the previous version is whole again: from here on both services count as to be started
                $wasRunning = @(foreach ($n in @($script:ApiService, $script:CollectorService)) { if (Get-ServiceStatusText $n) { $n } })
                Set-Result 'Interrupted' "the previous program files were put back from $($marker.PrevDir)"
                $auto = Restore-ServicesStartAutomatic
                if ($auto) { Set-Result 'Start type' $auto }
            }
        }
    }
    Write-Head 'Folders'
    if ($WhatIfPreference -and -not (Test-Elevated)) {
        Write-Warn 'folder permission checks skipped in this preview: they need an elevated PowerShell (private folders cannot be read otherwise)'
    } else {
        Initialize-InstallLayout $Root -RefuseTamper   # refuses a folder someone else owns; anything not as the installer left it stops the run (run install.ps1)
    }
    if (-not $WhatIfPreference) {
        $log = Join-Path $Root ("logs\upgrade-{0}.log" -f (Get-Date -Format 'yyyyMMdd-HHmmss'))
        $null = Start-Transcript -Path $log -Force; $transcriptOn = $true
    }

    Write-Head 'Checks'
    $new = Get-ReleaseInfo $ReleaseDir
    $bad = @(Test-ReleaseFolder $ReleaseDir)
    if ($bad.Count -gt 0) { throw ("release folder is incomplete or changed:`n    " + ($bad -join "`n    ")) }
    $envFile = Join-Path $Root 'config\api.env'
    $pwFile = Join-Path $Root 'secrets\db-password.txt'
    foreach ($f in $envFile, $pwFile) {
        # config and secrets are readable by SYSTEM and Administrators only
        $st = Get-PathState $f
        if ($st -eq 'denied') {
            if ($WhatIfPreference) { Write-Warn "cannot see ${f}: this preview needs an elevated PowerShell to read the settings; using defaults"; continue }
            throw "cannot look at ${f}: run in an elevated (Administrator) PowerShell"
        }
        if ($st -eq 'absent') { throw "not an installed EMS (missing $f): run install.ps1 first" }
    }
    $old = if (Test-Path -LiteralPath (Join-Path $Root 'VERSION.json')) { Get-ReleaseInfo $Root } else { [pscustomobject]@{ version = '(unknown)' } }
    Write-Info "installed: $($old.version)   new: $($new.version)"
    $settings = if ((Get-PathState $envFile) -eq 'present') { Read-EnvFile $envFile } else { [ordered]@{ DATABASE_URL = 'postgres://<db-user>@127.0.0.1:5432/<db>' } }
    $dsn = $settings['DATABASE_URL']
    if (-not $dsn) { throw "DATABASE_URL missing in $envFile" }
    $apiPort = if ($settings['API_PORT']) { $settings['API_PORT'] } else { '3000' }
    $healthUrl = Get-ApiHealthUrl $settings $apiPort    # also used by the rollback after an early failure
    $siteYaml = Join-Path $Root 'config\site.yaml'
    $haveCollector = [bool](Get-Service -Name $script:CollectorService -ErrorAction SilentlyContinue)
    # read the database state before anything is stopped (the password is not read in -WhatIf)
    $dbPw = $null
    if (-not $WhatIfPreference) {
        $psql = Get-PsqlPath
        $dbPw = (Get-Content -LiteralPath $pwFile -TotalCount 1).Trim()
        $p = Get-DatabaseStateProblem (Get-SchemaState -Psql $psql -Dsn $dsn -Password $dbPw)
        if ($p) { throw $p }
    }
    Set-Result 'Checks' 'ok'

    # -------------------------------------------------------------------- stop
    Write-Head 'Stop'
    Stop-EmsServices
    Set-Result 'Stop' 'ok'

    # ------------------------------------------------------------------ backup
    Write-Head 'Backup'
    # the new release's script: the installed one may not know -NoPrune
    $backup = Join-Path $ReleaseDir 'db\scripts\backup.ps1'
    if ($WhatIfPreference -and (Get-PathState $pwFile) -ne 'present') { $pwFile = '<secrets\db-password.txt>' }
    Invoke-Act "back up the database into $BackupDir (db\scripts\backup.ps1, nothing is pruned)" {
        $a = @{ Dsn = $dsn; Dir = $BackupDir; NoPrune = $true; PasswordFile = $pwFile }
        if ($CopyTo) { $a.CopyTo = $CopyTo }
        & $backup @a
        if ($LASTEXITCODE -ne 0 -and $null -ne $LASTEXITCODE) { throw "backup.ps1 failed (exit $LASTEXITCODE)" }
        $script:dumped = $true
    }
    if ($forward) { Set-Result 'Backup note' "this run's dump holds the already changed database. To go back, use the dump the interrupted run made before it (in its -BackupDir)." }
    $w = Get-FolderWriteWarning $BackupDir
    if ($w) { Write-Host "  $w" -ForegroundColor Yellow }
    Set-Result 'Backup' 'ok'

    # ----------------------------------------------------------------- replace
    Write-Head 'Replace'
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $prevDir = Join-Path $Root "previous\$stamp"
    # a release with a bundled Node.js (answer 156) replaces node\ too (the old copy goes to previous\ with the rest)
    $replaceDirs = @('bin', 'api', 'web', 'db')
    if ((Get-BundledNode $ReleaseDir) -and (Test-Path -LiteralPath (Join-Path $Root 'node'))) { $replaceDirs += 'node' }
    if ($forward) { $prevDir = $marker.PrevDir }   # the old files are already there: what is installed now is not "old"
    else { Invoke-Act "move the old $($replaceDirs -join ', ') folders to $prevDir" {
        New-LockedFolder -Path $prevDir -Mode Program
        Copy-Item -LiteralPath (Join-Path $Root 'VERSION.json') -Destination (Join-Path $prevDir 'VERSION.json') -Force
        # shipped templates are overwritten by the copy below: keep the old ones for the way back
        if (Test-Path -LiteralPath (Join-Path $Root 'templates')) { Copy-Tree (Join-Path $Root 'templates') (Join-Path $prevDir 'templates') }
        # copies can be owned by the user: the next run would refuse previous\ as tampered with
        Set-AdminOwner (Join-Path $prevDir 'VERSION.json')
        Set-AdminOwnerTree (Join-Path $prevDir 'templates')
        # half-copied files must not start with the PC (answer 65)
        $script:setByHand = @(Set-ServicesStartByHandForReplace)
        # from here until the migrations are done, a power cut is repaired from $prevDir
        Set-UpgradeMarker $Root $prevDir $replaceDirs
        $script:markerSet = $true
        foreach ($d in $replaceDirs) {
            Move-Folder (Join-Path $Root $d) (Join-Path $prevDir $d)
            $script:moved += $d
            # the new empty folder is locked before anything is copied into it
            New-LockedFolder -Path (Join-Path $Root $d) -Mode Program
        }
    } }
    Invoke-Act 'install the new program files' {
        Install-ReleaseFiles $ReleaseDir $Root
    }
    if (Get-BundledNode $ReleaseDir) {
        $img = Get-ServiceImagePath $script:ApiService
        if ($img -and -not $img.ToLower().Contains((Join-Path $Root 'node\node.exe').ToLower())) {
            Write-Warn "this release bundles Node.js, but $($script:ApiService) is registered with another node.exe. It keeps using that one. Run install.ps1 of this release to switch it to the bundled copy."
        }
    }
    Set-Result 'Replace' "$($old.version) -> $($new.version)"

    # ----------------------------------------------------------------- migrate
    Write-Head 'Migrate'
    if ($WhatIfPreference) {
        Write-Host '  [WHATIF] would: apply pending migrations (db\migrations of the new release)' -ForegroundColor Yellow
    } else {
        $at = Get-SchemaState -Psql $psql -Dsn $dsn -Password $dbPw
        if (-not $at) { throw 'cannot read the schema version of the database; no migration was run' }
        if (-not $forward) {
            $schemaBefore = $at
            Set-UpgradeMarker $Root $prevDir $replaceDirs $schemaBefore   # the files are complete; the database is next
        }
        $migrationStarted = $true
        $env:PGPASSWORD = $dbPw
        try { & (Join-Path $Root 'db\scripts\apply-migrations.ps1') -Dsn $dsn -Direction up } finally { Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue }
    }
    $dbPw = $null
    if (-not $WhatIfPreference) { Clear-UpgradeMarker $Root }
    Set-Result 'Migrate' 'ok'

    # ------------------------------------------------------------------- start
    Write-Head 'Start and check'
    if (-not $WhatIfPreference) {
        # The service registrations point at the same paths, so the services find the new files.
        Start-Service -Name $script:ApiService
        $okApi = Wait-HttpOk $healthUrl 90
        $okCol = $true
        if ($haveCollector) {
            Start-Service -Name $script:CollectorService
            $okCol = Wait-HttpOk 'http://127.0.0.1:9108/healthz' 60
        }
        if (-not ($okApi -and $okCol)) { throw "health check failed (API ok: $okApi, collector ok: $okCol)" }
        Write-Info 'API and collector answer 200'
    } else {
        Write-Host '  [WHATIF] would: start the API, then the collector, and check /api/v1/health and /healthz' -ForegroundColor Yellow
    }
    Set-Result 'Start and check' 'ok'
    $upgraded = $true
    $auto = Restore-ServicesStartAutomatic   # answer 65
    if ($auto) { Set-Result 'Start type' $auto }

    # ------------------------------------------------------------------- prune
    if (-not $WhatIfPreference) { Remove-OldPrevious $Root $KeepPrevious $(if ($KeepPrevious -gt 0) { $prevDir }) }
} catch {
    Write-Host "  ERROR: $($_.Exception.Message)" -ForegroundColor Red
    if ($upgraded) {
        # the new release is installed and healthy: a failing clean-up must not undo it
        Set-Result 'Clean-up' "failed ($($_.Exception.Message)); the upgrade itself is done and running"
    } else {
        $failed = $true
        # answer H2
        $after = ''
        if ($migrationStarted -or $forward) {
            try {
                $pwNow = if (Test-Path -LiteralPath $pwFile) { (Get-Content -LiteralPath $pwFile -TotalCount 1).Trim() } else { '' }
                $after = Get-SchemaState -Psql (Get-PsqlPath) -Dsn $dsn -Password $pwNow
            } catch { Write-Warn "cannot read the database state: $($_.Exception.Message)" }
            $pwNow = $null
        }
        # after an interrupted migration the installed files are never "intact with the old ones"
        $dbIntact = (-not $forward) -and (Test-DatabaseIntact $migrationStarted $schemaBefore $after)
        $both = @($script:ApiService, $script:CollectorService)
        $state = { @(foreach ($n in $both) { $t = Get-ServiceStatusText $n; if ($t) { "$n is $t" } }) -join ', ' }
        if ($moved.Count -eq 0 -and -not $forward -and -not $WhatIfPreference) {
            # nothing was replaced: the marker of this run has nothing to repair
            if ($markerSet) { Clear-UpgradeMarker $Root }
            if ($setByHand.Count) { $auto = Restore-ServicesStartAutomatic -Names $setByHand; if ($auto) { Set-Result 'Start type' $auto } }
            # put the services back as they were (API first, then the collector)
            foreach ($n in $both) {
                if ($wasRunning -contains $n) {
                    try { Start-Service -Name $n } catch { Write-Warn "could not restart ${n}: $($_.Exception.Message)" }
                }
            }
            Set-Result 'Rollback' "no program file was replaced. Now: $(& $state)"
        }
        if ($moved.Count -gt 0 -and -not $WhatIfPreference -and $dbIntact) {
            $restored = $false
            try {
                Write-Warn 'putting the previous program files back'
                # never move folders under a running service: a stop that fails aborts the way back
                foreach ($n in @($script:CollectorService, $script:ApiService)) { Stop-ServiceWait $n 90 }
                Set-UpgradeMarker $Root $prevDir $moved
                Restore-PreviousFiles -Root $Root -PrevDir $prevDir -Dirs $moved
                Clear-UpgradeMarker $Root
                $restored = $true
            } catch {
                Set-Result 'Rollback' "FAILED: $($_.Exception.Message). Now: $(& $state). $(Get-RestoreSteps $Root $prevDir)"
                # half-restored program files must not start with the PC (answer 65)
                foreach ($n in @($script:CollectorService, $script:ApiService)) { try { Stop-ServiceWait $n 90 } catch { Write-Warn "could not stop ${n}: $($_.Exception.Message)" } }
                Set-Result 'Start type' (Set-ServicesStartByHand)
            }
            if ($restored) {
                # the files are back: a service that does not start is its own fault, and the other one stays running
                $notStarted = @()
                $names = @($script:ApiService); if ($haveCollector) { $names += $script:CollectorService }
                foreach ($n in $names) { try { Start-Service -Name $n } catch { $notStarted += "$n ($($_.Exception.Message))" } }
                $ok = Wait-HttpOk $healthUrl 90
                $more = if ($notStarted.Count) { " COULD NOT start: $($notStarted -join ', '). The files are in place: fix that cause, then Start-Service <name>." } else { '' }
                Set-Result 'Rollback' "no database change: old program files restored (API healthy: $ok).$more Now: $(& $state)"
                if ($setByHand.Count) { $auto = Restore-ServicesStartAutomatic -Names $setByHand; if ($auto) { Set-Result 'Start type' $auto } }
            }
        } elseif (($moved.Count -gt 0 -or $forward) -and -not $WhatIfPreference) {
            # the new files stay: they are the ones that match the database
            $installed = @($script:ApiService); if ($haveCollector) { $installed += $script:CollectorService }
            Set-Result 'Services' (Restore-ServicesAfterFailure -WasRunning $installed -FilesIntact $false -DatabaseIntact $false `
                -SchemaBefore $schemaBefore -SchemaAfter $after -BackupDir $(if ($dumped) { $BackupDir }) `
                -Start { param($n) Start-Service -Name $n } -Stop { param($n) Stop-ServiceWait $n 90 })
            Set-Result 'Old files' "kept in $prevDir"
        }
        $stopped = @(foreach ($n in $both) { if ($wasRunning -notcontains $n -and (Get-ServiceStatusText $n) -eq 'Stopped') { $n } })
        if ($stopped.Count -and -not $forward) { Set-Result 'Not running' "$($stopped -join ', ') (stopped before this run too). If an earlier run left them stopped, do not start them until that fault is fixed." }
    }
} finally {
    $dbPw = $null
    Write-Head 'Summary'
    foreach ($k in $results.Keys) { Write-Host ('  {0,-16} {1}' -f $k, $results[$k]) }
    if ($WhatIfPreference) { Write-Host '  WhatIf: nothing was changed.' }
    if ($transcriptOn) { $null = Stop-Transcript; try { Set-AdminOwner $log } catch { Write-Warn "could not set the owner of the log: $($_.Exception.Message)" } }
}
if ($failed) { exit 1 }
exit 0
