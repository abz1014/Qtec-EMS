# Shared helpers for install.ps1, upgrade.ps1 and uninstall.ps1 (plan item D-1, gap G4).
# Dot-source this file: . (Join-Path $PSScriptRoot 'lib.ps1')
# The caller scripts use [CmdletBinding(SupportsShouldProcess)]: $WhatIfPreference is read here, so
# -WhatIf stops every change (files, ACLs, services, database) and only prints what would happen.
# Passwords never go on a command line, into a log or into the repo: psql gets PGPASSWORD through its own
# process environment, SQL with a password goes through psql's standard input.

Set-StrictMode -Version 2.0

# Names that already exist in the repo today (collector runbook, tools/dev-admin-setup.ps1).
$script:CollectorService = 'QtechEmsCollector'
$script:ApiService       = 'QtechEmsApi'
$script:SidSystem = 'S-1-5-18'
$script:SidAdmins = 'S-1-5-32-544'
$script:SidUsers  = 'S-1-5-32-545'

function Write-Info([string]$m) { Write-Host "  $m" }
function Write-Warn([string]$m) { Write-Host "  WARNING: $m" -ForegroundColor Yellow }
function Write-Head([string]$m) { Write-Host ''; Write-Host "=== $m ===" -ForegroundColor Cyan }

function Test-Elevated {
    $p = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
    return $p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

# Runs a state-changing action, or only prints it under -WhatIf.
function Invoke-Act {
    param([string]$Desc, [scriptblock]$Do)
    if ($WhatIfPreference) { Write-Host "  [WHATIF] would: $Desc" -ForegroundColor Yellow; return }
    Write-Host "  -> $Desc"
    & $Do
}

# Runs a native command; returns @{Code; Out}. Never throws on a non-zero exit unless -Fail.
function Invoke-Native {
    param([string]$File, [string[]]$ArgList = @(), [switch]$Fail)
    $prev = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $out = & $File @ArgList 2>&1 | ForEach-Object { "$_" }
        $code = $LASTEXITCODE
    } finally { $ErrorActionPreference = $prev }
    $text = (@($out) -join "`n").Trim()
    if ($Fail -and $code -ne 0) { throw "$([IO.Path]::GetFileName($File)) $($ArgList[0]) failed (exit $code): $text" }
    return @{ Code = $code; Out = $text }
}

# ------------------------------------------------------------------ secrets
# A password comes from a file (first line) or, when no file is given, from a hidden prompt.
# The value is returned in memory only; never print it.
function Read-SecretValue {
    param([string]$File, [string]$Prompt)
    if ($File) {
        if (-not (Test-Path -LiteralPath $File)) { throw "password file not found: $File" }
        $line = (Get-Content -LiteralPath $File -TotalCount 1)
        $v = if ($null -eq $line) { '' } else { "$line".Trim() }
        if (-not $v) { throw "password file is empty: $File" }
        return $v
    }
    $s = Read-Host -Prompt $Prompt -AsSecureString
    $b = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)
    try { $v = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($b) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b) }
    if (-not $v) { throw 'an empty password is not accepted' }
    return $v
}

# Replaces every occurrence of the given secrets in text (for error messages).
function Hide-Secret([string]$Text, [string[]]$Secrets) {
    foreach ($s in $Secrets) { if ($s) { $Text = $Text.Replace($s, '****') } }
    return $Text
}

# ---------------------------------------------------------------- ACL helpers
# Folders and files are locked with icacls and well-known SIDs (works on any Windows language).
#   Private  : SYSTEM read, Administrators full, nobody else  (config, secrets, logs, buffer)
#   Program  : SYSTEM full, Administrators full, Users read+execute (program files)
function Set-InstallAcl {
    param([string]$Path, [ValidateSet('Private', 'Program')][string]$Mode)
    $isDir = Test-Path -LiteralPath $Path -PathType Container
    $inh = if ($isDir) { '(OI)(CI)' } else { '' }
    if ($Mode -eq 'Private') {
        $grants = @("*$($script:SidSystem):${inh}F", "*$($script:SidAdmins):${inh}F")
    } else {
        $grants = @("*$($script:SidSystem):${inh}F", "*$($script:SidAdmins):${inh}F", "*$($script:SidUsers):${inh}RX")
    }
    $null = Invoke-Native 'icacls.exe' (@($Path, '/inheritance:r', '/grant:r') + $grants) -Fail
}

# True when the folder/file has inheritance removed and no broad group (Users, Everyone, Authenticated Users)
# can read it.
function Test-AclPrivate([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path)) { return $false }
    $acl = Get-Acl -LiteralPath $Path
    if (-not $acl.AreAccessRulesProtected) { return $false }
    foreach ($r in $acl.Access) {
        if ($r.AccessControlType -ne 'Allow') { continue }
        $sid = try { $r.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value } catch { '' }
        if ($sid -in @('S-1-1-0', 'S-1-5-11', $script:SidUsers)) { return $false }
    }
    return $true
}

# ----------------------------------------------------------------- settings
# api.env: plain KEY=VALUE lines, no password (the password stays in secrets\db-password.txt).
function ConvertTo-EnvFileText {
    param([System.Collections.IDictionary]$Settings, [string]$Header)
    $lines = @()
    if ($Header) { $lines += ($Header -split "`n" | ForEach-Object { "# $_" }) }
    foreach ($k in ($Settings.Keys | Sort-Object)) {
        $v = "$($Settings[$k])"
        if ($k -notmatch '^[A-Za-z_][A-Za-z0-9_]*$') { throw "invalid setting name: $k" }
        if ($v -match '[\r\n]') { throw "setting $k contains a line break" }
        $lines += "$k=$v"
    }
    return (($lines -join "`n") + "`n")
}

function Read-EnvFile([string]$Path) {
    $h = [ordered]@{}
    foreach ($line in (Get-Content -LiteralPath $Path)) {
        $t = "$line".Trim()
        if (-not $t -or $t.StartsWith('#')) { continue }
        $i = $t.IndexOf('=')
        if ($i -lt 1) { continue }
        $h[$t.Substring(0, $i).Trim()] = $t.Substring($i + 1).Trim()
    }
    return $h
}

function Write-Utf8NoBom([string]$Path, [string]$Text) {
    [IO.File]::WriteAllText($Path, $Text, (New-Object Text.UTF8Encoding($false)))
}

# postgres://user@host:port/db  (no password; the apihost wrapper and the scripts add it from the file)
function Get-DbUrl([string]$User, [string]$HostName, [int]$Port, [string]$Db) {
    return 'postgres://{0}@{1}:{2}/{3}' -f [Uri]::EscapeDataString($User), $HostName, $Port, [Uri]::EscapeDataString($Db)
}

# -------------------------------------------------------------------- psql
function Get-PsqlPath([string]$Hint) {
    if ($Hint -and (Test-Path -LiteralPath $Hint)) { return $Hint }
    $c = Get-Command psql -ErrorAction SilentlyContinue
    if ($c) { return $c.Source }
    foreach ($v in 17, 16, 15) {
        $f = "C:\Program Files\PostgreSQL\$v\bin\psql.exe"
        if (Test-Path $f) { return $f }
    }
    throw 'psql not found on PATH or under C:\Program Files\PostgreSQL. Install the PostgreSQL client tools (the installer does not install a database engine).'
}

# Runs SQL through psql. The SQL goes through standard input (so a password inside it is never on a command
# line); the password of the login goes through PGPASSWORD of the child process only. Returns trimmed stdout.
function Invoke-PsqlSql {
    param(
        [string]$Psql, [string]$HostName, [int]$Port, [string]$User, [string]$Db,
        [string]$Password, [string]$Sql, [string[]]$Hide = @()
    )
    $psi = New-Object Diagnostics.ProcessStartInfo
    $psi.FileName = $Psql
    $psi.Arguments = "-h $HostName -p $Port -U $User -d $Db -X -A -t -w -q -v ON_ERROR_STOP=1 -v VERBOSITY=terse -f -"
    $psi.UseShellExecute = $false
    $psi.RedirectStandardInput = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.CreateNoWindow = $true
    if ($Password) { $psi.EnvironmentVariables['PGPASSWORD'] = $Password }
    $psi.EnvironmentVariables['PGCONNECT_TIMEOUT'] = '10'
    $p = [Diagnostics.Process]::Start($psi)
    $outTask = $p.StandardOutput.ReadToEndAsync()
    $errTask = $p.StandardError.ReadToEndAsync()
    $p.StandardInput.Write($Sql)
    $p.StandardInput.Close()
    $p.WaitForExit()
    $out = $outTask.Result.Trim()
    $err = $errTask.Result.Trim()
    if ($p.ExitCode -ne 0) {
        throw ("psql ($User@$Db) failed: " + (Hide-Secret $err ($Hide + @($Password))))
    }
    return $out
}

# SQL string literal ('' doubled). standard_conforming_strings is on by default, so nothing else needs escaping.
function ConvertTo-SqlLiteral([string]$Value) { return "'" + $Value.Replace("'", "''") + "'" }
# SQL identifier ("" doubled).
function ConvertTo-SqlIdent([string]$Value) { return '"' + $Value.Replace('"', '""') + '"' }

# ------------------------------------------------------------------ release
# A release folder (made by build-release.ps1) has VERSION.json and SHA256SUMS.
$script:ReleaseParts = @('bin\collector.exe', 'bin\apihost.exe', 'api\dist\main.js', 'api\package.json',
    'web\index.html', 'db\migrations', 'db\scripts\apply-migrations.ps1', 'db\scripts\backup.ps1', 'templates')

function Get-ReleaseInfo([string]$Dir) {
    $vf = Join-Path $Dir 'VERSION.json'
    if (-not (Test-Path -LiteralPath $vf)) { throw "not a release folder (VERSION.json missing): $Dir" }
    return (Get-Content -LiteralPath $vf -Raw | ConvertFrom-Json)
}

# Checks the required parts exist and every file matches SHA256SUMS. Returns an array of problems (empty = fine).
function Test-ReleaseFolder([string]$Dir) {
    $problems = @()
    foreach ($p in $script:ReleaseParts) {
        if (-not (Test-Path -LiteralPath (Join-Path $Dir $p))) { $problems += "missing: $p" }
    }
    $sums = Join-Path $Dir 'SHA256SUMS'
    if (-not (Test-Path -LiteralPath $sums)) { return @($problems + 'missing: SHA256SUMS') }
    foreach ($line in (Get-Content -LiteralPath $sums -Encoding UTF8)) {
        if ($line -notmatch '^([0-9a-fA-F]{64})  (.+)$') { continue }
        $f = Join-Path $Dir $Matches[2]
        if (-not (Test-Path -LiteralPath $f)) { $problems += "listed but missing: $($Matches[2])"; continue }
        if ((Get-FileHash -LiteralPath $f -Algorithm SHA256).Hash -ne $Matches[1].ToUpper()) { $problems += "changed: $($Matches[2])" }
    }
    return $problems
}

# robocopy wrapper: exit codes 0-7 are success. -Mirror deletes files not in the source.
function Copy-Tree {
    param([string]$From, [string]$To, [switch]$Mirror)
    $null = New-Item -ItemType Directory -Force -Path $To
    $a = @($From, $To, '/E', '/NFL', '/NDL', '/NJH', '/NJS', '/NP', '/R:2', '/W:2')
    if ($Mirror) { $a = @($From, $To, '/MIR', '/NFL', '/NDL', '/NJH', '/NJS', '/NP', '/R:2', '/W:2') }
    $r = Invoke-Native 'robocopy.exe' $a
    if ($r.Code -ge 8) { throw "robocopy $From -> $To failed (exit $($r.Code)): $($r.Out)" }
}

# ----------------------------------------------------------------- services
function Get-ServiceImagePath([string]$Name) {
    $k = "HKLM:\SYSTEM\CurrentControlSet\Services\$Name"
    if (-not (Test-Path $k)) { return $null }
    return "$((Get-ItemProperty $k).ImagePath)" -replace '"', ''
}

function Stop-ServiceWait([string]$Name, [int]$Seconds) {
    $s = Get-Service -Name $Name -ErrorAction SilentlyContinue
    if (-not $s -or $s.Status -eq 'Stopped') { return }
    Stop-Service -Name $Name -Force
    $s.WaitForStatus('Stopped', [TimeSpan]::FromSeconds($Seconds))
}

function Wait-HttpOk {
    param([string]$Url, [int]$Seconds)
    $end = (Get-Date).AddSeconds($Seconds)
    $last = ''
    while ((Get-Date) -lt $end) {
        try {
            $r = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 5
            if ([int]$r.StatusCode -eq 200) { return $true }
        } catch {
            $resp = $_.Exception.Response
            $last = if ($resp) { "HTTP $([int]$resp.StatusCode)" } else { 'no answer' }
        }
        Start-Sleep -Seconds 2
    }
    Write-Warn "$Url did not answer 200 within ${Seconds}s (last: $last)"
    return $false
}

# Registers the API service through apihost.exe. Idempotent: an existing registration with the same command
# line is kept; a different one is replaced.
function Install-ApiService {
    param([string]$Root, [string]$Node, [string]$Account = 'LocalSystem')
    $host_ = Join-Path $Root 'bin\apihost.exe'
    $hargs = @('-node', $Node, '-app', (Join-Path $Root 'api\dist\main.js'), '-env-file', (Join-Path $Root 'config\api.env'),
        '-password-file', (Join-Path $Root 'secrets\db-password.txt'), '-log-file', (Join-Path $Root 'logs\api.log'),
        '-workdir', (Join-Path $Root 'api'))
    $v = Invoke-Native $host_ (@('validate') + $hargs)
    if ($v.Code -ne 0) { throw "apihost validate failed: $($v.Out)" }
    $img = Get-ServiceImagePath $script:ApiService
    $same = $img -and $img.ToLower().Contains($host_.ToLower()) -and $img.ToLower().Contains((Join-Path $Root 'config\api.env').ToLower()) -and $img.ToLower().Contains($Node.ToLower())
    if ($img -and -not $same) {
        Invoke-Act "replace the registration of service $($script:ApiService)" {
            $null = Invoke-Native $host_ @('uninstall') -Fail; Start-Sleep -Seconds 2
        }
        $img = $null
    }
    if (-not $img) {
        Invoke-Act "register service $($script:ApiService) (automatic start, restart 10 s after a failure)" {
            $null = Invoke-Native $host_ (@('install') + $hargs) -Fail
        }
    } else { Write-Info "service $($script:ApiService) is already registered correctly" }
}

# Registers the collector service from an existing, valid site config.
function Install-CollectorService {
    param([string]$Root, [string]$Config)
    $exe = Join-Path $Root 'bin\collector.exe'
    $v = Invoke-Native $exe @('validate', '-config', $Config)
    if ($v.Code -ne 0) { throw "collector validate failed: $($v.Out)" }
    $img = Get-ServiceImagePath $script:CollectorService
    $same = $img -and $img.ToLower().Contains($exe.ToLower()) -and $img.ToLower().Contains($Config.ToLower())
    if ($img -and -not $same) {
        Invoke-Act "replace the registration of service $($script:CollectorService)" {
            $null = Invoke-Native $exe @('uninstall', '-config', $Config) -Fail; Start-Sleep -Seconds 2
        }
        $img = $null
    }
    if (-not $img) {
        Invoke-Act "register service $($script:CollectorService)" { $null = Invoke-Native $exe @('install', '-config', $Config) -Fail }
    } else { Write-Info "service $($script:CollectorService) is already registered correctly" }
}

# Copies the program files of a release into the install root (services must be stopped).
function Install-ReleaseFiles {
    param([string]$Release, [string]$Root)
    foreach ($e in 'collector.exe', 'apihost.exe') {
        $src = Join-Path $Release "bin\$e"; $dst = Join-Path $Root "bin\$e"
        if (-not ((Test-Path $dst) -and ((Get-FileHash $src).Hash -eq (Get-FileHash $dst).Hash))) {
            Invoke-Act "copy bin\$e" { Copy-Item -LiteralPath $src -Destination $dst -Force }
        }
    }
    Invoke-Act 'copy api (mirror: old files not in the release are removed)' { Copy-Tree (Join-Path $Release 'api') (Join-Path $Root 'api') -Mirror }
    Invoke-Act 'copy web (mirror)' { Copy-Tree (Join-Path $Release 'web') (Join-Path $Root 'web') -Mirror }
    Invoke-Act 'copy database scripts and migrations (mirror)' { Copy-Tree (Join-Path $Release 'db') (Join-Path $Root 'db') -Mirror }
    Invoke-Act 'copy meter templates (templates you added yourself are kept)' { Copy-Tree (Join-Path $Release 'templates') (Join-Path $Root 'templates') }
    Invoke-Act 'copy VERSION.json' { Copy-Item -LiteralPath (Join-Path $Release 'VERSION.json') -Destination (Join-Path $Root 'VERSION.json') -Force }
    $cli = Join-Path $Release 'install\ems-cli.ps1'
    if (Test-Path $cli) { Invoke-Act 'copy bin\ems-cli.ps1' { Copy-Item -LiteralPath $cli -Destination (Join-Path $Root 'bin\ems-cli.ps1') -Force } }
}

# Sets the ACL of every part of an install root. A folder that is already protected (inheritance removed) is
# left alone: files copied into it inherit its ACL, and re-applying it to a big node_modules tree is slow.
# -Force applies it again everywhere (repair).
function Set-InstallRootAcls {
    param([string]$Root, [switch]$Force)
    $plan = @(
        @{ D = 'bin'; M = 'Program' }, @{ D = 'api'; M = 'Program' }, @{ D = 'web'; M = 'Program' }, @{ D = 'db'; M = 'Program' },
        @{ D = 'templates'; M = 'Program' }, @{ D = 'previous'; M = 'Program' },
        @{ D = 'config'; M = 'Private' }, @{ D = 'secrets'; M = 'Private' }, @{ D = 'data'; M = 'Private' }, @{ D = 'logs'; M = 'Private' }
    )
    foreach ($x in $plan) {
        $p = Join-Path $Root $x.D
        if (-not (Test-Path $p)) { continue }
        if (-not $Force -and (Get-Acl -LiteralPath $p).AreAccessRulesProtected) { continue }
        $m = $x.M
        Invoke-Act "ACL $($x.D) ($m)" { Set-InstallAcl $p $m }
    }
}
