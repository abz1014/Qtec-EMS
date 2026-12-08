# Shared helpers for the X3.Q full-stack QA scripts (up, down, status, sql, unit, set-load).
# Dot-source this file from a sibling script. It never touches demo-run, ems_demo (except the read-only dump in
# up.ps1), the demo ports or the demo pids. No password is stored here, printed or put on a command line.
# Keep this file ASCII only: Windows PowerShell 5.1 reads BOM-less files as ANSI.

$ErrorActionPreference = 'Stop'

$script:PgBin = 'C:\Program Files\PostgreSQL\17\bin'
$script:PgHost = '127.0.0.1'
$script:PgPort = 5433
$script:PgUser = 'postgres'
$script:PwFile = Join-Path $env:USERPROFILE '.qtech-ems\pgtest5433.txt'   # TESTDB.md: the only documented credential
$script:PortFirst = 3230
$script:PortLast = 3239
$script:ApiPort = 3231
$script:CollectorPort = 3232
$script:SimPort = 3233
$script:SimControlPort = 3234
$script:SiteId = 'showcase'
$script:Roles = @('viewer', 'operator', 'engineer', 'admin')
$script:Meters = @('mtr-10', 'mtr-11', 'mtr-12', 'mtr-13')
$script:ExpectedSchemaVersion = 12

# The checkout that holds these scripts. Run state lives in <Repo>\.x3q (git-ignored).
$script:Repo = ((& git -C $PSScriptRoot rev-parse --show-toplevel) | Select-Object -First 1).Trim() -replace '/', '\'
$script:X3q = Join-Path $script:Repo '.x3q'
$script:RunFile = Join-Path $script:X3q 'run.json'

function Set-ToolPath {
    $env:Path = "C:\Program Files\Go\bin;C:\Program Files\nodejs;$env:APPDATA\npm;$script:PgBin;" + $env:Path
}

# Runs a native command, returns its output lines (stderr merged) and sets $script:NativeExit. Windows PowerShell 5.1
# turns native stderr into a terminating error under 'Stop', so the preference is relaxed here and the exit code decides.
function Invoke-Native {
    param([string]$Exe, [string[]]$ArgList = @(), [string]$Dir, [switch]$AllowFail)
    $prev = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        if ($Dir) { Push-Location $Dir }
        $out = @(& $Exe @ArgList 2>&1)
        $script:NativeExit = $LASTEXITCODE
    } finally {
        if ($Dir) { Pop-Location }
        $ErrorActionPreference = $prev
    }
    $lines = @($out | ForEach-Object { "$_" })
    if ($script:NativeExit -ne 0 -and -not $AllowFail) {
        $tail = ($lines | Select-Object -Last 8) -join "`n"
        throw "$(Split-Path -Leaf $Exe) failed (exit $($script:NativeExit))`n$tail"
    }
    return , $lines
}

function Write-Step([string]$Text) { Write-Host "[x3q] $Text" }

function Get-DbName([int]$Pass) { return "ems_x3q_p$Pass" }

# Loads the password of the local 5433 test cluster into this process only (PGPASSWORD). Never printed.
function Set-PgPassword {
    if (-not (Test-Path -LiteralPath $script:PwFile)) { throw "password file not found: $script:PwFile (see TESTDB.md)" }
    $env:PGPASSWORD = ((Get-Content -LiteralPath $script:PwFile -TotalCount 1) -as [string]).Trim()
}

# psql against the 5433 cluster. Returns stdout lines; throws on a non-zero exit.
function Invoke-Psql {
    param([string]$Db, [string[]]$Extra, [switch]$ReadOnly)
    $prevOpts = $env:PGOPTIONS
    $opts = '-c client_min_messages=warning'
    if ($ReadOnly) { $opts += ' -c default_transaction_read_only=on' }
    $env:PGOPTIONS = $opts
    try {
        $a = @('-X', '-q', '-h', $script:PgHost, '-p', "$script:PgPort", '-U', $script:PgUser, '-d', $Db, '-v', 'ON_ERROR_STOP=1') + $Extra
        return , (Invoke-Native (Join-Path $script:PgBin 'psql.exe') $a)
    } finally {
        if ($null -eq $prevOpts) { Remove-Item Env:\PGOPTIONS -ErrorAction SilentlyContinue } else { $env:PGOPTIONS = $prevOpts }
    }
}

function Get-PsqlScalar([string]$Db, [string]$Sql) {
    $o = Invoke-Psql -Db $Db -Extra @('-At', '-c', $Sql)
    return (($o | Out-String).Trim())
}

function Test-PgReady {
    $null = Invoke-Native (Join-Path $script:PgBin 'pg_isready.exe') @('-h', $script:PgHost, '-p', "$script:PgPort") -AllowFail
    return ($script:NativeExit -eq 0)
}

# Returns the ports of the X3.Q block (3230-3239) that already have a listener.
function Get-BusyPorts {
    $busy = @()
    $listen = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue)
    foreach ($p in $script:PortFirst..$script:PortLast) {
        if ($listen | Where-Object { $_.LocalPort -eq $p }) { $busy += $p }
    }
    return , $busy
}

function Get-RunInfo {
    if (-not (Test-Path -LiteralPath $script:RunFile)) { return $null }
    return (Get-Content -LiteralPath $script:RunFile -Raw | ConvertFrom-Json)
}

# Restricts a file to the current user (same pattern as TESTDB.md).
function Lock-File([string]$Path) {
    $null = Invoke-Native 'icacls.exe' @($Path, '/inheritance:r', '/grant:r', "$($env:USERNAME):(R,W)")
}

# Deletes a file locked by Lock-File (that ACL has no delete right): grants delete to ourselves and retries.
function Remove-LockedFile([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path)) { return }
    Remove-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue
    if (Test-Path -LiteralPath $Path) {
        $null = Invoke-Native 'icacls.exe' @($Path, '/grant:r', "$($env:USERNAME):(R,W,D)") -AllowFail
        Remove-Item -LiteralPath $Path -Force
    }
}

function Get-HttpStatus([string]$Url) {
    $o = Invoke-Native 'curl.exe' @('-s', '-m', '5', '-o', 'NUL', '-w', '%{http_code}', $Url) -AllowFail
    return (($o | Out-String).Trim())
}

# The pid files hold only processes this tooling started. A pid is stopped only when it still looks like ours.
function Get-OwnedProcess([string]$Name) {
    $f = Join-Path $script:X3q "$Name.pid"
    if (-not (Test-Path -LiteralPath $f)) { return $null }
    $id = 0
    if (-not [int]::TryParse(((Get-Content -LiteralPath $f -Raw) -as [string]).Trim(), [ref]$id)) { return $null }
    $cim = Get-CimInstance Win32_Process -Filter "ProcessId = $id" -ErrorAction SilentlyContinue
    if (-not $cim) { return $null }
    $ok = switch ($Name) {
        'sim' { $cim.Name -eq 'x3qsim.exe' }
        'collector' { $cim.Name -eq 'x3q-collector.exe' }
        'api' { $cim.Name -eq 'node.exe' -and $cim.CommandLine -match 'dist[\\/]main\.js' }
        default { $false }
    }
    if ($ok) { return (Get-Process -Id $id -ErrorAction SilentlyContinue) }
    return $null
}

function New-Password {
    $b = New-Object byte[] 18
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($b) } finally { $rng.Dispose() }
    return ([Convert]::ToBase64String($b).Replace('+', 'A').Replace('/', 'b').Replace('=', ''))
}

# Smoke check shared by up.ps1 and status.ps1. Returns objects {Name, Ok, Detail}. Never prints secrets.
function Test-Smoke {
    param([int]$Pass, [switch]$SkipLogin)
    $db = Get-DbName $Pass
    $res = New-Object System.Collections.ArrayList
    function Add-Res([string]$n, [bool]$ok, [string]$d) { [void]$res.Add([pscustomobject]@{ Name = $n; Ok = $ok; Detail = $d }) }

    $s = Get-HttpStatus "http://127.0.0.1:$($script:ApiPort)/api/v1/health"
    Add-Res "API /api/v1/health ($($script:ApiPort))" ($s -eq '200') "HTTP $s"
    $s = Get-HttpStatus "http://127.0.0.1:$($script:CollectorPort)/healthz"
    Add-Res "collector /healthz ($($script:CollectorPort))" ($s -eq '200') "HTTP $s"
    $s = Get-HttpStatus "http://127.0.0.1:$($script:ApiPort)/api/v1/devices"
    Add-Res 'unauthenticated /api/v1/devices' ($s -eq '401') "HTTP $s (want 401)"

    $web = Invoke-Native 'curl.exe' @('-s', '-m', '5', '-w', "`n%{http_code}", "http://127.0.0.1:$($script:ApiPort)/") -AllowFail
    $code = ($web | Select-Object -Last 1)
    $body = ($web | Select-Object -SkipLast 1) -join "`n"
    Add-Res 'web build served at /' ($code -eq '200' -and $body -match '(?i)<html' -and $body -match '(?i)<script') "HTTP $code"

    if (-not $SkipLogin) {
        $lines = Invoke-Native 'node' @((Join-Path $PSScriptRoot 'login-state.mjs'), '--base', "http://127.0.0.1:$($script:ApiPort)") -AllowFail
        $rc = $script:NativeExit
        foreach ($r in $script:Roles) {
            $l = $lines | Where-Object { $_ -match "^$r\b" } | Select-Object -First 1
            Add-Res "login + /auth/me as $r" ($rc -eq 0 -and $l -match ' ok') ($(if ($l) { $l } else { 'no result' }))
        }
        foreach ($r in $script:Roles) { $f = Join-Path $script:X3q "state-$r.json"; if (Test-Path -LiteralPath $f) { Lock-File $f } }
    }

    try {
        $list = ($script:Meters | ForEach-Object { "'$_'" }) -join ','
        $sql = "SELECT t.device_id || '=' || round(extract(epoch FROM now() - max(s.time)))::int FROM tag t JOIN sample s ON s.tag_id = t.id WHERE t.key = 'p_total' AND t.device_id IN ($list) AND s.time > now() - interval '5 minutes' GROUP BY t.device_id ORDER BY t.device_id"
        $rows = @((Get-PsqlScalar $db $sql) -split "`r?`n" | Where-Object { $_ })
        foreach ($m in $script:Meters) {
            $row = $rows | Where-Object { $_ -like "$m=*" } | Select-Object -First 1
            $age = if ($row) { [int]($row -replace '^.*=', '') } else { -1 }
            Add-Res "$m p_total sample age" ($age -ge 0 -and $age -lt 10) $(if ($age -ge 0) { "${age}s (want < 10s)" } else { 'no sample in 5 min' })
        }
        $en = Get-PsqlScalar $db "SELECT enabled::text FROM device WHERE id = 'pm-01'"
        Add-Res 'pm-01 retired (enabled = false)' ($en -eq 'false') $(if ($en) { "enabled=$en" } else { 'no pm-01 row' })
    } catch {
        Add-Res 'database checks' $false (($_.Exception.Message -split "`n")[0])
    }
    return , @($res)
}
