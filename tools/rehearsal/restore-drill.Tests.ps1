# Tests for restore-drill.ps1 (Pester 3). No database is used: a stand-in psql.ps1 and stand-in restore scripts play
# the server. Run:  Invoke-Pester tools\rehearsal\restore-drill.Tests.ps1
$drill = Join-Path $PSScriptRoot 'restore-drill.ps1'
$base = Join-Path $env:TEMP ("e2-drill-{0}" -f [guid]::NewGuid())
$fake = Join-Path $base 'fake'
$null = New-Item -ItemType Directory -Force -Path $fake
$dump = Join-Path $base 'ems.dump'
Set-Content -LiteralPath $dump -Value 'x'

# "the server": the file db exists while the scratch database exists; drops are logged
Set-Content -LiteralPath (Join-Path $fake 'psql.ps1') -Value @'
$sql = "$args"
$db = Join-Path $env:E2_STATE 'db'
Add-Content -LiteralPath (Join-Path $env:E2_STATE 'seen') -Value "psql hostaddr=[$env:PGHOSTADDR] service=[$env:PGSERVICE]"
if ($env:E2_PASS) {   # the answers of a copy the EMS could run on
    if ($sql -match 'restore-facts') { 'sum energy_1d = 1'; exit 0 }
    if ($sql -match 'FROM pg_roles') { '1'; exit 0 }
    if ($sql -match 'pg_get_userbyid\(o\)') { '0'; exit 0 }
    if ($sql -match 'owner::text') { '1000 policy ems'; exit 0 }
}
if ($sql -match 'DROP DATABASE') { Add-Content -LiteralPath (Join-Path $env:E2_STATE 'dropped') -Value 'x'; Remove-Item -LiteralPath $db }
elseif ($sql -match 'FROM pg_database' -and (Test-Path -LiteralPath $db)) { '1' }
elseif ($sql -match 'pg_get_constraintdef') {
    'constraint public.counter_reading pk PRIMARY KEY (tag_id, time)'
    if (-not ($env:E2_COPY -eq 'lost' -and $sql -match '/ems_drill')) { 'trigger public.counter_reading note_late enabled=O' }
}
exit 0
'@
Set-Content -LiteralPath (Join-Path $fake 'restore.ps1') -Value @'
param($Backup, $AdminDsn, $Target, $AppUser)
Set-Content -LiteralPath (Join-Path $env:E2_STATE 'restore-login') -Value "login=$AppUser"
Add-Content -LiteralPath (Join-Path $env:E2_STATE 'seen') -Value "restore hostaddr=[$env:PGHOSTADDR] service=[$env:PGSERVICE]"
$db = Join-Path $env:E2_STATE 'db'
Set-Content -LiteralPath $db -Value 'x'   # the database exists from here on, whoever made it
switch ($env:E2_MODE) {
    'taken-before-restore' { throw "database $Target already exists (use -Force to drop and recreate)" }
    'taken-at-create' { Write-Host "[restore] creating $Target on x"; throw "psql failed (1): CREATE DATABASE `"$Target`"" }
    'failed-before-create' { throw 'CHECKSUM MISMATCH for x' }
    'failed-after-create' { Write-Host "[restore] creating $Target on x"; throw 'pg_restore reported unexpected errors (exit 1)' }
}
'@
Set-Content -LiteralPath (Join-Path $fake 'verify-restore.ps1') -Value @'
Add-Content -LiteralPath (Join-Path $env:E2_STATE 'seen') -Value "verify hostaddr=[$env:PGHOSTADDR] service=[$env:PGSERVICE]"
'@

function Invoke-Drill([string]$mode, [string[]]$extra, [string]$source = 'postgres://postgres@127.0.0.1:1/ems',
    [string]$admin = 'postgres://postgres@127.0.0.1:1/postgres') {
    $state = Join-Path $base ([guid]::NewGuid()); $null = New-Item -ItemType Directory -Path $state
    $oldPath = $env:PATH; $env:PATH = "$fake;$oldPath"; $env:E2_STATE = $state; $env:E2_MODE = $mode
    try {
        $out = @(& powershell -NoProfile -ExecutionPolicy Bypass -File $drill -Backup $dump -SourceDsn $source -AdminDsn $admin -ScriptsDir $fake @extra)
        $code = $LASTEXITCODE
    } finally { $env:PATH = $oldPath; Remove-Item Env:\E2_STATE, Env:\E2_MODE -ErrorAction SilentlyContinue }
    New-Object psobject -Property @{ Code = $code; Text = ($out -join ' '); Dropped = (Test-Path -LiteralPath (Join-Path $state 'dropped'))
        Login = [string](Get-Content -LiteralPath (Join-Path $state 'restore-login') -ErrorAction SilentlyContinue) }
}

Describe 'the drill deletes only a database that this run made' {
    foreach ($mode in 'taken-before-restore', 'taken-at-create', 'failed-before-create') {
        It "leaves the database alone when the restore did not make it ($mode)" {
            $r = Invoke-Drill $mode @('-RemoveDrillDatabase')
            $r.Code | Should Be 1
            $r.Dropped | Should Be $false
        }
    }
    It 'deletes its own half-restored database' {
        $r = Invoke-Drill 'failed-after-create' @('-RemoveDrillDatabase')
        $r.Code | Should Be 1
        $r.Dropped | Should Be $true
    }
}

Describe 'names and addresses that are refused before anything happens' {
    function Test-Refused($r) { $r.Code | Should Be 1; $r.Text | Should Match 'REFUSED' }
    It 'a name PostgreSQL would cut off at 63 characters' { Test-Refused (Invoke-Drill '' @('-Target', ('a' * 64))) }
    It 'a name with capital letters' { Test-Refused (Invoke-Drill '' @('-Target', 'Ems_Drill')) }
    It 'a name starting with a digit' { Test-Refused (Invoke-Drill '' @('-Target', '1drill')) }
    It 'the source database as the target' { Test-Refused (Invoke-Drill '' @('-Target', 'ems')) }
    It 'a database name hidden in the admin address' {
        Test-Refused (Invoke-Drill '' @() -admin 'postgres://postgres@127.0.0.1:1/postgres?dbname=live')
    }
    It 'a database name hidden in the source address' {
        Test-Refused (Invoke-Drill '' @() -source 'postgres://postgres@127.0.0.1:1/ems?sslmode=disable&dbname=live')
    }
    It 'a source address without a database name' { Test-Refused (Invoke-Drill '' @() -source 'postgres://postgres@127.0.0.1:1') }
    It 'a password with a slash in it, without showing it' {
        $r = Invoke-Drill '' @() -admin 'postgres://postgres:Zq7/Wx9@127.0.0.1:1/postgres'
        Test-Refused $r
        $r.Text | Should Not Match 'Zq7|Wx9'
    }
    It 'sslmode stays allowed' {
        (Invoke-Drill 'failed-before-create' @() -admin 'postgres://postgres@127.0.0.1:1/postgres?sslmode=disable').Text | Should Not Match 'REFUSED'
    }
}

Describe 'the database rules of the copy are compared with the source' {
    It 'says which rule the copy has lost, and fails' {
        $env:E2_COPY = 'lost'
        try { $r = Invoke-Drill 'ok' @() } finally { Remove-Item Env:\E2_COPY }
        $r.Code | Should Be 1
        $r.Text | Should Match 'Database rules\s*: DIFFERENT'
        $r.Text | Should Match 'missing in the copy: trigger public\.counter_reading note_late'
    }
    It 'raises no alarm when both are the same' {
        (Invoke-Drill 'ok' @()).Text | Should Match 'Database rules\s*: match'
    }
}

Describe 'a login named to the drill is named to the restore script too' {
    It 'passes -AppUser on' { (Invoke-Drill 'ok' @('-AppUser', 'postgres')).Login | Should Be 'login=postgres' }
    It 'leaves the restore script to read the login when none is named' { (Invoke-Drill 'ok' @()).Login | Should Be 'login=' }
}

Describe 'PGHOSTADDR and PGSERVICE do not send the drill to another server' {
    # the drill is called inside one PowerShell, so that what it leaves behind can be seen; -ScriptsDir may hold older
    # restore scripts, so the drill clears the two for those calls as well
    It 'clears them for every call and puts them back' {
        $state = Join-Path $base ([guid]::NewGuid()); $null = New-Item -ItemType Directory -Path $state
        $wrap = Join-Path $state 'wrap.ps1'
        Set-Content -LiteralPath $wrap -Value @"
`$env:PGHOSTADDR = '192.0.2.1'; `$env:PGSERVICE = 'elsewhere'
& '$drill' -Backup '$dump' -SourceDsn 'postgres://postgres@127.0.0.1:1/ems' -AdminDsn 'postgres://postgres@127.0.0.1:1/postgres' -ScriptsDir '$fake' | Out-Null
"after=[`$env:PGHOSTADDR][`$env:PGSERVICE]"
"@
        $oldPath = $env:PATH; $env:PATH = "$fake;$oldPath"; $env:E2_STATE = $state; $env:E2_MODE = 'ok'
        try { $out = @(& powershell -NoProfile -ExecutionPolicy Bypass -File $wrap) }
        finally { $env:PATH = $oldPath; Remove-Item Env:\E2_STATE, Env:\E2_MODE -ErrorAction SilentlyContinue }
        $out[-1] | Should Be 'after=[192.0.2.1][elsewhere]'
        $lines = @(Get-Content -LiteralPath (Join-Path $state 'seen'))
        foreach ($who in 'psql', 'restore', 'verify') { @($lines | Where-Object { $_ -like "$who *" }).Count | Should BeGreaterThan 0 }
        @($lines | Where-Object { $_ -notlike '* hostaddr=`[`] service=`[`]' }).Count | Should Be 0
    }
}

Describe 'the record file' {
    It 'has a column for the database rules' {
        $record = Join-Path $base 'rules.md'
        $null = Invoke-Drill 'ok' @('-RecordFile', $record)
        $cells = (Get-Content -LiteralPath $record | Select-Object -Last 1).Split('|')
        $cells.Count | Should Be 14
        $cells[8].Trim() | Should Be 'match'
    }
    It 'keeps the result when the file cannot be written' {
        $env:E2_PASS = '1'
        try { $r = Invoke-Drill 'ok' @('-RecordFile', (Join-Path $base 'no\such\folder\record.md')) } finally { Remove-Item Env:\E2_PASS }
        $r.Text | Should Match 'Copy the row by hand; the result stands\.'
        $r.Text | Should Match 'RESULT\s*: PASS'
        $r.Code | Should Be 0
    }
    It 'starts a new line when the file does not end with one' {
        $record = Join-Path $base 'record.md'
        [IO.File]::WriteAllText($record, '|---|')
        $null = Invoke-Drill 'failed-before-create' @('-RecordFile', $record)
        $lines = @(Get-Content -LiteralPath $record)
        $lines[0] | Should Be '|---|'
        $lines.Count | Should Be 2
    }
}

Remove-Item -LiteralPath $base -Recurse -Force -ErrorAction SilentlyContinue
