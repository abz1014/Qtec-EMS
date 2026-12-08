<#
.SYNOPSIS
  Bring up the whole X3.Q QA stack for one pass: own DB, simulator, collector and API (ports 3230-3239).
.DESCRIPTION
  up.ps1 -Pass <N> [-StackDir <worktree>] [-Ref origin/main] [-DemoRunDir <dir>]
  Fails loudly at any step. Run state goes to <this checkout>\.x3q (git-ignored; checked first). The code under test is
  built from -StackDir, a detached worktree of -Ref. ems_demo is only READ with pg_dump; nothing in demo-run is run.
  The dump holds the owner's admin password hash, so it is deleted as soon as it is restored (also on failure).
  Passwords: the 5433 cluster password is read from the TESTDB.md file into this process only; the test users get
  generated passwords that are written to .x3q\users.local.json (locked to the current user) and never printed.
  Use pass 0 for a trial run. If ems_x3q_p<N> exists, run down.ps1 -Pass <N> -DropDb first.
#>
param(
    [Parameter(Mandatory = $true)][ValidateRange(0, 99)][int]$Pass,
    [string]$StackDir = 'D:\Qtec-EMS-wt\x3q-stack',
    [string]$Ref = 'origin/main',
    [string]$DemoRunDir = 'D:\Qtec-EMS-wt\demo-run',
    [int]$SmokeWaitSeconds = 90
)
. "$PSScriptRoot\common.ps1"
Set-ToolPath
$db = Get-DbName $Pass
$dbUrl = "postgres://$($script:PgUser)@$($script:PgHost):$($script:PgPort)/${db}?sslmode=disable"   # no password: libpq reads PGPASSWORD
$x = $script:X3q

# ---- 1. Guards -------------------------------------------------------------------------------------------------------
Write-Step "pass $Pass, database $db"
# '.x3q/' (trailing slash): the ignore rule is directory-only, so a bare '.x3q' does not match before the folder exists.
$null = Invoke-Native 'git' @('-C', $script:Repo, 'check-ignore', '-q', '.x3q/') -AllowFail
if ($script:NativeExit -ne 0) { throw ".x3q/ is not git-ignored in $($script:Repo); add it to .gitignore before running (nothing was written)" }
$busy = Get-BusyPorts
if ($busy.Count -gt 0) { throw "ports in use in the X3.Q block 3230-3239: $($busy -join ', '). Run down.ps1 or free them (nothing was written)" }
if ($Pass -lt 0 -or $db -notmatch '^ems_x3q_p\d+$') { throw "bad database name $db" }
if (-not (Test-PgReady)) {
    Write-Step 'cluster 5433 is not accepting connections; starting it as documented in TESTDB.md'
    $d = Join-Path $env:LOCALAPPDATA 'QtecEMS\pgtest5433'
    $null = Invoke-Native (Join-Path $script:PgBin 'pg_ctl.exe') @('-D', $d, '-l', (Join-Path $d 'pg.log'), '-w', '-t', '60', '-o', "-p $($script:PgPort) -c listen_addresses=127.0.0.1 -c shared_preload_libraries=timescaledb", 'start')
    if (-not (Test-PgReady)) { throw 'cluster 5433 failed to start (see pg.log)' }
}
Set-PgPassword

foreach ($d in @($x, "$x\bin", "$x\logs", "$x\seed", "$x\tmp")) { New-Item -ItemType Directory -Force -Path $d | Out-Null }
foreach ($n in @('sim', 'collector', 'api')) { Remove-Item -LiteralPath "$x\$n.pid" -ErrorAction SilentlyContinue }

# ---- 2. Worktree and builds ------------------------------------------------------------------------------------------
Write-Step "worktree $StackDir at $Ref"
$null = Invoke-Native 'git' @('-C', $script:Repo, 'fetch', 'origin')
if (-not (Test-Path -LiteralPath $StackDir)) {
    $null = Invoke-Native 'git' @('-C', $script:Repo, 'worktree', 'add', '--detach', $StackDir, $Ref)
} else {
    $null = Invoke-Native 'git' @('-C', $StackDir, 'checkout', '--detach', $Ref)
}
$sha = ((Invoke-Native 'git' @('-C', $StackDir, 'rev-parse', 'HEAD')) | Select-Object -First 1).Trim()
Set-Content -LiteralPath "$x\pass-$Pass.sha" -Value $sha -Encoding ascii
Write-Step "stack at $($sha.Substring(0, 9))"

Write-Step 'pnpm install --frozen-lockfile'
$null = Invoke-Native 'pnpm.cmd' @('install', '--frozen-lockfile') -Dir $StackDir
Write-Step 'pnpm -r build (includes the production web build)'
$null = Invoke-Native 'pnpm.cmd' @('-r', 'build') -Dir $StackDir
Write-Step 'go build collector and simulator (x3qsim.exe: the soak kills every emssim* process)'
$null = Invoke-Native 'go' @('build', '-o', "$x\bin\x3q-collector.exe", './cmd/collector') -Dir "$StackDir\edge\collector"
$null = Invoke-Native 'go' @('build', '-o', "$x\bin\x3qsim.exe", './cmd/emssim') -Dir "$StackDir\edge\collector"

# ---- 3. Database: dump (read-only) -> restore -> migrate -> assert ------------------------------------------------------
Write-Step 'read-only pg_dump of ems_demo'
$dsnBase = "postgres://$($script:PgUser)@$($script:PgHost):$($script:PgPort)"
$scripts = Join-Path $StackDir 'db\scripts'
Get-ChildItem -LiteralPath "$x\seed" -Filter 'ems_demo-*.dump*' -ErrorAction SilentlyContinue | Remove-Item -Force   # leftovers of a failed run
$dump = $null
try {
    $null = Invoke-Native 'powershell.exe' @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "$scripts\backup.ps1", '-Dsn', "$dsnBase/ems_demo", '-Dir', "$x\seed", '-PasswordFile', $script:PwFile)
    $dump = Get-ChildItem -LiteralPath "$x\seed" -Filter 'ems_demo-*.dump' | Sort-Object Name -Descending | Select-Object -First 1
    if (-not $dump) { throw 'backup produced no dump' }
    Write-Step "restore into $db (-SkipVersionCheck: the dump is at schema version 8)"
    $null = Invoke-Native 'powershell.exe' @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "$scripts\restore.ps1", '-Backup', $dump.FullName, '-AdminDsn', "$dsnBase/postgres", '-Target', $db, '-PasswordFile', $script:PwFile, '-SkipVersionCheck')
} finally {
    # The dump holds the owner's admin password hash: never keep it.
    Get-ChildItem -LiteralPath "$x\seed" -Filter 'ems_demo-*.dump*' -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
}
Write-Step 'dump deleted'
Set-PgPassword   # backup.ps1 / restore.ps1 run in child processes; keep the env explicit
Write-Step 'apply-migrations up'
$null = Invoke-Native 'powershell.exe' @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "$scripts\apply-migrations.ps1", '-Dsn', "$dsnBase/$db", '-Direction', 'up')
$ver = Get-PsqlScalar $db 'SELECT version::text || ''/'' || dirty::text FROM schema_migrations'
if ($ver -ne "$($script:ExpectedSchemaVersion)/false") { throw "schema_migrations is '$ver', expected '$($script:ExpectedSchemaVersion)/false' (bump ExpectedSchemaVersion in common.ps1 if main gained a migration)" }
Write-Step "schema version $ver"

# ---- 4. Seed, in the X3.Q DB only --------------------------------------------------------------------------------------
$cur = Get-PsqlScalar $db 'SELECT current_database()'
if ($cur -ne $db) { throw "connected to '$cur', expected '$db'; refusing to seed" }
$null = Invoke-Psql -Db $db -Extra @('-c', @"
DELETE FROM app.system_setting WHERE key = 'tariff_doc';
UPDATE app.library_item SET deleted_at = now() WHERE scope = 'private' AND kind IN ('alarm_view', 'trend') AND deleted_at IS NULL;
"@)
Write-Step 'tariff_doc removed, private alarm_view/trend items soft-deleted'
$env:DATABASE_URL = $dbUrl
$apiDir = Join-Path $StackDir 'apps\api'
$null = Invoke-Native 'node' @('dist/cli.js', 'settings', 'set', '--site', $script:SiteId, '--contract-mdi', '200') -Dir $apiDir
Write-Step 'contract MDI 200 kW'

# ---- 5. Simulator ------------------------------------------------------------------------------------------------------
foreach ($f in @('demosim-state.json', 'profiles.yaml')) {
    $src = Join-Path $DemoRunDir $f
    if (-not (Test-Path -LiteralPath $src)) { throw "missing $src" }
    Copy-Item -LiteralPath $src -Destination (Join-Path $x $(if ($f -eq 'demosim-state.json') { 'sim-state.json' } else { $f })) -Force
}
$prevPw = $env:PGPASSWORD; Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue; Remove-Item Env:\DATABASE_URL -ErrorAction SilentlyContinue
$sim = Start-Process -FilePath "$x\bin\x3qsim.exe" -WorkingDirectory $x -WindowStyle Hidden -PassThru `
    -RedirectStandardOutput "$x\logs\sim.out" -RedirectStandardError "$x\logs\sim.err" `
    -ArgumentList @('-listen', "127.0.0.1:$($script:SimPort)", '-units', '10,11,12,13', '-incomer', '10', '-control', "127.0.0.1:$($script:SimControlPort)", '-state', "$x\sim-state.json", '-profile-file', "$x\profiles.yaml")
$sim.Id | Set-Content -LiteralPath "$x\sim.pid" -Encoding ascii
$env:PGPASSWORD = $prevPw
$ok = $false
for ($i = 0; $i -lt 30 -and -not $ok; $i++) {
    Start-Sleep -Milliseconds 500
    if ($sim.HasExited) { throw "x3qsim exited (see $x\logs\sim.err)" }
    $ok = [bool](Get-NetTCPConnection -State Listen -LocalPort $script:SimControlPort -ErrorAction SilentlyContinue)
}
if (-not $ok) { throw 'simulator control port did not open' }
Write-Step "simulator pid $($sim.Id) (Modbus $($script:SimPort), control $($script:SimControlPort))"

# ---- 6. Collector (pm-01 is left out on purpose: the config sync retires it) --------------------------------------------
$fw = { param($p) $p -replace '\\', '/' }
$yaml = @"
# Generated by tools/qa/fullstack/up.ps1 from the demo-run site.demo.yaml layout. Pass $Pass. No secrets in this file.
site:
  id: $($script:SiteId)
  name: "Q-Tech Demo Plant"
  timezone: Asia/Karachi

database:
  host: $($script:PgHost)
  port: $($script:PgPort)
  name: $db
  user: $($script:PgUser)
  password_file: "$(& $fw $script:PwFile)"
  sslmode: disable

templates_dir: "$(& $fw "$StackDir\edge\collector\templates")"

buffer:
  path: "$(& $fw "$x\buffer.db")"

logging:
  level: info
  file: "$(& $fw "$x\logs\collector.log")"

connections:
  - id: sim-gw
    type: modbus_tcp
    host: 127.0.0.1
    port: $($script:SimPort)

devices:
  - {id: mtr-10, name: "Main Incomer",       connection: sim-gw, unit_id: 10, template: schneider_pm5500}
  - {id: mtr-11, name: "HVAC Plant",         connection: sim-gw, unit_id: 11, template: schneider_pm5500}
  - {id: mtr-12, name: "Production Line",    connection: sim-gw, unit_id: 12, template: schneider_pm5500}
  - {id: mtr-13, name: "Lighting & Office",  connection: sim-gw, unit_id: 13, template: schneider_pm5500}

health:
  listen: 127.0.0.1:$($script:CollectorPort)

polling:
  sample_interval: 5s
"@
[IO.File]::WriteAllText("$x\site.x3q.yaml", ($yaml -replace "`r`n", "`n"), (New-Object Text.UTF8Encoding($false)))
Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue
$col = Start-Process -FilePath "$x\bin\x3q-collector.exe" -ArgumentList @('run', '-config', "$x\site.x3q.yaml") -WorkingDirectory $x -WindowStyle Hidden -PassThru `
    -RedirectStandardOutput "$x\logs\collector.out" -RedirectStandardError "$x\logs\collector.err"
$col.Id | Set-Content -LiteralPath "$x\collector.pid" -Encoding ascii
$env:PGPASSWORD = $prevPw
$ok = $false
for ($i = 0; $i -lt 60 -and -not $ok; $i++) {
    Start-Sleep -Milliseconds 500
    if ($col.HasExited) { throw "collector exited (see $x\logs\collector.err)" }
    $ok = (Get-HttpStatus "http://127.0.0.1:$($script:CollectorPort)/healthz") -eq '200'
}
if (-not $ok) { throw 'collector /healthz did not return 200' }
Write-Step "collector pid $($col.Id) (health $($script:CollectorPort))"

# ---- run.json (down.ps1 and the node helpers read it) -----------------------------------------------------------------------
$run = [ordered]@{
    pass = $Pass; db = $db; sha = $sha; stackDir = $StackDir; baseUrl = "http://127.0.0.1:$($script:ApiPort)"
    startedAt = (Get-Date).ToString('o')
    ports = [ordered]@{ api = $script:ApiPort; collector = $script:CollectorPort; simModbus = $script:SimPort; simControl = $script:SimControlPort }
}
[IO.File]::WriteAllText($script:RunFile, ($run | ConvertTo-Json -Depth 5), (New-Object Text.UTF8Encoding($false)))

# ---- 7. Users (generated passwords, CLI only) -------------------------------------------------------------------------------
$env:DATABASE_URL = $dbUrl
$existing = @()
foreach ($line in (Invoke-Native 'node' @('dist/cli.js', 'users', 'list') -Dir $apiDir)) {
    $cols = $line -split "`t"
    if ($cols.Count -ge 2) { $existing += $cols[0] }   # column 1 is the username; compared exactly below
}
$creds = [ordered]@{}
foreach ($role in $script:Roles) {
    $name = "x3q-$role"
    $pw = New-Password
    $tmp = Join-Path "$x\tmp" ([IO.Path]::GetRandomFileName())
    try {
        [IO.File]::WriteAllText($tmp, $pw, (New-Object Text.ASCIIEncoding))
        $env:EMS_ADMIN_PASSWORD_FILE = $tmp
        $has = $existing | Where-Object { $_ -ceq $name }
        if ($has) {
            $null = Invoke-Native 'node' @('dist/cli.js', 'users', 'set-password', $name) -Dir $apiDir
        } else {
            $null = Invoke-Native 'node' @('dist/cli.js', 'users', 'add', $name, '--role', $role, '--display-name', "X3Q $role") -Dir $apiDir
        }
    } finally {
        Remove-Item Env:\EMS_ADMIN_PASSWORD_FILE -ErrorAction SilentlyContinue
        Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
    }
    $creds[$role] = [ordered]@{ username = $name; password = $pw }
}
$uf = Join-Path $x 'users.local.json'
Remove-LockedFile $uf
$doc = [ordered]@{ pass = $Pass; db = $db; baseUrl = $run.baseUrl; users = $creds }
[IO.File]::WriteAllText($uf, ($doc | ConvertTo-Json -Depth 5), (New-Object Text.UTF8Encoding($false)))
Lock-File $uf
Write-Step 'users x3q-viewer, x3q-operator, x3q-engineer, x3q-admin ready (credentials in .x3q\users.local.json)'

# ---- 8. API ------------------------------------------------------------------------------------------------------------------
$env:AUTH = 'on'
$env:API_HOST = '127.0.0.1'
$env:API_PORT = "$($script:ApiPort)"
$env:LIVE_URL = "http://127.0.0.1:$($script:CollectorPort)/live/stream"
$env:ONLINE_THRESHOLD_S = '20'
$env:WEB_DIST = Join-Path $StackDir 'apps\web\dist'
if (-not (Test-Path -LiteralPath (Join-Path $env:WEB_DIST 'index.html'))) { throw "web build missing: $($env:WEB_DIST)\index.html" }
try {
    $api = Start-Process -FilePath (Get-Command node).Source -ArgumentList @('dist/main.js') -WorkingDirectory $apiDir -WindowStyle Hidden -PassThru `
        -RedirectStandardOutput "$x\logs\api.out" -RedirectStandardError "$x\logs\api.err"
    $api.Id | Set-Content -LiteralPath "$x\api.pid" -Encoding ascii
} finally {
    foreach ($v in 'AUTH', 'API_HOST', 'API_PORT', 'LIVE_URL', 'ONLINE_THRESHOLD_S', 'WEB_DIST', 'DATABASE_URL') { Remove-Item "Env:\$v" -ErrorAction SilentlyContinue }
}
Write-Step "API pid $($api.Id) (port $($script:ApiPort), AUTH=on)"

# ---- 9. Smoke check ------------------------------------------------------------------------------------------------------------
$deadline = (Get-Date).AddSeconds($SmokeWaitSeconds)
do {
    if ($api.HasExited) { throw "API exited (see $x\logs\api.err)" }
    $quick = Test-Smoke -Pass $Pass -SkipLogin
    $bad = @($quick | Where-Object { -not $_.Ok })
    if ($bad.Count -eq 0) { break }
    Start-Sleep -Seconds 3
} while ((Get-Date) -lt $deadline)
$final = Test-Smoke -Pass $Pass
$final | ForEach-Object { Write-Host ("  {0,-4} {1,-40} {2}" -f $(if ($_.Ok) { 'OK' } else { 'FAIL' }), $_.Name, $_.Detail) }
if (@($final | Where-Object { -not $_.Ok }).Count -gt 0) { throw 'smoke check failed (stack left running; run down.ps1 to clean up)' }
Write-Step "stack is up: $($run.baseUrl)  (db $db, sha $($sha.Substring(0, 9)))"
