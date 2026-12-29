# Tests for backup.ps1, restore.ps1 and verify-restore.ps1 (Pester 3). No database is used: stand-in psql, pg_dump and
# pg_restore play the server. Run:  Invoke-Pester db\tests\restore-scripts.Tests.ps1
$scripts = Join-Path $PSScriptRoot '..\scripts'
$base = Join-Path $env:TEMP ("e2-scripts-{0}" -f [guid]::NewGuid())
$tools = Join-Path $base 'tools'; $null = New-Item -ItemType Directory -Force -Path $tools
$seen = Join-Path $base 'seen.txt'
$note = ">> `"$seen`" echo hostaddr=[%PGHOSTADDR%] service=[%PGSERVICE%]"
Set-Content -LiteralPath (Join-Path $tools 'psql.cmd') -Encoding Ascii -Value "@echo off`r`n$note`r`nif defined E2_SAY goto say`r`necho ems_site`r`nexit /b 0`r`n:say`r`n>&2 echo %E2_SAY%`r`nexit /b 2"
Set-Content -LiteralPath (Join-Path $tools 'pg_dump.cmd') -Encoding Ascii -Value "@echo off`r`n$note`r`n:next`r`nif `"%~1`"==`"-f`" goto write`r`nshift`r`ngoto next`r`n:write`r`necho data> `"%~2`"`r`nexit /b 0"
Set-Content -LiteralPath (Join-Path $tools 'pg_restore.cmd') -Encoding Ascii -Value "@echo off`r`nexit /b 0"
$dump = Join-Path $base 'x.dump'; Set-Content -LiteralPath $dump -Value 'x'
$dsn = 'postgres://u@127.0.0.1:1/ems_site'

$calls = @{
    'backup.ps1'         = @{ Dsn = $dsn; Dir = (Join-Path $base 'bk') }
    'restore.ps1'        = @{ Backup = $dump; AdminDsn = 'postgres://u@127.0.0.1:1/postgres'; Target = 'ems_t'; SkipChecksum = $true }
    'verify-restore.ps1' = @{ SourceDsn = $dsn; RestoredDsn = $dsn }
    'apply-migrations.ps1' = @{ Dsn = $dsn; Direction = 'up' }   # the stand-in's answer makes it end in an error
}
# runs the script in this process, as the restore drill does, and returns what it threw
function Invoke-Script([string]$name, [hashtable]$other = @{}) {
    $a = $calls[$name].Clone(); foreach ($k in $other.Keys) { $a[$k] = $other[$k] }
    $path = $env:PATH; $env:PATH = "$tools;$path"
    try { $null = & (Join-Path $scripts $name) @a 6>&1; '' } catch { $_.Exception.Message } finally { $env:PATH = $path }
}

Describe 'PGHOSTADDR and PGSERVICE do not reach psql, pg_dump or pg_restore, and are put back' {
    foreach ($name in 'backup.ps1', 'restore.ps1', 'verify-restore.ps1', 'apply-migrations.ps1') {
        It "$name" {
            $was = $env:PGHOSTADDR, $env:PGSERVICE
            try {
                $env:PGHOSTADDR = '192.0.2.1'; $env:PGSERVICE = 'elsewhere'
                Remove-Item -LiteralPath $seen -ErrorAction SilentlyContinue
                $null = Invoke-Script $name
                $lines = @(Get-Content -LiteralPath $seen)
                $lines.Count | Should BeGreaterThan 0
                @($lines | Where-Object { $_.Trim() -ne 'hostaddr=[] service=[]' }).Count | Should Be 0
                $env:PGHOSTADDR | Should Be '192.0.2.1'
                $env:PGSERVICE | Should Be 'elsewhere'
                $env:PGHOSTADDR = $null; $env:PGSERVICE = $null
                $null = Invoke-Script $name
                (Test-Path Env:\PGHOSTADDR) | Should Be $false
                (Test-Path Env:\PGSERVICE) | Should Be $false
            } finally { $env:PGHOSTADDR = $was[0]; $env:PGSERVICE = $was[1] }
        }
    }
}

Describe 'restore.ps1 keeps back only what libpq says about an address it cannot read' {
    function Get-Reason([string]$said) {
        $env:E2_SAY = $said
        try { Invoke-Script 'restore.ps1' } finally { $env:E2_SAY = $null }
    }
    It 'shows a reason that only holds those letters inside a word' {
        Get-Reason 'psql: error: security check failed during sign-in' | Should Match 'security check failed during sign-in'
    }
    It 'keeps back a message about the address: invalid percent-encoded token' {
        $r = Get-Reason 'psql: error: invalid percent-encoded token: FAKEsecret'
        $r | Should Match 'database address could not be read'
        $r | Should Not Match 'FAKEsecret'
    }
    It 'keeps back a message about the address: URI' {
        $r = Get-Reason 'psql: error: unexpected character at position 9 in URI: FAKEsecret'
        $r | Should Match 'database address could not be read'
        $r | Should Not Match 'FAKEsecret'
    }
}

Describe 'no part of a password reaches an error message (made-up words)' {
    function Get-Reason([string]$name, [string]$key, [string]$login, [string]$said) {
        $env:E2_SAY = $said
        try { Invoke-Script $name @{ $key = "postgres://$login@127.0.0.1:1/postgres" } } finally { $env:E2_SAY = $null }
    }
    $keys = @{ 'restore.ps1' = 'AdminDsn'; 'verify-restore.ps1' = 'SourceDsn' }
    foreach ($name in $keys.Keys) {
        It "$name keeps back what follows an @ inside a password" {
            $r = Get-Reason $name $keys[$name] 'u:apple@plum' 'psql: error: could not translate host name "plum@127.0.0.1"'
            $r | Should Match 'database address could not be read'
            $r | Should Not Match 'apple|plum'
        }
        It "$name masks a password that psql repeats" {
            $r = Get-Reason $name $keys[$name] 'u:cherry' 'psql: error: bad value cherry'
            $r | Should Match 'bad value \*\*\*\*'
            $r | Should Not Match 'cherry'
        }
    }
    It 'backup.ps1 does not repeat what psql says' {
        $r = Get-Reason 'backup.ps1' 'Dsn' 'u:apple@plum' 'psql: error: could not translate host name "plum@127.0.0.1"'
        $r | Should Match 'could not determine database name'
        $r | Should Not Match 'apple|plum'
    }
    It 'verify-restore.ps1 keeps back what comes before a / inside a password' {
        $r = Get-Reason 'verify-restore.ps1' 'SourceDsn' 'u:melon/grape' 'psql: error: invalid integer value "melon" for port'
        $r | Should Match 'database address could not be read'
        $r | Should Not Match 'melon|grape'
    }
}

Describe 'verify-restore.ps1 keeps back what libpq says about an address it cannot read' {
    foreach ($said in 'invalid percent-encoded token: FAKEword', 'unexpected character at position 9 in URI: FAKEword') {
        It "$said" {
            $env:E2_SAY = "psql: error: $said"
            try { $r = Invoke-Script 'verify-restore.ps1' } finally { $env:E2_SAY = $null }
            $r | Should Match 'database address could not be read'
            $r | Should Not Match 'FAKEword'
        }
    }
}

# the real psql, so that what libpq itself prints is seen. Nothing listens on port 1.
Describe 'a # or ? in a password: the real reason shows and nothing of the password (made-up words)' {
    $real = Join-Path $base 'real'; $null = New-Item -ItemType Directory -Force -Path $real
    Copy-Item -LiteralPath (Join-Path $tools 'pg_restore.cmd') -Destination $real
    function Invoke-Real([string]$name, [string]$key, [string]$password) {
        $a = $calls[$name].Clone(); $a[$key] = "postgres://u:$password@127.0.0.1:1/postgres"
        $path = $env:PATH; $env:PATH = "$real;C:\Program Files\PostgreSQL\17\bin;$path"
        try { $null = & (Join-Path $scripts $name) @a 6>&1; '' } catch { $_.Exception.Message } finally { $env:PATH = $path }
    }
    foreach ($password in 'kiwi#melon', 'kiwi?melon') {
        It "verify-restore.ps1 with $password" {
            $r = Invoke-Real 'verify-restore.ps1' 'SourceDsn' $password
            $r | Should Match 'onnection refused'
            $r | Should Not Match 'kiwi|melon'
        }
    }
    It 'restore.ps1 with kiwi#melon' {
        $r = Invoke-Real 'restore.ps1' 'AdminDsn' 'kiwi#melon'
        $r | Should Match 'onnection refused'
        $r | Should Not Match 'kiwi|melon'
    }
    It 'restore.ps1 refuses a password with a ? before psql, without showing it' {
        $r = Invoke-Real 'restore.ps1' 'AdminDsn' 'kiwi?melon'
        $r | Should Match 'unknown setting after the \?'
        $r | Should Not Match 'kiwi|melon'
    }
}

Remove-Item -LiteralPath $base -Recurse -Force -ErrorAction SilentlyContinue
