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

  Passwords: the database administrator password and the password of the application database login are
  read from a file (-AdminPasswordFile, -DbPasswordFile: first line) or typed at a hidden prompt. They are never
  put on a command line, never printed, never written into the repo. The application password is stored once, in
  <InstallRoot>\secrets\db-password.txt (only SYSTEM and Administrators can read it); both services read it there.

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
.PARAMETER CollectorConfig
  A finished site.yaml for this site (meters). Copied to <InstallRoot>\config\site.yaml and checked with
  "collector.exe validate". Without it the collector files are installed but the collector service is not.
.PARAMETER ApiSettings
  Extra API settings as a hashtable, written to config\api.env, for example @{ API_PORT = '3001' }.
.PARAMETER SkipDatabase
  Do not touch the database (files and services only).
.PARAMETER SkipServices
  Do not register or start services (files, config and database only).
.PARAMETER NoStart
  Register the services but do not start them.
.PARAMETER RepairAcl
  Apply the folder permissions again everywhere.
.EXAMPLE
  .\install.ps1 -DbName ems_site -WhatIf
.EXAMPLE
  .\install.ps1 -DbName ems_site -AdminPasswordFile C:\secure\pgadmin.txt -DbPasswordFile C:\secure\emsapp.txt `
      -CollectorConfig C:\secure\site.yaml
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [string]$ReleaseDir,
    [string]$InstallRoot = (Join-Path $env:ProgramData 'QtecEMS'),
    [string]$PgHost = '127.0.0.1',
    [ValidateRange(1, 65535)][int]$PgPort = 5432,
    [Parameter(Mandatory = $true)][ValidatePattern('^[A-Za-z_][A-Za-z0-9_]{0,62}$')][string]$DbName,
    [ValidatePattern('^[A-Za-z_][A-Za-z0-9_]{0,62}$')][string]$DbUser = 'ems',
    [string]$AdminUser = 'postgres',
    [string]$AdminPasswordFile,
    [string]$DbPasswordFile,
    [string]$NodePath,
    [ValidateRange(1, 65535)][int]$ApiPort = 3000,
    [hashtable]$ApiSettings = @{},
    [string]$CollectorConfig,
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

function Set-Result([string]$Step, [string]$Text) { $results[$Step] = $Text }

try {
    if (-not $WhatIfPreference -and -not (Test-Elevated)) {
        Write-Host 'ERROR: run this in an elevated (Administrator) PowerShell. Use -WhatIf to preview without elevation.' -ForegroundColor Red
        exit 1
    }
    if (-not $ReleaseDir) { $ReleaseDir = Split-Path -Parent $PSScriptRoot }
    $ReleaseDir = (Resolve-Path -LiteralPath $ReleaseDir).Path
    $Root = [IO.Path]::GetFullPath($InstallRoot)
    $LogDir = Join-Path $Root 'logs'
    if (-not $WhatIfPreference) {
        $null = New-Item -ItemType Directory -Force -Path $LogDir
        $logFile = Join-Path $LogDir ("install-{0}.log" -f (Get-Date -Format 'yyyyMMdd-HHmmss'))
        $null = Start-Transcript -Path $logFile -Force; $transcriptOn = $true
    }
    Write-Host "Q-Tech EMS installer  (WhatIf=$WhatIfPreference)"
    Write-Host "Release: $ReleaseDir   Install root: $Root"

    # ------------------------------------------------------------ Prerequisites
    Write-Head 'Prerequisites'
    $info = Get-ReleaseInfo $ReleaseDir
    Write-Info "release version: $($info.version) (built $($info.built))"
    $bad = @(Test-ReleaseFolder $ReleaseDir)
    if ($bad.Count -gt 0) { throw ("release folder is incomplete or changed:`n    " + ($bad -join "`n    ")) }
    Write-Info 'release files present and match SHA256SUMS'

    if (-not $NodePath) {
        $c = Get-Command node -ErrorAction SilentlyContinue
        if ($c) { $NodePath = $c.Source }
    }
    if (-not $NodePath -or -not (Test-Path -LiteralPath $NodePath)) {
        throw 'node.exe (Node.js 22 or newer) not found. Install Node.js 22 LTS for all users, or pass -NodePath.'
    }
    $NodePath = (Resolve-Path -LiteralPath $NodePath).Path
    $nv = (Invoke-Native $NodePath @('--version')).Out
    if ($nv -notmatch '^v(\d+)\.' -or [int]$Matches[1] -lt 22) { throw "Node.js 22 or newer is needed, found: $nv" }
    Write-Info "node: $nv at $NodePath"
    Write-Info "PowerShell $($PSVersionTable.PSVersion)"

    $psql = $null
    if (-not $SkipDatabase -or -not $SkipServices) { $psql = Get-PsqlPath }
    if ($psql) { Write-Info "psql: $psql" }

    $apiSvc = Get-Service -Name $script:ApiService -ErrorAction SilentlyContinue
    if (-not $apiSvc -and -not $SkipServices) {
        $busy = Get-NetTCPConnection -LocalPort $ApiPort -State Listen -ErrorAction SilentlyContinue
        if ($busy) { throw "TCP port $ApiPort is already used by another program; choose another with -ApiPort" }
        Write-Info "API port $ApiPort is free"
    }
    if ($CollectorConfig -and -not (Test-Path -LiteralPath $CollectorConfig)) { throw "collector config not found: $CollectorConfig" }
    Set-Result 'Prerequisites' 'ok'

    # ------------------------------------------------------------------ Folders
    Write-Head 'Folders'
    foreach ($d in 'bin', 'api', 'web', 'db', 'templates', 'config', 'secrets', 'data', 'logs', 'previous') {
        $p = Join-Path $Root $d
        if (-not (Test-Path $p)) {
            Invoke-Act "create folder $p" { $null = New-Item -ItemType Directory -Force -Path $p }
            # lock a new folder at once, before anything is put in it
            if (-not $WhatIfPreference) { Set-InstallRootAcls $Root }
        }
    }
    if ($RepairAcl) { Set-InstallRootAcls $Root -Force }
    Set-Result 'Folders' 'ok'

    # ----------------------------------------------------------------- Database
    $secretFile = Join-Path $Root 'secrets\db-password.txt'
    if ($SkipDatabase) {
        Set-Result 'Database' 'skipped (-SkipDatabase)'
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

        # application password: given now, or already stored from an earlier run
        $haveStored = Test-Path -LiteralPath $secretFile
        if ($WhatIfPreference -and -not $DbPasswordFile -and -not $haveStored) {
            $dbPw = 'whatif-placeholder'   # -WhatIf does not ask for the application password
        } elseif ($DbPasswordFile -or -not $haveStored) {
            $dbPw = Read-SecretValue $DbPasswordFile "Password for the new database login '$DbUser' (hidden)"
        } else {
            $dbPw = Read-SecretValue $secretFile ''
            Write-Info "using the stored password of $DbUser (secrets\db-password.txt)"
        }

        $uq = ConvertTo-SqlIdent $DbUser
        $roleExists = (Invoke-PsqlSql @q -User $AdminUser -Db 'postgres' -Password $adminPw -Sql "SELECT 1 FROM pg_roles WHERE rolname=$(ConvertTo-SqlLiteral $DbUser);") -eq '1'
        if (-not $roleExists) {
            Invoke-Act "create login role $DbUser" {
                $null = Invoke-PsqlSql @q -User $AdminUser -Db 'postgres' -Password $adminPw -Hide @($dbPw) `
                    -Sql "CREATE ROLE $uq LOGIN PASSWORD $(ConvertTo-SqlLiteral $dbPw);"
            }
        } elseif ($DbPasswordFile -or -not $haveStored) {
            Invoke-Act "set the password of login role $DbUser" {
                $null = Invoke-PsqlSql @q -User $AdminUser -Db 'postgres' -Password $adminPw -Hide @($dbPw) `
                    -Sql "ALTER ROLE $uq PASSWORD $(ConvertTo-SqlLiteral $dbPw);"
            }
        } else { Write-Info "login role $DbUser exists" }

        # the NOLOGIN group role of the API (migration 0007 creates it if missing; docs/db-contract.md: deployment grants it to the API login)
        Invoke-Act 'ensure group role ems_app_rw exists and is granted to the login role' {
            $null = Invoke-PsqlSql @q -User $AdminUser -Db 'postgres' -Password $adminPw -Sql @"
DO `$`$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ems_app_rw') THEN CREATE ROLE ems_app_rw NOLOGIN; END IF;
END `$`$;
GRANT ems_app_rw TO $uq;
"@
        }

        $dbExists = (Invoke-PsqlSql @q -User $AdminUser -Db 'postgres' -Password $adminPw -Sql "SELECT 1 FROM pg_database WHERE datname=$(ConvertTo-SqlLiteral $DbName);") -eq '1'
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
        }

        # store the application password for the services (and later upgrades)
        if ($DbPasswordFile -or -not $haveStored) {
            Invoke-Act 'write secrets\db-password.txt (private ACL)' {
                Write-Utf8NoBom $secretFile ($dbPw + "`n")
                Set-InstallAcl $secretFile 'Private'
            }
        }
        $adminPw = $null

        # migrations
        $dsn = Get-DbUrl $DbUser $PgHost $PgPort $DbName
        $mig = Join-Path $ReleaseDir 'db\scripts\apply-migrations.ps1'
        if ($WhatIfPreference) {
            Write-Host "  [WHATIF] would: apply pending migrations from $ReleaseDir\db\migrations to $DbName (as $DbUser)" -ForegroundColor Yellow
        } else {
            Write-Info 'applying pending migrations (up)'
            $env:PGPASSWORD = $dbPw
            try { & $mig -Dsn $dsn -Direction up } finally { Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue }
        }
        Set-Result 'Database' 'ok'
    }

    # -------------------------------------------------------------------- Files
    Write-Head 'Files'
    $svcNames = @($script:CollectorService, $script:ApiService)
    $running = @($svcNames | Where-Object { $s = Get-Service -Name $_ -ErrorAction SilentlyContinue; $s -and $s.Status -ne 'Stopped' })
    foreach ($n in $running) {
        Invoke-Act "stop service $n (the API needs up to about 35 s to finish)" { Stop-ServiceWait $n 90 }
    }
    Install-ReleaseFiles $ReleaseDir $Root
    Set-InstallRootAcls $Root
    Set-Result 'Files' "release $($info.version)"

    # ------------------------------------------------------------------- Config
    Write-Head 'Config'
    $envFile = Join-Path $Root 'config\api.env'
    $settings = [ordered]@{
        DATABASE_URL = (Get-DbUrl $DbUser $PgHost $PgPort $DbName)
        API_PORT     = "$ApiPort"
        WEB_DIST     = (Join-Path $Root 'web')
    }
    foreach ($k in $ApiSettings.Keys) { $settings[$k] = "$($ApiSettings[$k])" }
    if (-not (Test-Path $envFile)) {
        Invoke-Act "write $envFile (no password in it)" {
            Write-Utf8NoBom $envFile (ConvertTo-EnvFileText $settings "Q-Tech EMS API settings (read by apihost). No password here: it is in secrets\db-password.txt.`nEdit and restart the service $($script:ApiService).")
            Set-InstallAcl $envFile 'Private'
        }
    } else {
        Write-Info "$envFile exists: kept (delete it and run again to regenerate)"
        $cur = Read-EnvFile $envFile
        if ($cur['DATABASE_URL'] -and $cur['DATABASE_URL'] -ne $settings['DATABASE_URL']) { Write-Warn "DATABASE_URL in api.env differs from the parameters of this run; api.env was not changed" }
    }
    $siteYaml = Join-Path $Root 'config\site.yaml'
    if ($CollectorConfig) {
        $src = (Resolve-Path -LiteralPath $CollectorConfig).Path
        if (-not (Test-Path $siteYaml) -or ((Get-FileHash $src).Hash -ne (Get-FileHash $siteYaml).Hash)) {
            Invoke-Act "copy the collector config to $siteYaml" { Copy-Item -LiteralPath $src -Destination $siteYaml -Force; Set-InstallAcl $siteYaml 'Private' }
        }
    }
    Set-Result 'Config' 'ok'

    # ----------------------------------------------------------------- Services
    if ($SkipServices) {
        Set-Result 'Services' 'skipped (-SkipServices)'
    } else {
        Write-Head 'Services'
        if (-not $WhatIfPreference -and -not (Test-Path $secretFile)) { throw "$secretFile is missing: run without -SkipDatabase first or create it" }
        $haveSite = (Test-Path $siteYaml) -or [bool]$CollectorConfig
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
                $okApi = Wait-HttpOk "http://127.0.0.1:$ApiPort/api/v1/health" 90
                Write-Info "API health: $(if ($okApi) { 'ok' } else { 'NOT OK (see logs\api.log)' })"
                if (-not $okApi) { throw "the API did not become healthy; see $Root\logs\api.log" }
                if (Get-Service -Name $script:CollectorService -ErrorAction SilentlyContinue) {
                    $okCol = Wait-HttpOk 'http://127.0.0.1:9108/healthz' 60
                    Write-Info "collector health: $(if ($okCol) { 'ok' } else { 'NOT OK (see logs\collector.log; meters or database may be offline)' })"
                }
            }
        }
        Set-Result 'Services' 'ok'
    }
} catch {
    Write-Host "  ERROR: $($_.Exception.Message)" -ForegroundColor Red
    $failed = $true
} finally {
    $adminPw = $null; $dbPw = $null
    Write-Head 'Summary'
    foreach ($k in $results.Keys) { Write-Host ('  {0,-14} {1}' -f $k, $results[$k]) }
    if ($failed) { Write-Host '  The install stopped on an error. Fix the cause and run the script again: it repairs, it does not duplicate.' -ForegroundColor Red }
    elseif ($WhatIfPreference) { Write-Host '  WhatIf: nothing was changed.' }
    else {
        Write-Host "  Install root : $Root"
        Write-Host "  Web + API    : http://127.0.0.1:$ApiPort/   (health: /api/v1/health)"
        Write-Host ('  Next         : create the first administrator:  & "{0}" users add <name> --role admin' -f (Join-Path $Root 'bin\ems-cli.ps1'))
        Write-Host '                 then follow docs\ops\install.md (backup task, meters, remote access).'
    }
    if ($logFile) { Write-Host "  Log          : $logFile" }
    if ($transcriptOn) { $null = Stop-Transcript }
}
if ($failed) { exit 1 }
exit 0
