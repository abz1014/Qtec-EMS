# Shared helpers for the X3.Q full-stack QA scripts (up, down, status, sql, unit, set-load).
# Dot-source this file from a sibling script. It never touches demo-run, ems_demo (except the read-only dump in
# up.ps1), the demo ports or the demo pids. No password is stored here, printed or put on a command line.
# Keep this file ASCII only: Windows PowerShell 5.1 reads BOM-less files as ANSI.

$ErrorActionPreference = 'Stop'

$script:PgBin = 'C:\Program Files\PostgreSQL\17\bin'
$script:PgHost = '127.0.0.1'
$script:PgPort = 5433
$script:PgUser = 'postgres'
$script:RoUser = 'x3q_ro'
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
# The port each recorded process must be listening on before it may be stopped.
$script:OwnPort = @{ api = 3231; collector = 3232; sim = 3234; proxy = 3235 }
# Role proxy ports (role-proxy.mjs): one per role; admin only when it was started with --admin.
$script:ProxyPorts = [ordered]@{ viewer = 3235; operator = 3236; engineer = 3237; admin = 3238 }

# Run state lives in a fixed folder outside every git checkout, locked to the current user.
$script:X3q = 'D:\Qtec-EMS-wt\.x3q-state'
$script:RunFile = Join-Path $script:X3q 'run.json'

# Environment variables these scripts set; Save-Env / Restore-Env keep them out of the caller's shell.
$script:EnvNames = @('PGPASSWORD', 'PGOPTIONS', 'DATABASE_URL', 'EMS_ADMIN_PASSWORD_FILE', 'EMS_DB_PASSWORD', 'AUTH', 'API_HOST', 'API_PORT', 'LIVE_URL', 'ONLINE_THRESHOLD_S', 'WEB_DIST')

function Save-Env {
    $h = @{}
    foreach ($n in $script:EnvNames) { $h[$n] = [Environment]::GetEnvironmentVariable($n, 'Process') }
    return $h
}
function Restore-Env([hashtable]$Saved) {
    foreach ($n in $script:EnvNames) { [Environment]::SetEnvironmentVariable($n, $Saved[$n], 'Process') }
}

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

# Creates the run-state folder, refuses a location inside a git checkout, and locks it to the current user
# (inherited by everything created later). Must run before any password file or dump is written.
function Initialize-StateDir {
    New-Item -ItemType Directory -Force -Path $script:X3q | Out-Null
    $null = Invoke-Native 'git' @('-C', $script:X3q, 'rev-parse', '--is-inside-work-tree') -AllowFail
    if ($script:NativeExit -eq 0) { throw "$($script:X3q) is inside a git checkout; the run state must live outside every checkout" }
    $null = Invoke-Native 'icacls.exe' @($script:X3q, '/inheritance:r', '/grant:r', "$($env:USERNAME):(OI)(CI)F")
}

# Loads the password of the local 5433 test cluster into this process only (PGPASSWORD). Never printed.
function Set-PgPassword {
    if (-not (Test-Path -LiteralPath $script:PwFile)) { throw "password file not found: $script:PwFile (see TESTDB.md)" }
    $env:PGPASSWORD = ((Get-Content -LiteralPath $script:PwFile -TotalCount 1) -as [string]).Trim()
}

# psql against the 5433 cluster. Returns stdout lines; throws on a non-zero exit. PGPASSWORD must belong to -User.
function Invoke-Psql {
    param([string]$Db, [string[]]$Extra, [string]$User = $script:PgUser, [switch]$ReadOnly)
    $prevOpts = $env:PGOPTIONS
    $opts = '-c client_min_messages=warning'
    if ($ReadOnly) { $opts += ' -c default_transaction_read_only=on' }
    $env:PGOPTIONS = $opts
    try {
        $a = @('-X', '-q', '-h', $script:PgHost, '-p', "$script:PgPort", '-U', $User, '-d', $Db, '-v', 'ON_ERROR_STOP=1') + $Extra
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

# Pid files hold "<pid>,<StartTime ticks>" of a process this tooling started.
function Write-PidFile([string]$Name, $Proc) {
    Set-Content -LiteralPath (Join-Path $script:X3q "$Name.pid") -Value "$($Proc.Id),$($Proc.StartTime.Ticks)" -Encoding ascii
}

# Decides whether a recorded pid is still our process. Returns {Proc, Reason}; Proc is $null unless every check passes:
# the pid exists, its start time matches the file, its image is the expected one, and (unless -NoListener) it owns the
# listener on its X3.Q port. A pid that fails any check must never be killed.
function Get-OwnedProcessInfo {
    param([string]$Name, [switch]$NoListener)
    $f = Join-Path $script:X3q "$Name.pid"
    if (-not (Test-Path -LiteralPath $f)) { return [pscustomobject]@{ Proc = $null; Reason = 'no pid file' } }
    $parts = ((Get-Content -LiteralPath $f -Raw) -as [string]).Trim() -split ','
    $id = 0; $ticks = [int64]0
    if ($parts.Count -ne 2 -or -not [int]::TryParse($parts[0], [ref]$id) -or -not [int64]::TryParse($parts[1], [ref]$ticks)) {
        return [pscustomobject]@{ Proc = $null; Reason = 'pid file is malformed' }
    }
    $proc = Get-Process -Id $id -ErrorAction SilentlyContinue
    if (-not $proc) { return [pscustomobject]@{ Proc = $null; Reason = "pid $id is not running (stale)" } }
    if ($proc.StartTime.Ticks -ne $ticks) { return [pscustomobject]@{ Proc = $null; Reason = "pid $id was reused by another process (start time differs)" } }
    $cim = Get-CimInstance Win32_Process -Filter "ProcessId = $id" -ErrorAction SilentlyContinue
    $imageOk = $false
    if ($cim) {
        switch ($Name) {
            'sim' { $imageOk = ($cim.Name -eq 'x3qsim.exe') }
            'collector' { $imageOk = ($cim.Name -eq 'x3q-collector.exe') }
            'api' { $imageOk = ($cim.Name -eq 'node.exe' -and $cim.CommandLine -match 'dist[\\/]main\.js') }
            'proxy' { $imageOk = ($cim.Name -eq 'node.exe' -and $cim.CommandLine -match 'role-proxy\.mjs') }
        }
    }
    if (-not $imageOk) { return [pscustomobject]@{ Proc = $null; Reason = "pid $id is not an X3.Q $Name image" } }
    if (-not $NoListener) {
        $port = $script:OwnPort[$Name]
        $owner = @(Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue | Where-Object { $_.OwningProcess -eq $id })
        if ($owner.Count -eq 0) { return [pscustomobject]@{ Proc = $null; Reason = "pid $id does not own the listener on port $port" } }
    }
    return [pscustomobject]@{ Proc = $proc; Reason = 'ok' }
}

function Get-OwnedProcess([string]$Name) { return (Get-OwnedProcessInfo $Name).Proc }

function New-Password {
    $b = New-Object byte[] 18
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($b) } finally { $rng.Dispose() }
    return ([Convert]::ToBase64String($b).Replace('+', 'A').Replace('/', 'b').Replace('=', ''))
}

# Smoke check shared by up.ps1 and status.ps1. Returns objects {Name, Ok, Detail}. Never prints secrets.
# PGPASSWORD must already hold the cluster password.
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
        $sql = "SELECT t.device_id || '=' || round(extract(epoch FROM now() - max(s.time)))::int FROM tag t JOIN sample s ON s.tag_id = t.id WHERE t.key = 'p_total' AND s.quality = 0 AND t.device_id IN ($list) AND s.time > now() - interval '5 minutes' GROUP BY t.device_id ORDER BY t.device_id"
        $rows = @((Get-PsqlScalar $db $sql) -split "`r?`n" | Where-Object { $_ })
        foreach ($m in $script:Meters) {
            $row = $rows | Where-Object { $_ -like "$m=*" } | Select-Object -First 1
            $age = if ($row) { [int]($row -replace '^.*=', '') } else { -1 }
            Add-Res "$m p_total sample age" ($age -ge 0 -and $age -lt 10) $(if ($age -ge 0) { "${age}s (want < 10s)" } else { 'no good sample in 5 min' })
        }
        $en = Get-PsqlScalar $db "SELECT enabled::text FROM device WHERE id = 'pm-01'"
        Add-Res 'pm-01 retired (enabled = false)' ($en -eq 'false') $(if ($en) { "enabled=$en" } else { 'no pm-01 row' })
    } catch {
        Add-Res 'database checks' $false (($_.Exception.Message -split "`n")[0])
    }
    return , @($res)
}

# Role proxy check shared by up.ps1 and status.ps1: for each proxy port that listens (admin only if it was started),
# GET /api/v1/auth/me through the proxy must return that role. Returns objects {Name, Ok, Detail}. Prints no cookie or password.
function Test-ProxyRoles {
    param([switch]$Required)
    $res = New-Object System.Collections.ArrayList
    $listen = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue)
    foreach ($role in $script:ProxyPorts.Keys) {
        $port = $script:ProxyPorts[$role]
        $up = [bool]($listen | Where-Object { $_.LocalPort -eq $port })
        if (-not $up -and ($role -eq 'admin' -or -not $Required)) { continue }
        $name = "role proxy $role ($port) /auth/me"
        if (-not $up) { [void]$res.Add([pscustomobject]@{ Name = $name; Ok = $false; Detail = 'not listening' }); continue }
        $o = Invoke-Native 'curl.exe' @('-s', '-m', '5', '-w', "`n%{http_code}", "http://127.0.0.1:$port/api/v1/auth/me") -AllowFail
        $code = ($o | Select-Object -Last 1)
        $got = ''
        try { $j = (($o | Select-Object -SkipLast 1) -join "`n") | ConvertFrom-Json; $got = if ($j.role) { $j.role } else { $j.user.role } } catch { $got = '' }
        [void]$res.Add([pscustomobject]@{ Name = $name; Ok = ($code -eq '200' -and $got -eq $role); Detail = "HTTP $code, role '$got' (want '$role')" })
    }
    return @($res)
}
