#Requires -Version 5.1
<#
.SYNOPSIS
  Upgrades an installed Q-Tech EMS to a new release folder: stop, back up, replace, migrate, start, check, and
  put the old program files back if the check fails. Plan item D-1, gap G4.
.DESCRIPTION
  Order (the collector keeps its readings in its local buffer while stopped, so nothing is lost):
    1. checks   elevated, release complete (SHA256SUMS), install present
    2. stop     collector, then API (the API needs up to about 35 s to finish a catch-up)
    3. backup   db\scripts\backup.ps1 (D-2) into -BackupDir; the upgrade stops if it fails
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
    [ValidateRange(1, 100000)][int]$KeepBackups = 14,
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
$healthUrl = 'http://127.0.0.1:3000/api/v1/health'
$apiPort = '3000'

function Set-Result([string]$Step, [string]$Text) { $results[$Step] = $Text }

function Restore-PreviousFiles {
    param([string]$Root)
    Write-Warn 'putting the previous program files back'
    foreach ($n in @($script:CollectorService, $script:ApiService)) { try { Stop-ServiceWait $n 90 } catch { Write-Warn "could not stop ${n}: $($_.Exception.Message)" } }
    foreach ($d in $moved) {
        $cur = Join-Path $Root $d; $old = Join-Path $prevDir $d
        if (Test-Path $cur) { Remove-Item -LiteralPath $cur -Recurse -Force }
        if (Test-Path $old) { Move-Item -LiteralPath $old -Destination $cur }
    }
    # the version record goes back with the files, or it would name the release that is not installed
    $vf = Join-Path $prevDir 'VERSION.json'
    if (Test-Path -LiteralPath $vf) { Copy-Item -LiteralPath $vf -Destination (Join-Path $Root 'VERSION.json') -Force }
}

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
    # the password is read when it is needed (not at all in -WhatIf)
    $dbPw = $null
    Set-Result 'Checks' 'ok'

    # -------------------------------------------------------------------- stop
    Write-Head 'Stop'
    foreach ($n in @($script:CollectorService, $script:ApiService)) {
        $sv = Get-Service -Name $n -ErrorAction SilentlyContinue
        if ($sv -and $sv.Status -ne 'Stopped') { $wasRunning += $n }
    }
    Stop-EmsServices
    Set-Result 'Stop' 'ok'

    # ------------------------------------------------------------------ backup
    Write-Head 'Backup'
    $backup = Join-Path $Root 'db\scripts\backup.ps1'
    if ($WhatIfPreference -and (Get-PathState $pwFile) -ne 'present') { $pwFile = '<secrets\db-password.txt>' }
    Invoke-Act "back up the database into $BackupDir (db\scripts\backup.ps1)" {
        $a = @{ Dsn = $dsn; Dir = $BackupDir; Keep = $KeepBackups; PasswordFile = $pwFile }
        if ($CopyTo) { $a.CopyTo = $CopyTo }
        & $backup @a
        if ($LASTEXITCODE -ne 0 -and $null -ne $LASTEXITCODE) { throw "backup.ps1 failed (exit $LASTEXITCODE)" }
    }
    Set-Result 'Backup' 'ok'

    # ----------------------------------------------------------------- replace
    Write-Head 'Replace'
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $prevDir = Join-Path $Root "previous\$stamp"
    # a release with a bundled Node.js (answer 156) replaces node\ too (the old copy goes to previous\ with the rest)
    $replaceDirs = @('bin', 'api', 'web', 'db')
    if ((Get-BundledNode $ReleaseDir) -and (Test-Path -LiteralPath (Join-Path $Root 'node'))) { $replaceDirs += 'node' }
    Invoke-Act "move the old $($replaceDirs -join ', ') folders to $prevDir" {
        New-LockedFolder -Path $prevDir -Mode Program
        Copy-Item -LiteralPath (Join-Path $Root 'VERSION.json') -Destination (Join-Path $prevDir 'VERSION.json') -Force
        foreach ($d in $replaceDirs) {
            Move-Item -LiteralPath (Join-Path $Root $d) -Destination (Join-Path $prevDir $d)
            $script:moved += $d
            # the new empty folder is locked before anything is copied into it
            New-LockedFolder -Path (Join-Path $Root $d) -Mode Program
        }
    }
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
    if (-not $WhatIfPreference) { $dbPw = (Get-Content -LiteralPath $pwFile -TotalCount 1).Trim() }
    if ($WhatIfPreference) {
        Write-Host '  [WHATIF] would: apply pending migrations (db\migrations of the new release)' -ForegroundColor Yellow
    } else {
        $psql = Get-PsqlPath
        $schemaBefore = Get-SchemaState -Psql $psql -Dsn $dsn -Password $dbPw
        if (-not $schemaBefore) { throw 'cannot read the schema version of the database; no migration was run' }
        $migrationStarted = $true
        $env:PGPASSWORD = $dbPw
        try { & (Join-Path $Root 'db\scripts\apply-migrations.ps1') -Dsn $dsn -Direction up } finally { Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue }
    }
    $dbPw = $null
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

    # ------------------------------------------------------------------- prune
    if (-not $WhatIfPreference) {
        $dirs = @(Get-ChildItem -LiteralPath (Join-Path $Root 'previous') -Directory | Sort-Object Name -Descending)
        for ($i = $KeepPrevious; $i -lt $dirs.Count -and $upgraded; $i++) {
            Write-Info "delete old previous\$($dirs[$i].Name)"
            try { Remove-Item -LiteralPath $dirs[$i].FullName -Recurse -Force } catch { Write-Warn "could not delete it: $($_.Exception.Message)" }
        }
    }
} catch {
    Write-Host "  ERROR: $($_.Exception.Message)" -ForegroundColor Red
    $failed = $true
    # answer H2
    $after = ''
    if ($migrationStarted) {
        $pwNow = if (Test-Path -LiteralPath $pwFile) { (Get-Content -LiteralPath $pwFile -TotalCount 1).Trim() } else { '' }
        $after = Get-SchemaState -Psql (Get-PsqlPath) -Dsn $dsn -Password $pwNow
        $pwNow = $null
    }
    $dbIntact = Test-DatabaseIntact $migrationStarted $schemaBefore $after
    if ($moved.Count -eq 0 -and $wasRunning.Count -gt 0 -and -not $WhatIfPreference) {
        # nothing was replaced: put the services back as they were (API first, then the collector)
        foreach ($n in @($script:ApiService, $script:CollectorService)) {
            if ($wasRunning -contains $n) {
                try { Start-Service -Name $n; Write-Info "restarted $n" } catch { Write-Warn "could not restart ${n}: $($_.Exception.Message)" }
            }
        }
        Set-Result 'Rollback' 'nothing was changed; the services that were running were started again'
    }
    if ($moved.Count -gt 0 -and -not $WhatIfPreference -and $dbIntact) {
        try {
            Restore-PreviousFiles $Root
            Start-Service -Name $script:ApiService
            if ($haveCollector) { Start-Service -Name $script:CollectorService }
            $ok = Wait-HttpOk $healthUrl 90
            Set-Result 'Rollback' "no database change: old program files restored and started (API healthy: $ok)"
        } catch {
            Set-Result 'Rollback' "FAILED: $($_.Exception.Message). Old files are in $prevDir"
        }
    } elseif ($moved.Count -gt 0 -and -not $WhatIfPreference) {
        # the new files stay: they are the ones that match the database
        $installed = @($script:ApiService); if ($haveCollector) { $installed += $script:CollectorService }
        Set-Result 'Services' (Restore-ServicesAfterFailure -WasRunning $installed -FilesIntact $false -DatabaseIntact $false `
            -SchemaBefore $schemaBefore -SchemaAfter $after -BackupDir $BackupDir `
            -Start { param($n) Start-Service -Name $n } -Stop { param($n) Stop-ServiceWait $n 90 })
        Set-Result 'Old files' "kept in $prevDir"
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
