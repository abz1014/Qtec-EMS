<#
.SYNOPSIS
  Test of apply-demo-migrations.ps1 against a throwaway database on the local 5433 test cluster (TESTDB.md).
.DESCRIPTION
  Creates ems_d4_test_<random> at schema version 8 (where the demo database is today) with a W5 demand row and four
  users, then runs the script the way the owner does:
    run A  refusals (wrong -ConfirmDb, DSN with a password in the userinfo or in a query parameter): nothing is written;
    run B  -SkipSmoke with no API running: backup file (checksum and pg_restore --list verified by the script),
           migration to the highest version, W5 row converted;
    run C  a throwaway API on a free port is started, then -SmokeOnly: the smoke passes (4 logins, one live demand rule);
    run D  a second full run is a no-op (second backup, same version, converter reports 0 converted and 0 merged,
           one live demand rule, smoke passes);
    run E  the smoke fails (non-zero exit) with 0 live demand rules and with 2.
  The final version is the highest migration of this checkout: 14 once 0014 lands, otherwise the highest on main (the
  output says which). Needs: pnpm -r build, the 5433 cluster running, the password file of TESTDB.md. Never touches
  ems_demo. The throwaway database, the API process and every temp file are removed at the end, also on failure.
  Run: powershell -NoProfile -ExecutionPolicy Bypass -File tools\demo\apply-demo-migrations.test.ps1
#>
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$apiDir = Join-Path $repo 'apps\api'
$pgBin = 'C:\Program Files\PostgreSQL\17\bin'
$pwFile = Join-Path $env:USERPROFILE '.qtech-ems\pgtest5433.txt'
$psExe = (Get-Command powershell.exe).Source
$script1 = Join-Path $PSScriptRoot 'apply-demo-migrations.ps1'
$db = 'ems_d4_test_' + ([guid]::NewGuid().ToString('N').Substring(0, 8))
if ($db -notmatch '^ems_d4_test_[0-9a-f]{8}$') { throw "bad test database name $db" }
$dsn = "postgres://postgres@127.0.0.1:5433/$db"
$work = Join-Path ([IO.Path]::GetTempPath()) "d4-test-$([guid]::NewGuid().ToString('N').Substring(0, 8))"
$envNames = @('PGPASSWORD', 'DATABASE_URL', 'EMS_ADMIN_PASSWORD_FILE', 'AUTH', 'API_HOST', 'API_PORT', 'ONLINE_THRESHOLD_S', 'WEATHER_ENABLED', 'LIVE_URL') +
    (@('VIEWER', 'OPERATOR', 'ENGINEER', 'ADMIN') | ForEach-Object { "EMS_SMOKE_${_}_USER"; "EMS_SMOKE_${_}_PASSWORD_FILE"; "EMS_SMOKE_${_}_PASSWORD" })
$saved = @{}
foreach ($n in $envNames) { $saved[$n] = [Environment]::GetEnvironmentVariable($n, 'Process') }
$api = $null
$failures = New-Object System.Collections.Generic.List[string]

function Assert-That([string]$Name, [bool]$Cond, [string]$Detail = '') {
    Write-Host ("  {0,-5} {1}{2}" -f $(if ($Cond) { 'PASS' } else { 'FAIL' }), $Name, $(if ($Detail) { " ($Detail)" } else { '' }))
    if (-not $Cond) { $failures.Add($Name) }
}
function Invoke-Quiet([string]$Exe, [string[]]$ArgList, [string]$Dir) {
    $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    try {
        if ($Dir) { Push-Location $Dir }
        $out = @(& $Exe @ArgList 2>&1); $rc = $LASTEXITCODE
    } finally { if ($Dir) { Pop-Location }; $ErrorActionPreference = $prev }
    $script:lastRc = $rc
    return , @($out | ForEach-Object { "$_" })
}
function Invoke-Sql([string]$Target, [string]$Sql) {
    $o = Invoke-Quiet (Join-Path $pgBin 'psql.exe') @('-X', '-q', '-At', '-h', '127.0.0.1', '-p', '5433', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-d', $Target, '-c', $Sql)
    if ($script:lastRc -ne 0) { throw "psql failed: $(($o | Select-Object -Last 3) -join ' | ')" }
    return (($o -join "`n").Trim())
}
# Runs the script under test in a child PowerShell; returns the output lines, sets $script:lastRc.
function Invoke-Demo([string[]]$Extra, [string]$DsnArg = $dsn) {
    $a = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $script1, '-Dsn', $DsnArg, '-BackupDir', $backupDir) + $Extra
    return , (Invoke-Quiet $psExe $a)
}
function Show([string[]]$Lines) { $Lines | ForEach-Object { Write-Host "    | $_" } }

try {
    if (-not (Test-Path -LiteralPath $pwFile)) { throw "password file not found: $pwFile (TESTDB.md)" }
    if (-not (Test-Path -LiteralPath (Join-Path $apiDir 'dist\cli.js'))) { throw 'run pnpm -r build first' }
    $env:PGPASSWORD = ((Get-Content -LiteralPath $pwFile -TotalCount 1) -as [string]).Trim()
    $null = Invoke-Quiet (Join-Path $pgBin 'pg_isready.exe') @('-h', '127.0.0.1', '-p', '5433')
    if ($script:lastRc -ne 0) { throw 'the 5433 test cluster is not running (see TESTDB.md)' }
    New-Item -ItemType Directory -Force -Path $work | Out-Null
    $backupDir = Join-Path $work 'backups'

    $want = (Get-ChildItem (Join-Path $repo 'db\migrations') -Filter '*.up.sql' | ForEach-Object { [int64]($_.Name -replace '_.*$', '') } | Measure-Object -Maximum).Maximum
    if ($want -ge 14) { Write-Host "Expected schema version: $want (0014 is on this checkout)" }
    else { Write-Host "NOTE: 0014 has not landed on this checkout; asserting the highest version here, $want, instead of 14." }

    Write-Host "Throwaway database $db at version 8"
    $null = Invoke-Sql 'postgres' "CREATE DATABASE $db"
    $o = Invoke-Quiet $psExe @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $repo 'db\scripts\apply-migrations.ps1'), '-Dsn', $dsn, '-Direction', 'up', '-Steps', '8')
    if ($script:lastRc -ne 0) { throw "migrating the test database to 8 failed: $(($o | Select-Object -Last 3) -join ' | ')" }
    Assert-That 'test database starts at version 8' ((Invoke-Sql $db 'SELECT version FROM schema_migrations') -eq '8')

    # A W5 demand row, the way the demo database holds it at version 8 (no name or doc column yet).
    $null = Invoke-Sql $db "INSERT INTO site (id, name) VALUES ('showcase', 'Q-Tech Demo Plant') ON CONFLICT DO NOTHING"
    $null = Invoke-Sql $db "INSERT INTO app.alarm_rule (id, site_id, kind, scope_node_id, enabled, priority, params, raise_delay_s, clear_delay_s) VALUES (gen_random_uuid(), 'showcase', 'demand_mdi', '', true, 'high', jsonb_build_object('pct', 85), 5, 10)"
    Assert-That 'W5 demand row seeded' ((Invoke-Sql $db "SELECT count(*) FROM app.alarm_rule WHERE kind = 'demand_mdi'") -eq '1')
    # The real demo always has this marker next to its W5 row (it was seeded long ago), so the test sets it too. Without it
    # the API seed adds a second, document demand rule next to the W5 row (a gap fixed separately in PR #237, not a risk for
    # ems_demo); the smoke would then rightly see 2 demand rules.
    $null = Invoke-Sql $db "INSERT INTO app.site_setting (site_id, key, value) VALUES ('showcase', 'alarm_rules_seeded', jsonb_build_object('v', true))"

    # One user per role through the CLI (generated passwords, files only, removed in finally).
    $env:DATABASE_URL = "${dsn}?sslmode=disable"
    foreach ($role in @('viewer', 'operator', 'engineer', 'admin')) {
        $R = $role.ToUpperInvariant()
        $pf = Join-Path $work "$role.pw"
        $pw = -join ((48..57) + (65..90) + (97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
        [IO.File]::WriteAllText($pf, "Aa1-$pw", (New-Object Text.ASCIIEncoding))
        $env:EMS_ADMIN_PASSWORD_FILE = $pf
        $o = Invoke-Quiet 'node' @('dist/cli.js', 'users', 'add', "d4-$role", '--role', $role, '--display-name', "D4 $role") $apiDir
        if ($script:lastRc -ne 0) { throw "users add $role failed: $(($o | Select-Object -Last 3) -join ' | ')" }
        Set-Item -Path "Env:EMS_SMOKE_${R}_USER" -Value "d4-$role"
        Set-Item -Path "Env:EMS_SMOKE_${R}_PASSWORD_FILE" -Value $pf
    }
    Remove-Item Env:\EMS_ADMIN_PASSWORD_FILE -ErrorAction SilentlyContinue
    Remove-Item Env:\DATABASE_URL -ErrorAction SilentlyContinue

    # Free port, not the QA block and not the demo port.
    $l = New-Object Net.Sockets.TcpListener([Net.IPAddress]::Loopback, 0); $l.Start(); $port = $l.LocalEndpoint.Port; $l.Stop()
    if ($port -eq 5213 -or ($port -ge 3230 -and $port -le 3239)) { throw "unlucky port $port, run again" }
    $apiUrl = "http://127.0.0.1:$port"

    Write-Host 'Run A: refusals'
    $o = Invoke-Demo @('-ConfirmDb', 'ems_other', '-SkipSmoke')
    Assert-That 'a wrong -ConfirmDb is refused' ($script:lastRc -ne 0 -and ($o -join "`n") -match 'does not match')
    $o = Invoke-Demo @('-ConfirmDb', 'x', '-SkipSmoke') 'postgres://postgres:secret@127.0.0.1:5433/x'
    Assert-That 'a DSN with a password is refused' ($script:lastRc -ne 0 -and ($o -join "`n") -match 'contains a password')
    $o = Invoke-Demo @('-ConfirmDb', 'x', '-SkipSmoke') 'postgres://postgres@127.0.0.1:5433/x?sslmode=disable&password=secret'
    Assert-That 'a DSN with a password query parameter is refused' ($script:lastRc -ne 0 -and ($o -join "`n") -match 'contains a password' -and -not (($o -join "`n") -match 'secret'))
    Assert-That 'the refusals wrote nothing' ((-not (Test-Path -LiteralPath $backupDir)) -and ((Invoke-Sql $db 'SELECT version FROM schema_migrations') -eq '8'))

    Write-Host "Run B: -SkipSmoke from version 8 (the API is stopped)"
    $o = Invoke-Demo @('-ConfirmDb', $db, '-SkipSmoke')
    $rc = $script:lastRc; Show $o
    $dumps = @(Get-ChildItem -LiteralPath $backupDir -Filter "$db-*.dump" -ErrorAction SilentlyContinue)
    Assert-That 'the script exits 0' ($rc -eq 0)
    Assert-That 'the backup file exists with its checksum' ($dumps.Count -eq 1 -and $dumps[0].Length -gt 0 -and (Test-Path -LiteralPath "$($dumps[0].FullName).sha256")) "$($dumps.Count) file(s)"
    Assert-That 'the backup was verified before migrating' (($o -join "`n") -match 'sha256 matches' -and ($o -join "`n") -match 'pg_restore --list reads the dump')
    Assert-That "the schema version is $want" ((Invoke-Sql $db 'SELECT version::text || ''/'' || dirty::text FROM schema_migrations') -eq "$want/false")
    Assert-That 'the W5 rule is converted' ((Invoke-Sql $db "SELECT count(*) FROM app.alarm_rule WHERE kind = 'demand_mdi' AND doc IS NULL AND deleted_at IS NULL") -eq '0' -and (Invoke-Sql $db "SELECT count(*) FROM app.alarm_rule WHERE kind = 'demand_mdi' AND doc IS NOT NULL AND deleted_at IS NULL") -eq '1' -and (Invoke-Sql $db "SELECT count(*) FROM app.alarm_rule_w5_backup WHERE action = 'converted'") -eq '1')
    Assert-That 'no password in the output' (-not (($o -join "`n") -match 'Aa1-'))
    Assert-That 'the caller PGPASSWORD is untouched' ($env:PGPASSWORD -ne '')

    # The new build starts only now, on the migrated schema.
    $env:DATABASE_URL = "${dsn}?sslmode=disable"
    $env:AUTH = 'on'; $env:API_HOST = '127.0.0.1'; $env:API_PORT = "$port"; $env:ONLINE_THRESHOLD_S = '20'; $env:WEATHER_ENABLED = '0'
    $env:LIVE_URL = 'http://127.0.0.1:1/live/stream'
    $api = Start-Process -FilePath (Get-Command node).Source -ArgumentList @('dist/main.js') -WorkingDirectory $apiDir -WindowStyle Hidden -PassThru `
        -RedirectStandardOutput (Join-Path $work 'api.out') -RedirectStandardError (Join-Path $work 'api.err')
    $up = $false
    for ($i = 0; $i -lt 60 -and -not $up; $i++) {
        Start-Sleep -Milliseconds 500
        if ($api.HasExited) { throw "the test API exited: $((Get-Content -LiteralPath (Join-Path $work 'api.err') -Tail 5) -join ' | ')" }
        try { $up = (Invoke-WebRequest -Uri "$apiUrl/api/v1/health" -UseBasicParsing -TimeoutSec 2).StatusCode -eq 200 } catch { $up = $false }
    }
    if (-not $up) { throw 'the test API did not answer /health' }
    Remove-Item Env:\DATABASE_URL -ErrorAction SilentlyContinue

    Write-Host 'Run C: -SmokeOnly'
    $o = Invoke-Demo @('-ConfirmDb', $db, '-SmokeOnly', '-ApiUrl', $apiUrl)
    $rc = $script:lastRc; Show $o
    Assert-That 'the smoke check passed (exit 0)' ($rc -eq 0)
    Assert-That 'the limiter check is reported' (($o -join "`n") -match 'loginLimiter')
    Assert-That '-SmokeOnly took no backup' (@(Get-ChildItem -LiteralPath $backupDir -Filter "$db-*.dump").Count -eq 1)

    Write-Host 'Run D: a second full run is a no-op'
    Start-Sleep -Seconds 2   # the dump name carries the second
    $o = Invoke-Demo @('-ConfirmDb', $db, '-ApiUrl', $apiUrl)
    $rc = $script:lastRc; Show $o
    Assert-That 'the second run exits 0' ($rc -eq 0)
    Assert-That 'the second run took a second backup' (@(Get-ChildItem -LiteralPath $backupDir -Filter "$db-*.dump").Count -eq 2)
    Assert-That 'the converter did nothing' (($o -join "`n") -match '0 converted, 0 merged, 0 site\(s\) failed')
    Assert-That 'still one live demand rule, same version' ((Invoke-Sql $db "SELECT count(*) FROM app.alarm_rule WHERE kind = 'demand_mdi' AND deleted_at IS NULL") -eq '1' -and (Invoke-Sql $db 'SELECT version FROM schema_migrations') -eq "$want")

    Write-Host 'Run E: the smoke check must fail with 0 and with 2 live demand rules'
    $null = Invoke-Sql $db "UPDATE app.alarm_rule SET deleted_at = now() WHERE kind = 'demand_mdi' AND deleted_at IS NULL"
    $o = Invoke-Demo @('-ConfirmDb', $db, '-SmokeOnly', '-ApiUrl', $apiUrl)
    Assert-That 'the smoke fails with 0 demand rules' ($script:lastRc -ne 0 -and ($o -join "`n") -match 'FAIL\s+one demand rule in /setup/alarms')
    $null = Invoke-Sql $db "UPDATE app.alarm_rule SET deleted_at = NULL WHERE kind = 'demand_mdi'"
    $null = Invoke-Sql $db "CREATE TEMP TABLE t AS SELECT * FROM app.alarm_rule WHERE kind = 'demand_mdi' AND deleted_at IS NULL; UPDATE t SET id = gen_random_uuid(), scope_node_id = 'dup'; INSERT INTO app.alarm_rule SELECT * FROM t"
    Assert-That 'two live demand rules seeded' ((Invoke-Sql $db "SELECT count(*) FROM app.alarm_rule WHERE kind = 'demand_mdi' AND deleted_at IS NULL") -eq '2')
    $o = Invoke-Demo @('-ConfirmDb', $db, '-SmokeOnly', '-ApiUrl', $apiUrl)
    Assert-That 'the smoke fails with 2 demand rules' ($script:lastRc -ne 0 -and ($o -join "`n") -match 'FAIL\s+one demand rule in /setup/alarms')
} catch {
    Write-Host "ERROR: $($_.Exception.Message)"
    $failures.Add("error: $($_.Exception.Message)")
} finally {
    if ($api -and -not $api.HasExited) { Stop-Process -Id $api.Id -Force -ErrorAction SilentlyContinue }
    try {
        if ($db -match '^ems_d4_test_[0-9a-f]{8}$' -and $env:PGPASSWORD) {
            $null = Invoke-Quiet (Join-Path $pgBin 'psql.exe') @('-X', '-q', '-At', '-h', '127.0.0.1', '-p', '5433', '-U', 'postgres', '-d', 'postgres', '-c', "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '$db'")
            $null = Invoke-Quiet (Join-Path $pgBin 'psql.exe') @('-X', '-q', '-At', '-h', '127.0.0.1', '-p', '5433', '-U', 'postgres', '-d', 'postgres', '-c', "DROP DATABASE IF EXISTS $db")
        }
    } catch { Write-Host "cleanup: could not drop $db" }
    if (Test-Path -LiteralPath $work) { Remove-Item -Recurse -Force -LiteralPath $work -ErrorAction SilentlyContinue }
    foreach ($n in $envNames) { [Environment]::SetEnvironmentVariable($n, $saved[$n], 'Process') }
}
if ($failures.Count -gt 0) { Write-Host "FAILED: $($failures -join '; ')"; exit 1 }
Write-Host 'ALL PASSED'
exit 0
