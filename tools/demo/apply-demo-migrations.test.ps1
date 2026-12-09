<#
.SYNOPSIS
  Test of apply-demo-migrations.ps1 against a throwaway database on the local 5433 test cluster (TESTDB.md).
.DESCRIPTION
  Creates ems_d4_test_<random> at schema version 12 with a W5 demand row, four users, starts a
  throwaway API on a free port against it, runs apply-demo-migrations.ps1 (with -ConfirmDb) and checks:
    1. the backup file exists;
    2. the schema version is the highest migration of this checkout (14 once 0014 lands, otherwise the highest on
       main; the output says which);
    3. the W5 demand rule is converted (it is now a rule document);
    4. the smoke check passes (the script exits 0, which needs every login and the single demand rule).
  Also checks that the script refuses a wrong -ConfirmDb and a DSN with a password, before it writes anything.
  Needs: pnpm -r build, the 5433 cluster running, and the password file of TESTDB.md. Never touches ems_demo.
  The throwaway database, the API process and every temp file are removed at the end, also on failure.
  Run: powershell -NoProfile -ExecutionPolicy Bypass -File tools\demo\apply-demo-migrations.test.ps1
#>
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$apiDir = Join-Path $repo 'apps\api'
$pgBin = 'C:\Program Files\PostgreSQL\17\bin'
$pwFile = Join-Path $env:USERPROFILE '.qtech-ems\pgtest5433.txt'
$psExe = (Get-Command powershell.exe).Source
$db = 'ems_d4_test_' + ([guid]::NewGuid().ToString('N').Substring(0, 8))
if ($db -notmatch '^ems_d4_test_[0-9a-f]{8}$') { throw "bad test database name $db" }
$dsnAdmin = 'postgres://postgres@127.0.0.1:5433/postgres'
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

    Write-Host "Throwaway database $db at version 12"
    $null = Invoke-Sql 'postgres' "CREATE DATABASE $db"
    $o = Invoke-Quiet $psExe @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $repo 'db\scripts\apply-migrations.ps1'), '-Dsn', $dsn, '-Direction', 'up', '-Steps', '12')
    if ($script:lastRc -ne 0) { throw "migrating the test database to 12 failed: $(($o | Select-Object -Last 3) -join ' | ')" }
    Assert-That 'test database is at version 12' ((Invoke-Sql $db 'SELECT version FROM schema_migrations') -eq '12')

    # A W5 demand row (doc NULL), the way a pre-Wave-4 demo database holds it.
    $null = Invoke-Sql $db "INSERT INTO site (id, name) VALUES ('showcase', 'Q-Tech Demo Plant') ON CONFLICT DO NOTHING"
    $null = Invoke-Sql $db "INSERT INTO app.alarm_rule (id, site_id, kind, scope_node_id, enabled, priority, params, raise_delay_s, clear_delay_s) VALUES (gen_random_uuid(), 'showcase', 'demand_mdi', '', true, 'high', jsonb_build_object('pct', 85), 5, 10)"
    Assert-That 'W5 demand row seeded' ((Invoke-Sql $db "SELECT count(*) FROM app.alarm_rule WHERE kind = 'demand_mdi' AND doc IS NULL") -eq '1')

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

    # Throwaway API on a free port (not the QA block, not the demo port), started while the schema is still at 12,
    # as the demo API is during the owner's run.
    $l = New-Object Net.Sockets.TcpListener([Net.IPAddress]::Loopback, 0); $l.Start(); $port = $l.LocalEndpoint.Port; $l.Stop()
    if ($port -eq 5213 -or ($port -ge 3230 -and $port -le 3239)) { throw "unlucky port $port, run again" }
    $env:AUTH = 'on'; $env:API_HOST = '127.0.0.1'; $env:API_PORT = "$port"; $env:ONLINE_THRESHOLD_S = '20'; $env:WEATHER_ENABLED = '0'
    $env:LIVE_URL = 'http://127.0.0.1:1/live/stream'
    $api = Start-Process -FilePath (Get-Command node).Source -ArgumentList @('dist/main.js') -WorkingDirectory $apiDir -WindowStyle Hidden -PassThru `
        -RedirectStandardOutput (Join-Path $work 'api.out') -RedirectStandardError (Join-Path $work 'api.err')
    $up = $false
    for ($i = 0; $i -lt 60 -and -not $up; $i++) {
        Start-Sleep -Milliseconds 500
        if ($api.HasExited) { throw "the test API exited: $((Get-Content -LiteralPath (Join-Path $work 'api.err') -Tail 5) -join ' | ')" }
        try { $up = (Invoke-WebRequest -Uri "http://127.0.0.1:$port/api/v1/health" -UseBasicParsing -TimeoutSec 2).StatusCode -eq 200 } catch { $up = $false }
    }
    if (-not $up) { throw 'the test API did not answer /health' }

    # Refusals come first and write nothing.
    Write-Host 'Run 1: refusals'
    $o = Invoke-Quiet $psExe @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $PSScriptRoot 'apply-demo-migrations.ps1'), '-Dsn', $dsn, '-BackupDir', $backupDir, '-ApiUrl', "http://127.0.0.1:$port", '-ConfirmDb', 'ems_other')
    Assert-That 'a wrong -ConfirmDb is refused' ($script:lastRc -ne 0 -and ($o -join "`n") -match 'does not match')
    $o = Invoke-Quiet $psExe @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $PSScriptRoot 'apply-demo-migrations.ps1'), '-Dsn', 'postgres://postgres:secret@127.0.0.1:5433/x', '-BackupDir', $backupDir, '-ApiUrl', "http://127.0.0.1:$port", '-ConfirmDb', 'x')
    Assert-That 'a DSN with a password is refused' ($script:lastRc -ne 0 -and ($o -join "`n") -match 'contains a password')
    Assert-That 'the refusals wrote nothing' ((-not (Test-Path -LiteralPath $backupDir)) -and ((Invoke-Sql $db 'SELECT version FROM schema_migrations') -eq '12'))

    Write-Host 'Run 2: the real run'
    $o = Invoke-Quiet $psExe @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $PSScriptRoot 'apply-demo-migrations.ps1'), '-Dsn', $dsn, '-BackupDir', $backupDir, '-ApiUrl', "http://127.0.0.1:$port", '-ConfirmDb', $db)
    $rc = $script:lastRc
    $o | ForEach-Object { Write-Host "    | $_" }
    $dumps = @(Get-ChildItem -LiteralPath $backupDir -Filter "$db-*.dump" -ErrorAction SilentlyContinue)
    Assert-That 'the backup file exists' ($dumps.Count -eq 1 -and $dumps[0].Length -gt 0) "$($dumps.Count) file(s)"
    Assert-That "the schema version is $want" ((Invoke-Sql $db 'SELECT version::text || ''/'' || dirty::text FROM schema_migrations') -eq "$want/false")
    $act = Invoke-Sql $db "SELECT coalesce(string_agg(action, ','), '') FROM app.alarm_rule_w5_backup"
    Assert-That 'the W5 rule is converted' ((Invoke-Sql $db "SELECT count(*) FROM app.alarm_rule WHERE kind = 'demand_mdi' AND doc IS NULL AND deleted_at IS NULL") -eq '0' -and (Invoke-Sql $db "SELECT count(*) FROM app.alarm_rule WHERE kind = 'demand_mdi' AND doc IS NOT NULL AND deleted_at IS NULL") -eq '1' -and $act -match '^(converted|merged)$') "backup action: $act"
    Assert-That 'the smoke check passed (exit 0)' ($rc -eq 0)
    Assert-That 'the output says the limiter check was skipped or passed' (($o -join "`n") -match 'loginLimiter')
    Assert-That 'no password in the output' (-not (($o -join "`n") -match 'Aa1-'))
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
