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
  From the replacing of the program files until the new release is healthy, both services are set to start by hand,
  and previous\upgrade-in-progress.json names the old files and how far the run got. If an upgrade was cut off in that
  time (power cut), run it again with the SAME release: it first puts the old files back; when the database had already
  been changed, it keeps the new ones and finishes the upgrade. A release that knows fewer migrations than the
  database has is refused before anything is stopped.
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
$manual = @()           # services to set back to automatic start (set to start by hand by this or the cut-off run)
$markerSet = $false
$unrepaired = $false    # an interrupted upgrade is found and not yet dealt with: nothing may be started
$newRan = $false        # the new collector may have run: an old one must not take over its buffer unnoticed
$releaseVersion = ''
$marker = $null
$forward = $false       # an interrupted upgrade whose database is already changed: finish it, never put the old files back
$healthUrl = 'http://127.0.0.1:3000/api/v1/health'
$apiPort = '3000'

function Set-Result([string]$Step, [string]$Text) { $results[$Step] = $Text }

# PGHOSTADDR, or PGSERVICE with a hostaddr in its service file, sends psql to that address whatever the DSN says:
# cleared for this run, put back in the finally
$prevHostAddr = $env:PGHOSTADDR; $prevService = $env:PGSERVICE
try {
    $env:PGHOSTADDR = $null; $env:PGSERVICE = $null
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
    $new = Get-ReleaseInfo $ReleaseDir
    $releaseVersion = "$($new.version)"
    # an upgrade that was cut off while it replaced the files: put the previous ones back before anything else
    $marker = Get-UpgradeMarker $Root
    $servicesUp = @(foreach ($n in @($script:CollectorService, $script:ApiService)) { if ((Get-ServiceStatusText $n) -notin '', 'Stopped') { $n } })
    $wasRunning = $servicesUp
    if ($marker) {
        Write-Head 'Interrupted upgrade'
        if ($WhatIfPreference) { Write-Host "  [WHATIF] would: deal with the unfinished upgrade (step '$($marker.Phase)', old files in $($marker.PrevDir))" -ForegroundColor Yellow }
        elseif (@('done', 'restored') -contains $marker.Phase -or ($marker.Phase -eq 'start' -and -not (Get-ManualStartNote))) {
            # the upgrade itself was good (or was cut off right after the last step), or the old files are back:
            # only the marker or the start type is left
            Assert-InstallRootSafe $Root
            $back = $marker.Phase -eq 'restored'
            if ($back) {
                $newRan = $marker.Ran
                $t = Get-OldCollectorWarning $newRan; if ($t) { Write-Warn $t; Set-Result 'Old collector' $t }
            }
            $auto = Restore-ServicesStartAutomatic -Names $marker.Manual
            if ($auto -notmatch 'COULD NOT') { Clear-UpgradeMarker $Root }
            $said = if ($back) { 'the previous program files had already been put back' } else { 'the last upgrade had finished' }
            Set-Result 'Interrupted' "$said; only the automatic start was left. $auto"
            $manual = @($marker.Manual)
        }
        else {
            $unrepaired = $true
            # cut off (power cut): only the same release may go on, so that files and database stay the pair they were
            if (@('files', 'migrate', 'start') -contains $marker.Phase -and $marker.Release -and $marker.Release -ne $releaseVersion) {
                throw "an upgrade to release $($marker.Release) was interrupted: run upgrade.ps1 of release $($marker.Release) (this one is $releaseVersion). Nothing was changed. If that release itself is faulty, ask the developer."
            }
            Assert-InstallRootSafe $Root
            foreach ($d in (Join-Path $Root 'previous'), $marker.PrevDir) {
                $bad = @(Get-FolderTrustProblems $d)
                if ($bad.Count) { throw "$d is not as the installer left it ($($bad -join '; ')). $(Get-RestoreSteps $Root $marker.PrevDir)" }
            }
            $now = ''
            $manual = @($marker.Manual)
            $newRan = $marker.Ran -or $marker.Phase -eq 'start'
            if ($marker.Migrating) {
                # cut off while the database was being changed: the old files fit only an unchanged database
                $cur = Read-EnvFile (Join-Path $Root 'config\api.env')
                $now = Get-SchemaState -Psql (Get-PsqlPath) -Dsn $cur['DATABASE_URL'] -Password (Read-DbPasswordFile (Join-Path $Root 'secrets\db-password.txt'))
                if (-not $now) { throw 'an upgrade was interrupted while the database was being changed, and the database cannot be read now: no file was put back. Start PostgreSQL and run upgrade.ps1 again.' }
                $forward = $now -ne $marker.Schema
            }
            Stop-EmsServices
            if ($forward) {
                $unrepaired = $false
                $wasRunning = @()
                $schemaBefore = $marker.Schema
                Set-Result 'Interrupted' "the database was already changed (schema before $($marker.Schema), now $now): the old files in $($marker.PrevDir) do not fit it and are NOT put back; this run finishes the upgrade"
            } else {
                # no half-copied file may start with the PC: an earlier cut can have left one service on automatic
                $manual = @(@($manual) + @(foreach ($n in @($script:ApiService, $script:CollectorService)) { if ((Get-ServiceStartMode $n) -eq 'Automatic') { $n } }) | Select-Object -Unique)
                try { Set-UpgradeMarker $Root $marker.PrevDir $marker.Dirs $marker.Schema -Phase $marker.Phase -Manual $manual -Release $marker.Release -Ran:$newRan }
                catch { Write-Warn "could not update the upgrade marker: $($_.Exception.Message). The one on disk is enough; going on." }
                $null = Set-ServicesStartByHandForReplace
                try { Restore-PreviousFiles -Root $Root -PrevDir $marker.PrevDir -Dirs $marker.Dirs }
                catch { throw "could not put the previous files back: $($_.Exception.Message) $(Get-RestoreSteps $Root $marker.PrevDir)" }
                $unrepaired = $false
                # the previous version is whole again: from here on both services count as to be started
                $wasRunning = @(foreach ($n in @($script:ApiService, $script:CollectorService)) { if (Get-ServiceStatusText $n) { $n } })
                Set-Result 'Interrupted' "the previous program files were put back from $($marker.PrevDir)"
                $t = Get-OldCollectorWarning $newRan; if ($t) { Write-Warn $t; Set-Result 'Old collector' $t }
                # start type first, then the marker: a cut between the two repeats this step
                $auto = Restore-ServicesStartAutomatic -Names $manual
                if ($auto) { Set-Result 'Start type' $auto }
                if ($auto -match 'COULD NOT') { Set-UpgradeMarker $Root $marker.PrevDir $marker.Dirs -Phase restored -Manual $manual -Release $marker.Release -Ran:$newRan }
                else { Clear-UpgradeMarker $Root }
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
        $dbPw = Read-DbPasswordFile $pwFile
        $state0 = Get-SchemaState -Psql $psql -Dsn $dsn -Password $dbPw
        $p = Get-DatabaseStateProblem $state0
        if (-not $p) { $p = Get-NewerDatabaseProblem $state0 (Join-Path $ReleaseDir 'db\migrations') }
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
    if (-not $WhatIfPreference) { Write-Warn 'If the power fails now, EMS will not start by itself: run upgrade.ps1 again.' }
    # never reuse a folder: it holds the files of an earlier run (same second, or a PC clock that was set back)
    $when = Get-Date
    do { $prevDir = Join-Path $Root "previous\$($when.ToString('yyyyMMdd-HHmmss'))"; $when = $when.AddSeconds(1) } while (Test-Path -LiteralPath $prevDir)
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
        # the marker first, then start by hand: a cut at any point leaves a record of what to set back
        $script:manual = @($manual) + @(foreach ($n in @($script:ApiService, $script:CollectorService)) { if ((Get-ServiceStartMode $n) -eq 'Automatic') { $n } }) | Select-Object -Unique
        Set-UpgradeMarker $Root $prevDir $replaceDirs -Phase files -Manual $manual -Release $releaseVersion -Ran:$newRan
        $script:markerSet = $true
        $null = Set-ServicesStartByHandForReplace   # half-copied files must not start with the PC (answer 65)
        foreach ($d in $replaceDirs) {
            Move-Folder (Join-Path $Root $d) (Join-Path $prevDir $d)
            $script:moved += $d
            # the new empty folder is locked before anything is copied into it
            New-LockedFolder -Path (Join-Path $Root $d) -Mode Program
        }
    } }
    if ($forward -and -not $WhatIfPreference) { $null = Set-ServicesStartByHandForReplace }
    Invoke-Act 'install the new program files' {
        Install-ReleaseFiles $ReleaseDir $Root -Force:$forward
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
        if (-not $forward) { $schemaBefore = $at }
        # the files are complete; the database is next
        Set-UpgradeMarker $Root $prevDir $replaceDirs $schemaBefore -Phase migrate -Manual $manual -Release $releaseVersion -Ran:$newRan -Tries 5
        $migrationStarted = $true
        $env:PGPASSWORD = $dbPw
        try { & (Join-Path $Root 'db\scripts\apply-migrations.ps1') -Dsn $dsn -Direction up } finally { Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue }
    }
    $dbPw = $null
    if (-not $WhatIfPreference) { Set-UpgradeMarker $Root $prevDir $replaceDirs $schemaBefore -Phase start -Manual $manual -Release $releaseVersion -Ran:$newRan -Tries 5 }
    Set-Result 'Migrate' 'ok'

    # ------------------------------------------------------------------- start
    Write-Head 'Start and check'
    if (-not $WhatIfPreference) {
        # The service registrations point at the same paths, so the services find the new files.
        Start-Service -Name $script:ApiService
        $okApi = Wait-HttpOk $healthUrl 90
        $okCol = $true
        if ($haveCollector) {
            $newRan = $true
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
    $results.Remove('Old collector')   # the new one runs again
    $auto = Restore-ServicesStartAutomatic   # answer 65
    if ($auto) { Set-Result 'Start type' $auto }
    if (-not $WhatIfPreference) {
        # only now, with the start type set, is there nothing left to remember
        if ($auto -match 'COULD NOT') { Set-UpgradeMarker $Root $prevDir $replaceDirs -Phase done -Manual $manual -Release $releaseVersion }
        else { Clear-UpgradeMarker $Root }
    }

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
        if ($unrepaired) {
            Set-Result 'Interrupted' "NOT repaired: this run started nothing. Fix the error above and run upgrade.ps1 again; do not start stopped services before that."
        }
        if ($moved.Count -eq 0 -and -not $forward -and -not $unrepaired -and -not $WhatIfPreference) {
            # nothing was replaced: set the start type back, then nothing is left to repair. Also when the marker write
            # itself failed: it can have left a complete .tmp that the next run would act on.
            $auto = Restore-ServicesStartAutomatic -Names $manual; if ($auto) { Set-Result 'Start type' $auto }
            if ($auto -notmatch 'COULD NOT') { Clear-UpgradeMarker $Root }
            # put the services back as they were (API first, then the collector)
            foreach ($n in $both) {
                if ($wasRunning -contains $n) {
                    if ($n -eq $script:CollectorService) { $t = Get-OldCollectorWarning $newRan; if ($t) { Write-Warn $t; Set-Result 'Old collector' $t } }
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
                # a full disk must not stop the way back: the marker already there is enough to repair from
                try { Set-UpgradeMarker $Root $prevDir $moved -Phase back -Manual $manual -Release $releaseVersion -Ran:$newRan }
                catch { Write-Warn "could not update the upgrade marker: $($_.Exception.Message). Going on." }
                Restore-PreviousFiles -Root $Root -PrevDir $prevDir -Dirs $moved
                $restored = $true
            } catch {
                $t = Get-OldCollectorWarning $newRan; if ($t) { Write-Warn $t; Set-Result 'Old collector' $t }
                Set-Result 'Rollback' "FAILED: $($_.Exception.Message). Now: $(& $state). $(Get-RestoreSteps $Root $prevDir)"
                # half-restored program files must not start with the PC (answer 65)
                foreach ($n in @($script:CollectorService, $script:ApiService)) { try { Stop-ServiceWait $n 90 } catch { Write-Warn "could not stop ${n}: $($_.Exception.Message)" } }
                Set-Result 'Start type' (Set-ServicesStartByHand)
            }
            if ($restored) {
                # the files are back: a service that does not start is its own fault, and the other one stays running
                $notStarted = @()
                $names = @($script:ApiService); if ($haveCollector) { $names += $script:CollectorService }
                $t = Get-OldCollectorWarning $newRan; if ($t) { Write-Warn $t; Set-Result 'Old collector' $t }
                foreach ($n in $names) { try { Start-Service -Name $n } catch { $notStarted += "$n ($($_.Exception.Message))" } }
                $ok = Wait-HttpOk $healthUrl 90
                $more = if ($notStarted.Count) { " COULD NOT start: $($notStarted -join ', '). The files are in place: fix that cause, then Start-Service <name>." } else { '' }
                Set-Result 'Rollback' "no database change: old program files restored (API healthy: $ok).$more Now: $(& $state)"
                $auto = Restore-ServicesStartAutomatic -Names $manual; if ($auto) { Set-Result 'Start type' $auto }
                if ($auto -match 'COULD NOT') { Set-UpgradeMarker $Root $prevDir $moved -Phase restored -Manual $manual -Release $releaseVersion -Ran:$newRan }
                else { Clear-UpgradeMarker $Root }
            }
        } elseif (($moved.Count -gt 0 -or $forward) -and -not $WhatIfPreference) {
            # the new files stay: they are the ones that match the database. This run says so itself, so a newer release
            # may take over (phase failed); after a power cut only the same one may.
            $kept = if ($prevDir) { $prevDir } else { $marker.PrevDir }
            $keptDirs = if ($moved.Count) { $moved } else { $marker.Dirs }
            try { Set-UpgradeMarker $Root $kept $keptDirs $schemaBefore -Phase failed -Manual $manual -Release $releaseVersion -Ran:$newRan }
            catch { Write-Warn "could not update the upgrade marker: $($_.Exception.Message)" }
            $installed = @($script:ApiService); if ($haveCollector) { $installed += $script:CollectorService }
            Set-Result 'Services' (Restore-ServicesAfterFailure -WasRunning $installed -FilesIntact $false -DatabaseIntact $false `
                -SchemaBefore $schemaBefore -SchemaAfter $after -BackupDir $(if ($dumped) { $BackupDir }) `
                -Start { param($n) Start-Service -Name $n } -Stop { param($n) Stop-ServiceWait $n 90 })
            Set-Result 'Old files' "kept in $kept"
        }
        $stopped = @(foreach ($n in $both) { if ($wasRunning -notcontains $n -and (Get-ServiceStatusText $n) -eq 'Stopped') { $n } })
        if ($stopped.Count -and -not $forward) { Set-Result 'Not running' "$($stopped -join ', ') (stopped before this run too). If an earlier run left them stopped, do not start them until that fault is fixed." }
    }
} finally {
    $env:PGHOSTADDR = $prevHostAddr; $env:PGSERVICE = $prevService
    $dbPw = $null
    if (-not $WhatIfPreference) { $t = Get-ManualStartNote $InstallRoot; if ($t) { $results['Start by hand'] = $t } }
    $t = Get-FutureDumpNote @($BackupDir, $CopyTo); if ($t) { $results['Future dumps'] = $t }
    Write-Head 'Summary'
    foreach ($k in $results.Keys) { Write-Host ('  {0,-16} {1}' -f $k, $results[$k]) }
    if ($WhatIfPreference) { Write-Host '  WhatIf: nothing was changed.' }
    if ($transcriptOn) { $null = Stop-Transcript; try { Set-AdminOwner $log } catch { Write-Warn "could not set the owner of the log: $($_.Exception.Message)" } }
}
if ($failed) { exit 1 }
exit 0
