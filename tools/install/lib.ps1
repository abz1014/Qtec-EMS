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
$script:MinOwnPasswordLength = 16                    # answer H6
$script:BackupTask = 'QtecEMS-DB-Backup'
$script:BackupAccount = 'svc-qtec-backup'            # answer H1 (workgroup PC)
$script:BackupSecretName = 'secrets\db-backup-password.txt'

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

# A random password for the application database login (answer 155). Letters and digits only, so it is safe in
# a SQL literal, a file and a connection string. Uses the operating system's random number generator, and
# throws away values that would make the choice uneven. Never print the result.
function New-RandomPassword {
    param([ValidateRange(24, 128)][int]$Length = 32)
    $chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'   # 56 characters, none that look alike
    $limit = 256 - (256 % $chars.Length)
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    try {
        $sb = New-Object Text.StringBuilder
        $buf = New-Object byte[] 1
        while ($sb.Length -lt $Length) {
            $rng.GetBytes($buf)
            if ($buf[0] -lt $limit) { $null = $sb.Append($chars[$buf[0] % $chars.Length]) }
        }
        return $sb.ToString()
    } finally { $rng.Dispose() }
}

# What the installer does with the password of the application login (answers 155 and 192). Pure decision, no I/O.
#   Create : the login does not exist yet. Source: file (-DbPasswordFile), stored (secrets\db-password.txt), generated.
#   Keep   : the login exists and the stored password is kept.
#   Store  : the login exists, nothing is stored, and the password in the file works for the login: it is stored as it is.
#   Alter  : the password of an existing login is changed. Only with -ResetDbPassword. Source: file or generated.
#   Refuse : the password of an existing login would change (or is not known) and -ResetDbPassword was not given.
function Get-DbPasswordPlan {
    param([bool]$RoleExists, [bool]$HaveStored, [bool]$FileGiven, [bool]$FileSameAsStored, [bool]$FileWorksForLogin, [bool]$Reset)
    if (-not $RoleExists) {
        $src = if ($FileGiven) { 'file' } elseif ($HaveStored) { 'stored' } else { 'generated' }
        return [pscustomobject]@{ Action = 'Create'; Source = $src; Reason = '' }
    }
    if ($Reset) {
        return [pscustomobject]@{ Action = 'Alter'; Source = $(if ($FileGiven) { 'file' } else { 'generated' }); Reason = '' }
    }
    if ($HaveStored -and -not $FileGiven) { return [pscustomobject]@{ Action = 'Keep'; Source = 'stored'; Reason = '' } }
    if ($HaveStored -and $FileSameAsStored) { return [pscustomobject]@{ Action = 'Keep'; Source = 'stored'; Reason = '' } }
    if ($HaveStored) {
        return [pscustomobject]@{ Action = 'Refuse'; Source = ''; Reason = 'the password in -DbPasswordFile is not the stored password, so installing would change the password of an existing database login' }
    }
    if ($FileGiven -and $FileWorksForLogin) { return [pscustomobject]@{ Action = 'Store'; Source = 'file'; Reason = '' } }
    if ($FileGiven) {
        return [pscustomobject]@{ Action = 'Refuse'; Source = ''; Reason = 'the database login exists, no password is stored, and the password in -DbPasswordFile could not be verified: the login did not accept it, or pg_hba.conf does not let it connect to the database used for the check' }
    }
    return [pscustomobject]@{ Action = 'Refuse'; Source = ''; Reason = 'the database login exists and no password for it is stored in secrets\db-password.txt' }
}

# ------------------------------------------------------------------ hashing
# SHA-256 computed directly (Get-FileHash returns nothing under -WhatIf in Windows PowerShell 5.1). Upper-case hex.
function Get-Sha256Hex([string]$Path) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        $fs = [IO.File]::OpenRead($Path)
        try { $bytes = $sha.ComputeHash($fs) } finally { $fs.Dispose() }
    } finally { $sha.Dispose() }
    return ([BitConverter]::ToString($bytes) -replace '-', '')
}

function Test-SameFile([string]$A, [string]$B) {
    if (-not ((Test-Path -LiteralPath $A) -and (Test-Path -LiteralPath $B))) { return $false }
    return (Get-Sha256Hex $A) -eq (Get-Sha256Hex $B)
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
    $a = @($Path, '/inheritance:r', '/grant:r') + $grants
    $null = Invoke-Native 'icacls.exe' $a -Fail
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
    # these values go into a command line: allow only plain names and addresses (no spaces, quotes, leading dash)
    if ($HostName -notmatch '^[A-Za-z0-9][A-Za-z0-9._:\[\]-]{0,252}$') { throw "invalid database host name: $HostName" }
    foreach ($n in $User, $Db) { if ($n -notmatch '^[A-Za-z_][A-Za-z0-9_]{0,62}$') { throw "invalid database name or user: $n" } }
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

# First lines of any SQL that carries a password: keep it out of the server log (needs a superuser session).
$script:QuietSql = "SET log_statement = 'none'; SET log_min_error_statement = 'panic'; SET log_min_duration_statement = -1;`n"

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

# Works out the password of the application login: reads the stored and the given password, decides (Get-DbPasswordPlan),
# throws the refusal (answer 192), and returns @{ Plan; Password }. Never prints. Password is $null only for -Preview cases
# where nothing is known; a preview uses 'whatif-placeholder' instead of making a random one.
#   $SecretState : 'present' | 'absent' | 'denied' (Get-PathState of secrets\db-password.txt)
#   $Probe       : scriptblock { param($Password) } that logs in as the application login and throws when it cannot
function Resolve-DbPassword {
    param(
        [bool]$RoleExists, [string]$SecretState, [string]$SecretFile, [string]$DbPasswordFile,
        [string]$DbUser, [bool]$Reset, [bool]$Preview, [scriptblock]$Probe,
        [string]$SecretName = 'secrets\db-password.txt', [string]$ResetSwitch = '-ResetDbPassword'
    )
    $haveStored = ($SecretState -eq 'present') -or ($SecretState -eq 'denied')
    $storedPw = if ($SecretState -eq 'present') { Read-SecretValue $SecretFile '' } else { $null }
    $filePw = if ($DbPasswordFile) { Read-SecretValue $DbPasswordFile '' } else { $null }
    $same = [bool]($DbPasswordFile -and (($null -eq $storedPw) -or ($filePw -ceq $storedPw)))
    $works = $false
    if ($RoleExists -and $DbPasswordFile -and -not $haveStored -and -not $Reset) {
        try { & $Probe $filePw; $works = $true } catch { $works = $false }
    }
    $plan = Get-DbPasswordPlan -RoleExists $RoleExists -HaveStored $haveStored -FileGiven ([bool]$DbPasswordFile) `
        -FileSameAsStored $same -FileWorksForLogin $works -Reset $Reset
    if ($plan.Action -eq 'Refuse') {
        throw "refusing to change the database login '$DbUser': $($plan.Reason.Replace('secrets\db-password.txt', $SecretName)). Other tools may use this login, so the database and the services were not changed. To set a new password anyway, run again with $ResetSwitch (the new password is stored in $SecretName, and every other tool that uses '$DbUser' must be given it)."
    }
    # answer H6: a password the user brings needs at least 16 characters. A stored password that is kept is not
    # measured (answer H4: existing sites keep their settings), but it is tested against the database below.
    if ($plan.Source -eq 'file' -and $filePw.Length -lt $script:MinOwnPasswordLength) {
        throw "the password in -DbPasswordFile is too short: an own password needs at least $($script:MinOwnPasswordLength) characters. Leave -DbPasswordFile out and the installer makes a strong one. Nothing was changed."
    }
    $pw = switch ($plan.Source) {
        'file'      { $filePw }
        'stored'    { if ($null -ne $storedPw) { $storedPw } else { 'whatif-placeholder' } }
        'generated' { if ($Preview) { 'whatif-placeholder' } else { New-RandomPassword } }
        default     { $null }
    }
    if ($null -eq $pw -and $plan.Action -eq 'Keep') { $pw = if ($null -ne $storedPw) { $storedPw } else { 'whatif-placeholder' } }
    # answer H6: a kept password is tested against the database before anything is stopped or changed
    if ($RoleExists -and $plan.Action -eq 'Keep' -and $null -ne $storedPw) {
        try { $null = & $Probe $storedPw }
        catch {
            throw "the password stored in $SecretName does not work for the database login '$DbUser' (or pg_hba.conf does not let it connect for the check). The database and the services were not changed. Put the login's real password back, or run again with $ResetSwitch to set and store a new one."
        }
    }
    return [pscustomobject]@{ Plan = $plan; Password = $pw }
}

# Carries out the plan in a safe order. A NEW password is stored BEFORE the login is created (a failure later leaves a stored
# password and no login, which the next run repairs); for an existing login the database is changed first and the file second.
# The three actions are scriptblocks so a test can record the order. Each gets the password as its argument.
function Save-DbPassword {
    param($Resolved, [scriptblock]$StoreSecret, [scriptblock]$CreateRole, [scriptblock]$AlterRole, [scriptblock]$Note,
        [string]$SecretName = 'secrets\db-password.txt', [string]$ResetSwitch = '-ResetDbPassword')
    $plan = $Resolved.Plan; $pw = $Resolved.Password
    $mustStore = ($plan.Action -in @('Create', 'Alter', 'Store')) -and ($plan.Source -ne 'stored')
    if ($mustStore -and $plan.Action -eq 'Create') { & $StoreSecret $pw }
    if ($plan.Action -eq 'Create') { & $CreateRole $pw }
    elseif ($plan.Action -eq 'Alter') { & $AlterRole $pw }
    elseif ($Note) { & $Note }
    if ($mustStore -and $plan.Action -ne 'Create') {
        try { & $StoreSecret $pw }
        catch {
            if ($plan.Action -eq 'Alter') {
                throw "the password of the database login WAS changed, but storing it in $SecretName failed ($($_.Exception.Message)). The stored password may no longer match the login: run this script again with $ResetSwitch to set and store a new one."
            }
            throw
        }
    }
}

# Answer 164: a different version is never installed over an existing one with install.ps1 (upgrade.ps1 takes a backup).
# Returns $null when it is fine (nothing installed, or the same version: a repair), else the text of the refusal.
function Get-VersionConflict([string]$Root, [string]$ReleaseVersion) {
    $vf = Join-Path $Root 'VERSION.json'
    if ((Get-PathState $vf) -ne 'present') { return $null }
    $cur = try { "$((Get-Content -LiteralPath $vf -Raw | ConvertFrom-Json).version)" } catch { '' }
    if (-not $cur -or $cur -eq $ReleaseVersion) { return $null }
    return "version $cur is installed in $Root and this release is $ReleaseVersion. install.ps1 does not put a different version over an existing one: use upgrade.ps1 (it takes a backup first and can put the old program files back). Nothing was changed."
}

# Answer 193: the health check must report the release version, not the 0.1.0 of package.json. build-release.ps1 writes the
# version taken from the git tag (git describe) into the version field of the deployed api\package.json, which is what the
# API reads. Only that one field changes. Returns the new text.
function Set-PackageJsonVersion([string]$Text, [string]$Version) {
    if ($Version -notmatch '^[A-Za-z0-9][A-Za-z0-9._+-]{0,99}$') { throw "the release version '$Version' has characters that do not belong in a version" }
    $re = New-Object Text.RegularExpressions.Regex('("version"\s*:\s*")[^"]*(")')
    if (-not $re.IsMatch($Text)) { throw 'package.json has no "version" field' }
    return $re.Replace($Text, ('${1}' + $Version + '${2}'), 1)
}

# Node.js 22 or newer (the API needs it). Returns $null when the text of "node --version" is fine, else the problem.
function Get-NodeVersionProblem([string]$VersionText, [int]$MinMajor = 22) {
    if ("$VersionText" -notmatch '^v(\d+)\.\d+\.\d+') { return "not a Node.js version: '$VersionText'" }
    if ([int]$Matches[1] -lt $MinMajor) { return "Node.js $MinMajor or newer is needed, found: $VersionText" }
    return $null
}

# The bundled Node.js of a release folder (answer 156): node\node.exe, or $null for a release without one.
function Get-BundledNode([string]$Release) {
    $n = Join-Path $Release 'node\node.exe'
    if (Test-Path -LiteralPath $n) { return $n }
    return $null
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
        if ((Get-Sha256Hex $f) -ne $Matches[1].ToUpper()) { $problems += "changed: $($Matches[2])" }
    }
    return $problems
}

# robocopy wrapper: exit codes 0-7 are success. -Mirror deletes files not in the source.
function Copy-Tree {
    param([string]$From, [string]$To, [switch]$Mirror, [switch]$Force)
    $null = New-Item -ItemType Directory -Force -Path $To
    $a = @($From, $To, '/E', '/NFL', '/NDL', '/NJH', '/NJS', '/NP', '/R:2', '/W:2')
    if ($Mirror) { $a = @($From, $To, '/MIR', '/NFL', '/NDL', '/NJH', '/NJS', '/NP', '/R:2', '/W:2') }
    # also files that look the same (size and time): one damaged by a power cut must be replaced
    # (/IM: same size and time but changed since; without it robocopy leaves such a file)
    if ($Force) { $a += '/IS', '/IT', '/IM' }
    $r = Invoke-Native 'robocopy.exe' $a
    # an older robocopy may not know /IM (it then says Invalid Parameter #n : "/IM" and copies nothing). Without that
    # switch it has no "changed" class, and /IS takes those files too. Exit 16 also means other errors: not repeated.
    if ($r.Code -eq 16 -and $a -contains '/IM' -and "$($r.Out)" -match '"/IM"') { $r = Invoke-Native 'robocopy.exe' @($a | Where-Object { $_ -ne '/IM' }) }
    if ($r.Code -ge 8) { throw "robocopy $From -> $To failed (exit $($r.Code)): $($r.Out)" }
}

# ----------------------------------------------------------------- services
function Get-ServiceImagePath([string]$Name) {
    $k = "HKLM:\SYSTEM\CurrentControlSet\Services\$Name"
    if (-not (Test-Path $k)) { return $null }
    return "$((Get-ItemProperty $k).ImagePath)" -replace '"', ''
}

# Stops the EMS services that are running (collector first, then the API). Safe to call again. In a -WhatIf preview the
# services keep running, so each stop is announced once only.
$script:StopAnnounced = @{}
function Stop-EmsServices {
    foreach ($n in @($script:CollectorService, $script:ApiService)) {
        $s = Get-Service -Name $n -ErrorAction SilentlyContinue
        if ($s -and $s.Status -ne 'Stopped') {
            if ($WhatIfPreference -and $script:StopAnnounced[$n]) { continue }
            $script:StopAnnounced[$n] = $true
            $note = if ($n -eq $script:ApiService) { ' (it can take up to about 40 s to finish)' } else { '' }
            Invoke-Act "stop service $n$note" { Stop-ServiceWait $n 90 }
        }
    }
}

# Does a path exist and can this account read it? Returns 'present', 'absent' or 'denied' (never an error).
# On a private folder this account cannot look into, a missing file also comes back as "access denied" from Windows,
# and an existing file may be visible but not readable: both are 'denied'. (Test-Path under -ErrorAction Stop turns
# these into a bare "Access is denied" error.)
function Get-PathState([string]$Path) {
    try {
        $a = [IO.File]::GetAttributes($Path)
        if (-not ($a -band [IO.FileAttributes]::Directory)) {
            $fs = [IO.File]::Open($Path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete)
            $fs.Dispose()
        }
        return 'present'
    }
    catch [IO.FileNotFoundException] { return 'absent' }
    catch [IO.DirectoryNotFoundException] { return 'absent' }
    catch { return 'denied' }
}

# Get-NetTCPConnection loads the NetTCPIP module, which prints "New Alias" lines under -WhatIf. Load it quietly.
function Import-NetTcpModule {
    # loading a module is not a change of the PC; the module creates its aliases under the session preference
    $saved = $global:WhatIfPreference
    try { $global:WhatIfPreference = $false; Import-Module NetTCPIP -Global -ErrorAction SilentlyContinue }
    finally { $global:WhatIfPreference = $saved }
}

# Answer 208: creates an EMPTY file that only SYSTEM, Administrators and the account running this script can open (no
# inherited entries), so the text written into it afterwards is never readable by other users. The ACL is set through
# the file handle's own security object, not by a path-based tool, so there is no moment when it is open.
function New-PrivateTempFile([string]$Path) {
    $me = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $sec = New-Object Security.AccessControl.FileSecurity
    $sec.SetAccessRuleProtection($true, $false)
    foreach ($sid in @($script:SidSystem, $script:SidAdmins, $me.Value)) {
        $id = New-Object Security.Principal.SecurityIdentifier($sid)
        $sec.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($id, [Security.AccessControl.FileSystemRights]::FullControl, [Security.AccessControl.AccessControlType]::Allow)))
    }
    $fs = New-Object IO.FileStream($Path, [IO.FileMode]::CreateNew, [Security.AccessControl.FileSystemRights]::FullControl, [IO.FileShare]::None, 4096, [IO.FileOptions]::None, $sec)
    $fs.Dispose()
    (New-Object IO.FileInfo($Path)).SetAccessControl($sec)   # set again with the explicit "no inheritance" flag, whatever the create call did
}

# Runs collector.exe validate on a site.yaml BEFORE anything changes. The file points templates_dir at the install
# folder, which does not hold the templates yet on a fresh install, so a temporary copy of the file points it at
# the release's templates folder. The copy has no password in it (only the path of the password file).
function Test-CollectorConfig {
    param([string]$Release, [string]$Config)
    $exe = Join-Path $Release 'bin\collector.exe'
    $tmp = Join-Path ([IO.Path]::GetTempPath()) ("site-check-{0}.yaml" -f [guid]::NewGuid().ToString('N'))
    try {
        $text = [IO.File]::ReadAllText($Config)
        $tpl = (Join-Path $Release 'templates').Replace('\', '/')
        $text = [regex]::Replace($text, '(?m)^(\s*templates_dir\s*:).*$', ('${1} "' + $tpl + '"'))
        New-PrivateTempFile $tmp   # answer 208: the file exists, with its private access list, before the text is written
        [IO.File]::WriteAllText($tmp, $text, (New-Object Text.UTF8Encoding($false)))
        $v = Invoke-Native $exe @('validate', '-config', $tmp)
        if ($v.Code -ne 0) { throw "the collector config $Config is not valid (collector.exe validate): $("$($v.Out)".Replace($tmp, $Config))" }
    } finally { Remove-Item -LiteralPath $tmp -Force -WhatIf:$false -Confirm:$false -ErrorAction SilentlyContinue }   # also in a -WhatIf preview: the copy holds addresses and the DB user
}

function Stop-ServiceWait([string]$Name, [int]$Seconds) {
    $s = Get-Service -Name $Name -ErrorAction SilentlyContinue
    if (-not $s -or $s.Status -eq 'Stopped') { return }
    Stop-Service -Name $Name -Force
    $s.WaitForStatus('Stopped', [TimeSpan]::FromSeconds($Seconds))
}

# Where the API answers on this PC, from its settings: https when it serves TLS itself (TLS_CERT_FILE), the
# host from API_HOST (a wildcard address means "this PC": 127.0.0.1), the port from API_PORT.
function Get-ApiHealthUrl([System.Collections.IDictionary]$Settings, [string]$DefaultPort = '3000') {
    $scheme = if ($Settings['TLS_CERT_FILE']) { 'https' } else { 'http' }
    $h = "$($Settings['API_HOST'])".Trim().Trim('[', ']')
    if (-not $h -or $h -in @('0.0.0.0', '::', 'localhost')) { $h = '127.0.0.1' }
    if ($h.Contains(':')) { $h = "[$h]" }
    $port = if ($Settings['API_PORT']) { $Settings['API_PORT'] } else { $DefaultPort }
    return "${scheme}://${h}:${port}/api/v1/health"
}

function Wait-HttpOk {
    param([string]$Url, [int]$Seconds)
    # a local check of our own service: its certificate is for the site name, not for this address
    $oldCb = [Net.ServicePointManager]::ServerCertificateValidationCallback
    if ($Url.StartsWith('https')) {
        [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
        [Net.ServicePointManager]::ServerCertificateValidationCallback = { $true }
    }
    try { return (Wait-HttpOkInner $Url $Seconds) } finally { [Net.ServicePointManager]::ServerCertificateValidationCallback = $oldCb }
}

function Wait-HttpOkInner {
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
    param([string]$Release, [string]$Root, [switch]$Force)
    foreach ($e in 'collector.exe', 'apihost.exe') {
        $src = Join-Path $Release "bin\$e"; $dst = Join-Path $Root "bin\$e"
        if (-not (Test-SameFile $src $dst)) {
            Invoke-Act "copy bin\$e" { Copy-Item -LiteralPath $src -Destination $dst -Force }
        }
    }
    Invoke-Act 'copy api (mirror: old files not in the release are removed)' { Copy-Tree (Join-Path $Release 'api') (Join-Path $Root 'api') -Mirror -Force:$Force }
    Invoke-Act 'copy web (mirror)' { Copy-Tree (Join-Path $Release 'web') (Join-Path $Root 'web') -Mirror -Force:$Force }
    if (Get-BundledNode $Release) { Invoke-Act 'copy the bundled Node.js (node\node.exe)' { Copy-Tree (Join-Path $Release 'node') (Join-Path $Root 'node') -Mirror -Force:$Force } }
    Invoke-Act 'copy database scripts and migrations (mirror)' { Copy-Tree (Join-Path $Release 'db') (Join-Path $Root 'db') -Mirror -Force:$Force }
    Invoke-Act 'copy meter templates (templates you added yourself are kept)' { Copy-Tree (Join-Path $Release 'templates') (Join-Path $Root 'templates') -Force:$Force }
    Invoke-Act 'copy VERSION.json' { Copy-Item -LiteralPath (Join-Path $Release 'VERSION.json') -Destination (Join-Path $Root 'VERSION.json') -Force }
    $cli = Join-Path $Release 'install\ems-cli.ps1'
    if (Test-Path $cli) { Invoke-Act 'copy bin\ems-cli.ps1' { Copy-Item -LiteralPath $cli -Destination (Join-Path $Root 'bin\ems-cli.ps1') -Force } }
    Invoke-Act 'set the owner of the program files to Administrators (some PCs make the creating user the owner)' {
        foreach ($f in 'bin', 'api', 'web', 'db', 'node', 'templates') { Set-AdminOwnerTree (Join-Path $Root $f) }
        Set-AdminOwner (Join-Path $Root 'VERSION.json')
    }
}

# ------------------------------------------------- trusted folders (D-1 review)
# The install root sits under ProgramData, where ordinary users can create folders. A folder that someone else
# created or can write to must never be trusted: the services run as LocalSystem and start programs from it.
# A path is trusted when its OWNER is SYSTEM or Administrators, no Allow entry gives a write-type right to anyone
# else (CREATOR OWNER entries only apply to children and are allowed), and it is not a junction or symbolic link.
# For private folders (config, secrets, data, logs) nobody else may read either.
#   program folders (bin, api, web, db, previous): their content comes from the release, so a folder with ANY
#       problem inside is moved aside (quarantine\<time>\<name>) and made again, locked and empty.
#   data folders (config, secrets, data, logs, templates): content is kept. If any item is owned by someone else, or
#       is a link, the installer REFUSES. Otherwise the folder's own ACL is replaced and every item below it is reset
#       to inherit again (this also drops entries somebody added to a single file).
$script:SidCreatorOwner = 'S-1-3-0'
$script:ExtraTrust = @()    # test hook only (Initialize-InstallLayout -AlsoTrustSid): the test account's own SID
$script:WriteRights = [Security.AccessControl.FileSystemRights]'WriteData, AppendData, WriteExtendedAttributes, WriteAttributes, Delete, DeleteSubdirectoriesAndFiles, ChangePermissions, TakeOwnership'
$script:ReadRights = [Security.AccessControl.FileSystemRights]'ReadData, ListDirectory, ExecuteFile, Traverse'

function ConvertTo-SidString($Identity) {
    try { return $Identity.Translate([Security.Principal.SecurityIdentifier]).Value } catch { return "$Identity" }
}

# A SID as "DOMAIN\name (S-1-...)" so a person can tell who it is; the bare SID when Windows cannot translate it.
function ConvertTo-AccountName([string]$Sid) {
    try { return "$((New-Object Security.Principal.SecurityIdentifier($Sid)).Translate([Security.Principal.NTAccount]).Value) ($Sid)" } catch { return $Sid }
}

# First problem below $Path, never following a link. Reads only. Returns $null when the tree is clean, or an object
# with Kind = 'link' (a junction or symbolic link) or 'noaccess' (a folder this account cannot list, so it cannot be
# checked) and the Path.
function Find-LinkInTree([string]$Path) {
    $stack = New-Object Collections.Generic.Stack[string]
    $stack.Push($Path)
    while ($stack.Count -gt 0) {
        $dir = $stack.Pop()
        try { $kids = @((New-Object IO.DirectoryInfo($dir)).EnumerateFileSystemInfos()) } catch { return [pscustomobject]@{ Kind = 'noaccess'; Path = $dir } }
        foreach ($k in $kids) {
            if ($k.Attributes -band [IO.FileAttributes]::ReparsePoint) { return [pscustomobject]@{ Kind = 'link'; Path = $k.FullName } }
            if ($k.Attributes -band [IO.FileAttributes]::Directory) { $stack.Push($k.FullName) }
        }
    }
    return $null
}

# Deletes one top-level install folder (uninstall), but never one that is a link or holds a link anywhere inside:
# a recursive delete could go through it and remove the real folders behind it. A folder this account cannot look into
# cannot be checked: in a non-elevated -WhatIf preview that is only reported ("not checked", in
# $script:UncheckedFolders); in any other run the delete is refused (fail safe) with that reason. Refused folders are
# collected in $script:RefusedFolders.
$script:RefusedFolders = @()
$script:UncheckedFolders = @()
function Remove-InstallFolder([string]$p) {
    if (Test-IsLink $p) { Write-Warn "$p is a junction or link: not deleted (delete the link itself by hand)"; $script:RefusedFolders += $p; return }
    if (-not (Test-Path -LiteralPath $p)) { return }
    $inner = Find-LinkInTree $p
    if ($inner -and $inner.Kind -eq 'noaccess') {
        if ($WhatIfPreference -and -not (Test-Elevated)) {
            Write-Info "$p : not checked for links (cannot look inside $($inner.Path): run elevated for a full preview)"
            $script:UncheckedFolders += $p
        } else {
            Write-Warn "cannot check $($inner.Path): no access (run in an elevated PowerShell). $p was not deleted."
            $script:RefusedFolders += $p
        }
        return
    }
    if ($inner) { Write-Warn "$p holds a junction or link ($($inner.Path)): not deleted. Remove that link by hand (rmdir), then run again."; $script:RefusedFolders += $p; return }
    Invoke-Act "delete $p" { Remove-Item -LiteralPath $p -Recurse -Force }
}
# $Acl is a FileSystemSecurity (Get-Acl result or an in-memory DirectorySecurity, so the logic is testable).
# -Private also refuses read access for any other account. Returns an array of problems; empty = trusted.
function Get-AclTrustProblems($Acl, [switch]$Private) {
    $problems = @()
    $ok = @($script:SidSystem, $script:SidAdmins) + @($script:ExtraTrust)
    $owner = ConvertTo-SidString $Acl.GetOwner([Security.Principal.SecurityIdentifier])
    if ($owner -notin $ok) { $problems += "owner is $(ConvertTo-AccountName $owner), not SYSTEM or Administrators" }
    foreach ($r in $Acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
        if ($r.AccessControlType -ne 'Allow') { continue }
        $sid = $r.IdentityReference.Value
        if ($sid -in $ok -or $sid -eq $script:SidCreatorOwner) { continue }
        if (($r.FileSystemRights -band $script:WriteRights) -ne 0) { $problems += "$sid has write rights ($($r.FileSystemRights))" }
        elseif ($Private -and ($r.FileSystemRights -band $script:ReadRights) -ne 0) { $problems += "$sid can read a private item" }
    }
    return $problems
}

# test seam: the ACL of a file or folder
function Get-EntryAcl($Info) { return $Info.GetAccessControl() }

# An unreadable item or a link becomes a problem, never an exception.
function Get-ItemTrustProblems($Info, [switch]$Private) {
    if ($Info.Attributes -band [IO.FileAttributes]::ReparsePoint) { return @('is a junction or symbolic link') }
    try { $acl = Get-EntryAcl $Info } catch { return @("cannot read its permissions: $($_.Exception.Message)") }
    return @(Get-AclTrustProblems $acl -Private:$Private)
}

# Everything below $Path (junctions and links are reported, never followed). Returns @{ Path; Problems } items with
# at least one problem.
function Get-TreeTrustProblems([string]$Path, [switch]$Private) {
    $found = @()
    $stack = New-Object Collections.Generic.Stack[IO.DirectoryInfo]
    $stack.Push((New-Object IO.DirectoryInfo($Path)))
    while ($stack.Count -gt 0) {
        $d = $stack.Pop()
        try { $kids = @($d.EnumerateFileSystemInfos()) } catch { $found += @{ Path = $d.FullName; Problems = @("cannot list: $($_.Exception.Message)") }; continue }
        foreach ($k in $kids) {
            $p = @(Get-ItemTrustProblems $k -Private:$Private)
            if ($p.Count -gt 0) { $found += @{ Path = $k.FullName; Problems = $p } }
            if (($k.Attributes -band [IO.FileAttributes]::Directory) -and -not ($k.Attributes -band [IO.FileAttributes]::ReparsePoint)) { $stack.Push($k) }
        }
    }
    return $found
}

# Problems of the folder itself (not its content).
function Get-FolderTrustProblems([string]$Path, [switch]$Private) {
    return @(Get-ItemTrustProblems (New-Object IO.DirectoryInfo($Path)) -Private:$Private)
}

function Test-FatalProblem([string[]]$Problems) {
    return @($Problems | Where-Object { $_ -like 'owner is*' -or $_ -like 'is a junction*' -or $_ -like 'cannot *' }).Count -gt 0
}

# Builds the protected ACL of an install folder. Private: SYSTEM and Administrators full. Program: plus Users read+execute.
function New-InstallSecurity {
    param([ValidateSet('Private', 'Program')][string]$Mode, [switch]$SetOwner)
    $fs = [Security.AccessControl.FileSystemRights]
    $inh = [Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
    $none = [Security.AccessControl.PropagationFlags]::None
    $allow = [Security.AccessControl.AccessControlType]::Allow
    $sec = New-Object Security.AccessControl.DirectorySecurity
    $sec.SetAccessRuleProtection($true, $false)
    $full = @($script:SidSystem, $script:SidAdmins) + @($script:ExtraTrust)
    foreach ($s in $full) {
        $sid = New-Object Security.Principal.SecurityIdentifier($s)
        $sec.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($sid, $fs::FullControl, $inh, $none, $allow)))
    }
    if ($Mode -eq 'Program') {
        $usr = New-Object Security.Principal.SecurityIdentifier($script:SidUsers)
        $sec.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($usr, [Security.AccessControl.FileSystemRights]'ReadAndExecute, Synchronize', $inh, $none, $allow)))
    }
    if ($SetOwner) { $sec.SetOwner((New-Object Security.Principal.SecurityIdentifier($script:SidAdmins))) }
    return $sec
}

# Creates a folder that is locked from its first moment (the protected ACL is part of the create call, so there
# is no time in which it inherits the open ProgramData ACL), then checks the result: if someone created the folder
# in the meantime, Create() succeeds without applying the ACL, so owner and entries are verified again.
function New-LockedFolder {
    param([string]$Path, [ValidateSet('Private', 'Program')][string]$Mode, [switch]$SkipOwner)
    $parent = Split-Path -Parent $Path
    if (-not (Test-Path -LiteralPath $parent)) { $null = New-Item -ItemType Directory -Force -Path $parent }
    $sec = New-InstallSecurity -Mode $Mode -SetOwner:(-not $SkipOwner)
    (New-Object IO.DirectoryInfo($Path)).Create($sec)
    $p = @(Get-FolderTrustProblems $Path -Private:($Mode -eq 'Private'))
    if ($p.Count -gt 0) { throw "the new folder $Path is not what was asked for ($($p -join '; ')): another account may have created it first. Remove it as Administrator and run again." }
}

# test seam: called with each path right before the walk checks and handles it (lets a test swap in a junction)
$script:WalkHook = $null

# Top-down walk below $Path that NEVER follows a junction or symbolic link. For each directory below the start, the
# action runs before its children are listed; for each file, the action runs one at a time. Right before every item the
# attributes are read again: an item that has become a link since the scan makes the walk stop with an error, before
# anything is changed on it. $Action gets (path, isDirectory).
function Invoke-TreeWalk {
    param([string]$Path, [scriptblock]$Action)
    $stack = New-Object Collections.Generic.Stack[string]
    $stack.Push($Path)
    while ($stack.Count -gt 0) {
        $dir = $stack.Pop()
        if ($dir -ne $Path) {
            if ($script:WalkHook) { & $script:WalkHook $dir }
            $di = New-Object IO.DirectoryInfo($dir)
            if ($di.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "$dir has become a junction or link: stopped before changing anything behind it" }
            & $Action $dir $true
        }
        foreach ($kid in @((New-Object IO.DirectoryInfo($dir)).EnumerateFileSystemInfos())) {
            $kp = $kid.FullName
            if ($script:WalkHook) { & $script:WalkHook $kp }
            $kid.Refresh()
            if ($kid.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "$kp is a junction or link: stopped before changing anything behind it" }
            if ($kid.Attributes -band [IO.FileAttributes]::Directory) { $stack.Push($kp) } else { & $Action $kp $false }
        }
    }
}

# One item: turns inheritance on and removes every explicit entry (the entries then come from the parent again).
function Reset-ItemAcl([string]$Path, [bool]$IsDir) {
    $info = if ($IsDir) { New-Object IO.DirectoryInfo($Path) } else { New-Object IO.FileInfo($Path) }
    $acl = $info.GetAccessControl([Security.AccessControl.AccessControlSections]::Access)
    $acl.SetAccessRuleProtection($false, $false)
    foreach ($id in @($acl.GetAccessRules($true, $false, [Security.Principal.SecurityIdentifier]) | ForEach-Object { $_.IdentityReference } | Select-Object -Unique)) { $acl.PurgeAccessRules($id) }
    $info.SetAccessControl($acl)
}

# Replaces the folder's own ACL (no owner change), then walks everything below it top-down (see Invoke-TreeWalk) and
# makes each item inherit again: foreign explicit entries on single files are dropped and no item is left with an
# empty ACL. icacls /T is not used: it follows junctions.
function Reset-LockedFolder {
    param([string]$Path, [ValidateSet('Private', 'Program')][string]$Mode)
    (New-Object IO.DirectoryInfo($Path)).SetAccessControl((New-InstallSecurity -Mode $Mode))
    Invoke-TreeWalk $Path { param($p, $isDir) Reset-ItemAcl $p $isDir }
}

# Some PCs make the creating user the owner of new files (policy). Folders and files must be owned by SYSTEM or
# Administrators, or the next run would refuse them, so the installer sets the owner on what it writes itself.
# Needs elevation (an account cannot give a file to the Administrators group otherwise); without it this does nothing.
function Set-AdminOwner {
    param([string]$Path, [string]$Sid = $script:SidAdmins)
    if ($Sid -eq $script:SidAdmins -and -not (Test-Elevated)) { return }
    if (-not (Test-Path -LiteralPath $Path)) { return }
    $info = Get-Item -LiteralPath $Path -Force
    if ($info.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "$Path is a junction or link" }
    $acl = $info.GetAccessControl([Security.AccessControl.AccessControlSections]::Owner)
    $cur = ConvertTo-SidString $acl.GetOwner([Security.Principal.SecurityIdentifier])
    if ($cur -in @($script:SidSystem, $script:SidAdmins, $Sid)) { return }
    $acl.SetOwner((New-Object Security.Principal.SecurityIdentifier($Sid)))
    $info.SetAccessControl($acl)
}

# A folder tree (not following links) and everything in it.
function Set-AdminOwnerTree {
    param([string]$Path, [string]$Sid = $script:SidAdmins)
    if (-not (Test-Path -LiteralPath $Path)) { return }
    Set-AdminOwner $Path $Sid
    if (Test-Path -LiteralPath $Path -PathType Container) {
        Invoke-TreeWalk $Path { param($p, $isDir) Set-AdminOwner $p $Sid }
    }
}

# Moves an item (a folder, a file, or a link itself) into quarantine\<stamp>\<Group>\ without following it.
function Move-ToQuarantine {
    param([string]$Root, [string]$Stamp, [string]$Group, [string]$From, [switch]$SkipOwner)
    $qr = Join-Path $Root 'quarantine'
    if (-not (Test-Path -LiteralPath $qr)) { New-LockedFolder -Path $qr -Mode Private -SkipOwner:$SkipOwner }
    $qs = Join-Path $qr $Stamp
    if (-not (Test-Path -LiteralPath $qs)) { New-LockedFolder -Path $qs -Mode Private -SkipOwner:$SkipOwner }
    $qg = Join-Path $qs $Group
    if (-not (Test-Path -LiteralPath $qg)) { New-LockedFolder -Path $qg -Mode Private -SkipOwner:$SkipOwner }
    $to = Join-Path $qg (Split-Path -Leaf $From)
    if (Test-Path -LiteralPath $to) { $to = "$to-$([guid]::NewGuid().ToString('N').Substring(0, 8))" }
    $a = (New-Object IO.FileInfo($From)).Attributes
    if ($a -band [IO.FileAttributes]::Directory) { [IO.Directory]::Move($From, $to) } else { [IO.File]::Move($From, $to) }
}

# Read-only checks of the install root, to run before anything is changed, started or deleted (install, upgrade and
# uninstall): no folder above it is a link, and it is not a link or owned by someone else. Throws when it is not safe.
# True when the path exists and is a junction or symbolic link (it is never followed).
function Test-IsLink([string]$Path) {
    return (Test-Path -LiteralPath $Path) -and [bool]((Get-Item -LiteralPath $Path -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)
}

function Assert-InstallRootSafe([string]$Root) {
    # Nothing below is touched until the root itself is verified: no folder above it is a link, and it is not a link
    # or owned by someone else. Only reads happen here. A child is never checked or changed before its parent.
    $up = $Root
    while ($up) {
        if ((Test-Path -LiteralPath $up) -and ((Get-Item -LiteralPath $up -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw "refusing to use $Root : $up is a junction or symbolic link. Use the real folder as -InstallRoot; nothing was changed."
        }
        $up = Split-Path -Parent $up
    }
    if (Test-Path -LiteralPath $Root) {
        $rootFirst = @(Get-FolderTrustProblems $Root)
        if (Test-FatalProblem $rootFirst) {
            throw "refusing to use $Root : $($rootFirst -join '; '). Another account created this folder, or it is a link, so its content cannot be trusted. Inspect it, and as Administrator remove it or take ownership, then run again."
        }
    }
}

# Makes sure every folder of the install root exists and can be trusted (see the rules above).
#   -Force            lock the root and the data folders again even when nothing is wrong
#   -BeforeQuarantine run before anything is moved aside (the installer stops the services there)
#   -RefuseTamper     (upgrade) never move or re-lock anything: a folder that is not as the installer left it stops
#                     the run with "run install.ps1", which repairs it. Missing folders are still created.
#   -AlsoTrustSid     test hook: the SID of the account running a test, so it runs without elevation
function Initialize-InstallLayout {
    param([string]$Root, [switch]$Force, [switch]$SkipOwner, [switch]$RefuseTamper, [scriptblock]$BeforeQuarantine, [string[]]$AlsoTrustSid = @())
    $script:ExtraTrust = @($AlsoTrustSid)
    try {
        $plan = @(
            @{ D = ''; M = 'Program'; K = 'Root' },
            @{ D = 'config'; M = 'Private'; K = 'Data' }, @{ D = 'secrets'; M = 'Private'; K = 'Data' },
            @{ D = 'data'; M = 'Private'; K = 'Data' }, @{ D = 'logs'; M = 'Private'; K = 'Data' },
            @{ D = 'templates'; M = 'Program'; K = 'Data' },
            @{ D = 'bin'; M = 'Program'; K = 'Program' }, @{ D = 'api'; M = 'Program'; K = 'Program' },
            @{ D = 'web'; M = 'Program'; K = 'Program' }, @{ D = 'db'; M = 'Program'; K = 'Program' }, @{ D = 'node'; M = 'Program'; K = 'Program' },
            @{ D = 'previous'; M = 'Program'; K = 'Program' }
        )
        $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
        $tamper = { param($what) throw "$what. During an upgrade nothing is moved or repaired: run install.ps1 (it moves suspicious items to quarantine and locks the folders again), then upgrade." }
        Assert-InstallRootSafe $Root
        # quarantine\ itself, checked first so that a planted link is named for what it is (its content is suspicious by design and is not scanned; nobody but SYSTEM and
        # Administrators may reach it)
        $qr = Join-Path $Root 'quarantine'
        if (Test-Path -LiteralPath $qr) {
            $qp = @(Get-FolderTrustProblems $qr -Private)
            if (Test-FatalProblem $qp) { throw "refusing to use $qr : $($qp -join '; '). Inspect it, and as Administrator remove it or take ownership, then run again." }
            if ($qp.Count -gt 0) {
                if ($RefuseTamper) { & $tamper "$qr is too open ($($qp -join '; '))" }
                Invoke-Act "lock $qr (Private): $($qp -join '; ')" { (New-Object IO.DirectoryInfo($qr)).SetAccessControl((New-InstallSecurity -Mode Private)) }
            }
        }
        foreach ($x in $plan) {
            $p = if ($x.D) { Join-Path $Root $x.D } else { $Root }
            $m = $x.M; $priv = ($m -eq 'Private'); $name = if ($x.D) { $x.D } else { 'root' }
            if (-not (Test-Path -LiteralPath $p)) {
                Invoke-Act "create locked folder $p ($m)" { New-LockedFolder -Path $p -Mode $m -SkipOwner:$SkipOwner }
                continue
            }
            $own = @(Get-FolderTrustProblems $p -Private:$priv)
            if (Test-FatalProblem $own) {
                throw "refusing to use $p : $($own -join '; '). Another account created this folder, or it is a link, so its content cannot be trusted. Inspect it, and as Administrator remove it or take ownership, then run again."
            }
            if ($x.K -eq 'Root') {
                if ($own.Count -gt 0 -or $Force) {
                    if ($RefuseTamper -and $own.Count -gt 0) { & $tamper "$p is too open ($($own -join '; '))" }
                    Invoke-Act "lock $p ($m)$(if ($own.Count) { ': ' + ($own -join '; ') })" { (New-Object IO.DirectoryInfo($p)).SetAccessControl((New-InstallSecurity -Mode $m)) }
                }
                continue
            }
            $tree = @(Get-TreeTrustProblems $p -Private:$priv)
            if ($x.K -eq 'Program') {
                if ($own.Count -gt 0 -or $tree.Count -gt 0) {
                    $why = (@($own) + @($tree | Select-Object -First 3 | ForEach-Object { "$($_.Path): $($_.Problems -join ', ')" })) -join '; '
                    if ($RefuseTamper) { & $tamper "$p is not as the installer left it ($why)" }
                    Invoke-Act "move $p aside into quarantine and make it again, locked and empty ($why)" {
                        if ($BeforeQuarantine) { & $BeforeQuarantine }
                        Move-ToQuarantine -Root $Root -Stamp $stamp -Group 'program' -From $p -SkipOwner:$SkipOwner
                        New-LockedFolder -Path $p -Mode $m -SkipOwner:$SkipOwner
                    }
                }
                continue
            }
            # data folder
            $fatal = @($tree | Where-Object { Test-FatalProblem $_.Problems })
            if ($fatal.Count -gt 0) {
                throw "refusing to use $p : $($fatal[0].Path) $($fatal[0].Problems -join ', ')$(if ($fatal.Count -gt 1) { " (and $($fatal.Count - 1) more)" }). Inspect it, and as Administrator remove the item or take ownership, then run again."
            }
            if ($own.Count -gt 0 -or $tree.Count -gt 0 -or $Force) {
                if ($RefuseTamper -and ($own.Count -gt 0 -or $tree.Count -gt 0)) { & $tamper "$p is too open ($($own.Count + $tree.Count) item(s))" }
                Invoke-Act "lock $p ($m) and reset the permissions of everything inside ($($own.Count + $tree.Count) item(s) too open)" {
                    Reset-LockedFolder $p $m
                    $again = @(Get-FolderTrustProblems $p -Private:$priv) + @(Get-TreeTrustProblems $p -Private:$priv | ForEach-Object { "$($_.Path): $($_.Problems -join ', ')" })
                    if ($again.Count -gt 0) { throw "could not lock $p : $($again[0..([Math]::Min(2, $again.Count - 1))] -join '; ')" }
                }
            }
        }


        # Anything else in the root (for example a stray node_modules next to api\, which Node would pick up) that
        # someone else owns, that is a link, or that others can write to is moved aside. Harmless extras are left alone.
        $known = @($plan | Where-Object { $_.D } | ForEach-Object { $_.D }) + 'quarantine'
        if (Test-Path -LiteralPath $Root) {
            foreach ($k in @((New-Object IO.DirectoryInfo($Root)).EnumerateFileSystemInfos())) {
                if ($known -contains $k.Name) { continue }
                $kp = @(Get-ItemTrustProblems $k)
                if ($kp.Count -eq 0) { continue }
                if ($RefuseTamper) { & $tamper "$($k.FullName) is not part of the install and is not safe ($($kp -join '; '))" }
                Invoke-Act "move the unexpected item $($k.FullName) aside into quarantine ($($kp -join '; '))" {
                    if ($BeforeQuarantine) { & $BeforeQuarantine }
                    Move-ToQuarantine -Root $Root -Stamp $stamp -Group 'root' -From $k.FullName -SkipOwner:$SkipOwner
                }
            }
        }
    } finally { $script:ExtraTrust = @() }
}

# ------------------------------------------------- service and database state
# 'Running', 'Stopped', ...; '' when the service is not installed or cannot be read.
function Get-ServiceStatusText([string]$Name) {
    $s = Get-Service -Name $Name -ErrorAction SilentlyContinue
    if (-not $s) { return '' }
    return "$($s.Status)"
}

# Checked before anything is stopped. $State is Get-SchemaState: "version/dirty" or $null. Returns $null when fine.
function Get-DatabaseStateProblem([string]$State) {
    if (-not $State) {
        return 'could not read the state of the database (is PostgreSQL running, and can this login connect?). Nothing was stopped or changed.'
    }
    if ($State -match '/(t|true)$') {
        return "the database is marked dirty ($State): an earlier migration stopped half way. Do not install or upgrade over it; ask the developer, or restore a backup (docs\backup-restore.md). Nothing was stopped or changed."
    }
    return $null
}

# Also checked before anything is stopped: a release must know every migration the database already has. Read-only.
function Get-NewerDatabaseProblem([string]$State, [string]$MigrationsDir) {
    $max = 0
    foreach ($f in @(Get-ChildItem -LiteralPath $MigrationsDir -Filter '*.up.sql' -ErrorAction SilentlyContinue)) {
        $v = [int]($f.Name -replace '_.*$', ''); if ($v -gt $max) { $max = $v }
    }
    if ($max -eq 0) { return "this release has no database migrations in $MigrationsDir, so it cannot be compared with the database. Nothing was stopped or changed." }
    $cur = [int](($State -split '/')[0])
    if ($cur -gt $max) { return "the database is at migration $cur, but this release only knows up to ${max}: that would be an older program on a newer database. Use the release that matches the database, or a newer one. Nothing was stopped or changed." }
    return $null
}

# Services that will not start with the PC, for the end of every summary ('' when none).
function Get-ManualStartNote([string]$Root) {
    $m = @(foreach ($n in @($script:ApiService, $script:CollectorService)) { if ((Get-ServiceStartMode $n) -eq 'Manual') { $n } })
    if (-not $m.Count) { return '' }
    $t = "STILL ON MANUAL START: $($m -join ', '). They do NOT start after a restart of the PC. Deal with what is reported above and run upgrade.ps1 (or install.ps1) again"
    # with a marker on disk the program files may be a mix of two releases: only a run may set them to automatic
    $f = if ($Root) { Join-Path $Root $script:UpgradeMarkerName }
    if ($f -and ((Test-Path -LiteralPath $f) -or (Test-Path -LiteralPath "$f.tmp"))) { return "$t." }
    return "$t, or set them yourself: Set-Service <name> -StartupType Automatic."
}

# The old collector takes readings the new one left in its buffer for the meter's own unit ('' when it cannot happen).
function Get-OldCollectorWarning([bool]$NewCollectorRan) {
    if (-not $NewCollectorRan -or -not (Get-ServiceStatusText $script:CollectorService)) { return '' }
    return "THE OLD COLLECTOR runs on this PC again although the new one has already run. Only a site with a kWh, MWh or scaled counter (PM5500 sites: nothing to do): stop $($script:CollectorService) at once and follow docs\runbooks\upgrading-the-software.md, 'Before an old collector starts'."
}

# Dumps dated ahead of the PC clock in the backup folders ('' when none): nothing counts or removes them.
function Get-FutureDumpNote([string[]]$Dirs) {
    $found = @()
    foreach ($d in @($Dirs | Where-Object { $_ })) {
        try {
            foreach ($f in @(Get-ChildItem -LiteralPath $d -File -ErrorAction Stop)) {
                if ($f.Name -notmatch '-([0-9]{8}-[0-9]{6})\.dump$') { continue }
                $at = [datetime]::ParseExact($Matches[1], 'yyyyMMdd-HHmmss', [Globalization.CultureInfo]::InvariantCulture)
                if (($at - (Get-Date)).TotalHours -gt 2) { $found += $f.FullName }
            }
        } catch { continue }
    }
    if (-not $found.Count) { return '' }
    return "$($found.Count) dump(s) dated in the future ($($found -join ', ')): not counted as the newest and never removed. Check the PC clock, then check or remove them by hand."
}

function Read-DbPasswordFile([string]$Path) {
    $pw = "$(Get-Content -LiteralPath $Path -TotalCount 1)".Trim()
    if (-not $pw) { throw "the password file is empty: $Path. Put the database password on its first line (ask the developer if it is not known), then run again." }
    return $pw
}

# ------------------------------------------------- interrupted upgrade, way back
# While program files are being replaced, previous\upgrade-in-progress.json names the folder that holds the old
# ones. A power cut leaves it there; the next upgrade puts the old files back before it does anything else.
$script:UpgradeMarkerName = 'previous\upgrade-in-progress.json'
$script:ProgramDirs = @('bin', 'api', 'web', 'db', 'node')

# previous\upgrade-in-progress.json says how far a run got:
#   files   : program files are being replaced
#   migrate : the new files are complete, the database is being changed ($Schema: its version before)
#   start   : the database is done, only start and check are left
#   done    : the upgrade is good; only setting the services back to automatic start is left
#   restored: the old files are back; only setting the services back to automatic start is left
#   back    : the old files are being put back
#   failed  : the run stopped on purpose with the new files in place (it said so on screen)
# $Manual: the services that started automatically before the run and were set to start by hand. $Release: the version
# being installed. ran: the new collector may have run on this PC. It is written to a temporary file, flushed and
# renamed, so a power cut leaves the old or the new one. -Tries: a scanner can hold the file for a moment.
function Set-UpgradeMarker([string]$Root, [string]$PrevDir, [string[]]$Dirs, [string]$Schema = '', [string]$Phase = '', [string[]]$Manual = @(), [string]$Release = '', [switch]$Ran, [int]$Tries = 1) {
    if (-not $Phase) { $Phase = if ($Schema) { 'migrate' } else { 'files' } }
    $o = [ordered]@{ previous = (Split-Path -Leaf $PrevDir); dirs = @($Dirs); phase = $Phase; manual = @($Manual); release = $Release }
    if ($Schema) { $o.schema = $Schema }
    if ($Ran) { $o.ran = $true }
    $f = Join-Path $Root $script:UpgradeMarkerName
    $tmp = "$f.tmp"
    $bytes = (New-Object Text.UTF8Encoding($false)).GetBytes(($o | ConvertTo-Json) + "`n")
    for ($i = 1; ; $i++) {
        try {
            $s = New-Object IO.FileStream($tmp, [IO.FileMode]::Create, [IO.FileAccess]::Write, [IO.FileShare]::None)
            try { $s.Write($bytes, 0, $bytes.Length); $s.Flush($true) } finally { $s.Dispose() }
            Set-AdminOwner $tmp   # previous\ is checked on the next run: a file owned by the user would count as tampering
            if ([IO.File]::Exists($f)) { [IO.File]::Replace($tmp, $f, [NullString]::Value) } else { [IO.File]::Move($tmp, $f) }
            return
        } catch {
            if ($i -ge $Tries) { throw }
            Write-Warn "could not write the upgrade marker (try $i of $Tries): $($_.Exception.Message)"
            Start-Sleep -Seconds 1
        }
    }
}

# $null when there is none. Throws when it cannot be trusted to say which folders to move.
function Get-UpgradeMarker([string]$Root) {
    $f = Join-Path $Root $script:UpgradeMarkerName
    $tmp = "$f.tmp"; $src = $f
    if (Test-Path -LiteralPath $f) {
        # left by a cut while the marker was written: the marker itself is the old or the new one
        if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue }
    } elseif (Test-Path -LiteralPath $tmp) { $src = $tmp }   # cut between writing and renaming
    else { return $null }
    $o = try { Get-Content -LiteralPath $src -Raw | ConvertFrom-Json } catch { $null }
    function field($n) { if ($o -and $o.PSObject.Properties[$n]) { $o.$n } }
    $name = "$(field 'previous')"
    $dirs = @(field 'dirs' | Where-Object { $_ } | ForEach-Object { "$_" })
    $schema = "$(field 'schema')"
    $phase = "$(field 'phase')"; if (-not $phase) { $phase = if ($schema) { 'migrate' } else { 'files' } }
    if ($name -notmatch '^[0-9]{8}-[0-9]{6}$' -or @($dirs | Where-Object { $script:ProgramDirs -notcontains $_ }).Count -gt 0 -or ($schema -and $schema -notmatch '^[0-9]+/(t|f|true|false)$') -or
        @('files', 'migrate', 'start', 'done', 'restored', 'back', 'failed') -notcontains $phase) {
        # a half-written temporary file and no marker: nothing had been recorded, so nothing had been moved
        if ($src -eq $tmp) { Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue; return $null }
        throw "$f is empty or damaged. ONLY IF THE DATABASE WAS NOT CHANGED by that upgrade (otherwise ask the developer): put the folders of the newest previous\<time> back by hand (docs\ops\install.md, 'Interrupted upgrade'), then delete the file."
    }
    if ($src -eq $tmp -and -not $WhatIfPreference) { Set-AdminOwner $tmp; [IO.File]::Move($tmp, $f) }
    return [pscustomobject]@{ PrevDir = (Join-Path $Root "previous\$name"); Dirs = $dirs; Schema = $schema; Migrating = [bool]$schema; Phase = $phase; Ran = [bool](field 'ran')
        Manual = @(field 'manual' | Where-Object { $_ } | ForEach-Object { "$_" }); Release = "$(field 'release')" }
}

function Clear-UpgradeMarker([string]$Root) {
    $f = Join-Path $Root $script:UpgradeMarkerName
    foreach ($x in "$f.tmp", $f) { if (Test-Path -LiteralPath $x) { Remove-Item -LiteralPath $x -Force } }
}

# One rename: all or nothing. Move-Item on a folder with an open file leaves it split between the two places.
function Move-Folder([string]$From, [string]$To) { [IO.Directory]::Move($From, $To) }

# Puts the old program folders, meter templates and VERSION.json back from $PrevDir. A new folder is renamed aside
# first, the old one is moved back, and the new one is deleted only when everything is back. Safe to run again
# after it was cut off: a folder that is no longer in $PrevDir is already back and is left alone.
function Restore-PreviousFiles {
    param([string]$Root, [string]$PrevDir, [string[]]$Dirs = @())
    $aside = @()
    foreach ($d in $Dirs) {
        $cur = Join-Path $Root $d; $old = Join-Path $PrevDir $d
        if (-not (Test-Path -LiteralPath $old)) { continue }
        if (Test-Path -LiteralPath $cur) {
            $to = Join-Path $PrevDir ("_new-{0}-{1}" -f $d, [guid]::NewGuid().ToString('N').Substring(0, 8))
            Move-Folder $cur $to
            $aside += $to
        }
        Move-Folder $old $cur
    }
    # shipped templates were copied over: copy the old ones back (templates added since then stay)
    $oldTemplates = Join-Path $PrevDir 'templates'
    if (Test-Path -LiteralPath $oldTemplates) { Copy-Tree $oldTemplates (Join-Path $Root 'templates') -Force; Set-AdminOwnerTree (Join-Path $Root 'templates') }
    # the version record goes back with the files, or it would name the release that is not installed
    $vf = Join-Path $PrevDir 'VERSION.json'
    if (Test-Path -LiteralPath $vf) { Copy-Item -LiteralPath $vf -Destination (Join-Path $Root 'VERSION.json') -Force -ErrorAction Stop; Set-AdminOwner (Join-Path $Root 'VERSION.json') }
    foreach ($a in $aside) {
        try { Remove-Item -LiteralPath $a -Recurse -Force -ErrorAction Stop } catch { Write-Warn "could not delete ${a}: $($_.Exception.Message). Delete it by hand." }
    }
}

function Get-RestoreSteps([string]$Root, [string]$PrevDir) {
    return "Put them back by hand: stop both services; for each folder that is still in $PrevDir (bin, api, web, db, node), rename the folder of the same name in $Root and move the old one there; copy $PrevDir\VERSION.json and the content of $PrevDir\templates back; delete $Root\$($script:UpgradeMarkerName); then, for QtechEmsApi and QtechEmsCollector: Set-Service <name> -StartupType Automatic, and Start-Service <name>."
}

# Keeps the $Keep newest previous\<time> folders and never removes $Protect (the one of this run, even when the PC
# clock was set back).
function Remove-OldPrevious([string]$Root, [int]$Keep, [string]$Protect) {
    $dirs = @(Get-ChildItem -LiteralPath (Join-Path $Root 'previous') -Directory | Sort-Object Name -Descending)
    for ($i = $Keep; $i -lt $dirs.Count; $i++) {
        if ($Protect -and $dirs[$i].Name -eq (Split-Path -Leaf $Protect)) { continue }
        Write-Info "delete old previous\$($dirs[$i].Name)"
        try { Remove-Item -LiteralPath $dirs[$i].FullName -Recurse -Force -ErrorAction Stop } catch { Write-Warn "could not delete it: $($_.Exception.Message)" }
    }
}

# ------------------------------------------------- start type after a failure (answer 65)
# The only place that changes how a service starts.
function Set-ServiceStartMode([string]$Name, [ValidateSet('Manual', 'Automatic')][string]$Mode) { Set-Service -Name $Name -StartupType $Mode }

# 'Automatic', 'Manual', 'Disabled'; '' when the service is not installed.
function Get-ServiceStartMode([string]$Name) {
    $s = Get-Service -Name $Name -ErrorAction SilentlyContinue
    if (-not $s) { return '' }
    return "$($s.StartType)"
}

# After services are left stopped on purpose: none of the EMS services may start with the PC. Returns the sentence.
function Set-ServicesStartByHand {
    $done = @(); $bad = @()
    foreach ($n in @($script:ApiService, $script:CollectorService)) {
        if (-not (Get-ServiceStartMode $n)) { continue }
        try { Set-ServiceStartMode $n 'Manual'; $done += $n } catch { $bad += "$n ($($_.Exception.Message))" }
    }
    $text = ''
    if ($done.Count) { $text = "SET TO START BY HAND: $($done -join ', '). A restart of the PC does not start them. A later successful install or upgrade sets them back to automatic; if you repair it yourself: Set-Service <name> -StartupType Automatic." }
    if ($bad.Count) { $text += " COULD NOT set to start by hand: $($bad -join ', '). Do not restart the PC before the fault is fixed." }
    return $text.Trim()
}

# Before the program files are replaced: a power cut must not let half-copied files start with the PC. Returns the
# services it changed (only those that started automatically).
function Set-ServicesStartByHandForReplace {
    $changed = @()
    foreach ($n in @($script:ApiService, $script:CollectorService)) {
        if ((Get-ServiceStartMode $n) -ne 'Automatic') { continue }
        try { Set-ServiceStartMode $n 'Manual'; $changed += $n }
        catch { Write-Warn "could not set $n to start by hand: $($_.Exception.Message). Do not switch the PC off during this upgrade." }
    }
    return $changed
}

# After a successful run: services set to start by hand start automatically again. -Names limits it to those this run
# changed (after a way back).
function Restore-ServicesStartAutomatic {
    param([string[]]$Names = @($script:ApiService, $script:CollectorService))
    $done = @(); $bad = @()
    foreach ($n in $Names) {
        if ((Get-ServiceStartMode $n) -ne 'Manual') { continue }
        try {
            Invoke-Act "set service $n back to start automatically" { Set-ServiceStartMode $n 'Automatic' }
            $done += $n
        } catch { $bad += "$n ($($_.Exception.Message))" }
    }
    $text = ''
    if ($done.Count) { $text = "back to automatic start: $($done -join ', ')" }
    if ($bad.Count) { $text += " COULD NOT set to start automatically: $($bad -join ', '). Such a service will NOT start after a restart of the PC. Run: Set-Service <name> -StartupType Automatic." }
    return $text.Trim()
}

# ------------------------------------------------- failed install (answer H2)
# The schema as "version/dirty" ("0/false": no migration yet), or $null when it cannot be read.
function Get-SchemaState {
    param([string]$Psql, [string]$Dsn, [string]$Password)
    $prev = $env:PGPASSWORD
    try {
        if ($Password) { $env:PGPASSWORD = $Password }
        $a = @('-X', '-q', '-At', '-w', '-v', 'ON_ERROR_STOP=1', '-d', $Dsn, '-c')
        $t = Invoke-Native $Psql ($a + "SELECT to_regclass('public.schema_migrations') IS NOT NULL")
        if ($t.Code -ne 0) { return $null }
        if ($t.Out -eq 'f') { return '0/false' }
        if ($t.Out -ne 't') { return $null }
        $r = Invoke-Native $Psql ($a + "SELECT version::text || '/' || dirty::text FROM schema_migrations")
        if ($r.Code -ne 0) { return $null }
        if (-not $r.Out) { return '0/false' }
        return $r.Out
    } catch { return $null }
    finally {
        if ($null -eq $prev) { Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue -WhatIf:$false } else { $env:PGPASSWORD = $prev }
    }
}

# Intact: no migration was started, or the schema is readable, clean and at the same version as before (a failed
# migration runs in one transaction, so it was rolled back). Anything unknown counts as NOT intact.
function Test-DatabaseIntact {
    param([bool]$MigrationStarted, [string]$Before, [string]$After)
    if (-not $MigrationStarted) { return $true }
    return [bool]($Before -and $After -and $Before -eq $After -and $After -notmatch '/(t|true)$')
}

# Answer H2. $WasRunning: the services that ran before this script touched anything. Restarts them only when the
# program files and the database are intact; otherwise stops them and says what to do. Returns the text for the summary.
function Restore-ServicesAfterFailure {
    param([string[]]$WasRunning = @(), [bool]$FilesIntact, [bool]$DatabaseIntact, [string]$BackupDir,
        [string]$SchemaBefore, [string]$SchemaAfter, [scriptblock]$Start, [scriptblock]$Stop,
        # services that are installed but were already stopped before this run (an earlier failed run, or by hand)
        [string[]]$AlreadyStopped = @())
    $stoppedNote = ''
    if (@($AlreadyStopped).Count) {
        $stoppedNote = "NOT RUNNING: $($AlreadyStopped -join ', ') (already stopped before this run, and not started by it). If an earlier run left them stopped, do not start them until that fault is fixed."
    }
    if (@($WasRunning).Count -eq 0 -and ($stoppedNote -eq '' -or ($FilesIntact -and $DatabaseIntact))) { return $stoppedNote }
    if ($FilesIntact -and $DatabaseIntact) {
        $done = @(); $bad = @()
        foreach ($n in @($script:ApiService, $script:CollectorService)) {
            if ($WasRunning -notcontains $n) { continue }
            try {
                & $Start $n
                # report what really runs
                $now = Get-ServiceStatusText $n
                if ($now -and $now -ne 'Running') { $bad += "$n (it is $now)" } else { $done += $n }
            } catch { $bad += "$n ($($_.Exception.Message))" }
        }
        $text = 'the previous version and the database are intact'
        if ($done.Count) { $text += "; started again: $($done -join ', ')" }
        if ($bad.Count) { $text += "; COULD NOT start: $($bad -join ', '). Start them by hand with Start-Service." }
        if ($stoppedNote) { $text += "`n    $stoppedNote" }
        return $text
    }
    $notStopped = @()
    foreach ($n in @($script:CollectorService, $script:ApiService)) {
        try { & $Stop $n } catch { $notStopped += "$n ($($_.Exception.Message))" }
    }
    $why = if ($DatabaseIntact) { 'the program files were only partly replaced' }
    elseif (-not $SchemaBefore -or -not $SchemaAfter) {
        "the database could not be read, so it is not known whether a migration changed it (schema before: $(if ($SchemaBefore) { $SchemaBefore } else { 'unknown' }), now: $(if ($SchemaAfter) { $SchemaAfter } else { 'unknown' }))"
    } else { "the database was changed by a migration (schema before: $SchemaBefore, now: $SchemaAfter)" }
    $bk = if ($BackupDir) { " The backup taken before is in $BackupDir." } else { ' This run took no database backup: use your own, or the newest nightly dump.' }
    $text = "SERVICES LEFT STOPPED on purpose: $why. An older program on a newer database is worse than being down.`n" +
        "    What to do: 1) fix the error shown above; 2) run install\install.ps1 -DbName <name> of the NEW release again (with -BackupDir <folder>): it finishes the work and starts the services. <name> is the last part of DATABASE_URL in config\api.env.`n" +
        "    Or go back: restore a database backup (docs\backup-restore.md, 'Restoring after a failed install'), put the old program files back, then start the services.$bk`n" +
        "    $(Set-ServicesStartByHand)"
    if ($notStopped.Count) { $text += "`n    COULD NOT stop: $($notStopped -join ', '). Stop them by hand with Stop-Service." }
    return $text
}

# --------------------------------------------------- nightly backup (answer H1)
# Who writes the second copy. Pure decision.
#   None     : no second location
#   Direct   : a local disk; the SYSTEM task copies
#   Computer : network share, domain PC; the SYSTEM task copies as the computer account (DOMAIN\PCNAME$)
#   Account  : network share, workgroup PC; a separate task copies as the local account svc-qtec-backup
function Get-BackupCopyPlan {
    param([string]$CopyTo, [bool]$PartOfDomain, [string]$Domain, [string]$ComputerName)
    if (-not $CopyTo) { return [pscustomobject]@{ Mode = 'None'; Writer = '' } }
    if (-not $CopyTo.StartsWith('\\')) { return [pscustomobject]@{ Mode = 'Direct'; Writer = 'SYSTEM' } }
    if ($PartOfDomain) { return [pscustomobject]@{ Mode = 'Computer'; Writer = "$Domain\$ComputerName`$" } }
    return [pscustomobject]@{ Mode = 'Account'; Writer = "$ComputerName\$($script:BackupAccount)" }
}

# The value of one argument inside the argument text of a scheduled task made by install-nightly-backup.ps1.
function Get-TaskArgument([string]$ArgText, [string]$Name) {
    if ($ArgText -match "(?:^| )-$Name `"([^`"]*)`"") { return ($Matches[1] -replace '(\\+)\1$', '$1') }
    if ($ArgText -match "(?:^| )-$Name (\S+)") { return $Matches[1] }
    return ''
}

# The same file or folder, however it is written (long or 8.3 short names, trailing backslash).
function Test-SamePath([string]$A, [string]$B) {
    if (-not $A -or -not $B) { return $A -eq $B }
    $x = try { [IO.Path]::GetFullPath($A) } catch { $A }
    $y = try { [IO.Path]::GetFullPath($B) } catch { $B }
    return $x.TrimEnd('\') -eq $y.TrimEnd('\')
}

# What to do about the two backup tasks. Pure decision (the tasks are passed in). Each task is checked on its own:
# an existing task is never replaced, and every option that therefore has no effect is reported.
#   RegisterDump / RegisterCopy : register this task
#   UseLogin : the dump task uses (or will use) this installer's read-only login: create or test it
#   Stop     : the run must stop (nothing changed yet)
#   Notes    : options not applied and tasks that are not right, for the Summary
#   Dir, Time : folder and dump time the copy task has to follow
function Get-BackupTaskPlan {
    param($DumpTask, $CopyTask, [string]$Root, [string]$BackupDir, [string]$CopyTo, [string]$CopyMode,
        [int]$KeepBackups, [string]$BackupTime, [string]$Dsn, [string[]]$Given = @())
    $script_ = Join-Path $Root 'db\scripts\backup.ps1'
    $secret = Join-Path $Root $script:BackupSecretName
    $plan = @{ RegisterDump = $false; RegisterCopy = $false; UseLogin = $false; Stop = ''; Notes = @(); Dir = $BackupDir; Time = $BackupTime }
    $remove = { param($n) "remove it (Unregister-ScheduledTask -TaskName $n) and run again" }
    $ours = $true
    if (-not $DumpTask) { $plan.RegisterDump = $true; $plan.UseLogin = $true }
    else {
        $n = $script:BackupTask
        $a = "$(@($DumpTask.Actions)[0].Arguments)"
        $user = "$($DumpTask.Principal.UserId)"
        $why = @()
        if ($user -notin 'SYSTEM', 'NT AUTHORITY\SYSTEM', 'S-1-5-18') { $why += "it runs as $user, not SYSTEM" }
        if (-not (Test-SamePath (Get-TaskArgument $a 'File') $script_)) { $why += "it does not run $script_" }
        if (-not (Test-SamePath (Get-TaskArgument $a 'PasswordFile') $secret)) { $why += 'it does not use the stored password of this install' }
        if ($why.Count) {
            $ours = $false
            $plan.Notes += "the task $n was not made by this install ($($why -join '; ')): left as it is, and NONE of the backup options of this run were applied to it. To let the installer make it, $(& $remove $n)."
        } else {
            $plan.UseLogin = $true
            $taskDsn = Get-TaskArgument $a 'Dsn'
            $taskUser = if ($taskDsn -match '://([^@/]*)@') { [Uri]::UnescapeDataString($Matches[1]) } else { '' }
            $wantUser = if ($Dsn -match '://([^@/]*)@') { [Uri]::UnescapeDataString($Matches[1]) } else { '' }
            if ($taskUser -cne $wantUser) { $plan.Stop = "the task $n logs in as '$taskUser', not '$wantUser': pass -BackupDbUser $taskUser, or $(& $remove $n). Nothing was changed."; return [pscustomobject]$plan }
            $diff = @()
            if ($taskDsn -cne $Dsn) { $diff += "database or server (the task has $taskDsn)" }
            $dir = Get-TaskArgument $a 'Dir'
            if (-not (Test-SamePath $dir $BackupDir)) { $diff += "-BackupDir (the task writes to $dir)"; $plan.Dir = $dir }
            $keep = Get-TaskArgument $a 'Keep'
            if ($Given -contains 'KeepBackups' -and $keep -ne "$KeepBackups") { $diff += "-KeepBackups (the task keeps $keep)" }
            $start = "$(@($DumpTask.Triggers)[0].StartBoundary)"
            $time = if ($start -match 'T(\d\d:\d\d)') { $Matches[1] } else { '' }
            if ($time) { $plan.Time = $time }
            if ($Given -contains 'BackupTime' -and $time -ne $BackupTime) { $diff += "-BackupTime (the task runs at $time)" }
            $has = Get-TaskArgument $a 'CopyTo'
            if ($CopyMode -in 'Direct', 'Computer' -and $has -ne $CopyTo) { $diff += "-BackupCopyTo (the task $(if ($has) { "copies to $has" } else { 'makes no second copy' }))" }
            if ($CopyMode -eq 'Account' -and $has) { $diff += "the task itself copies to $has as SYSTEM, which cannot sign in to a share on this PC" }
            if ($diff.Count) { $plan.Notes += "NOT APPLIED to the existing task ${n}: $($diff -join '; '). To apply, $(& $remove $n)." }
        }
        if ("$($DumpTask.State)" -eq 'Disabled') { $plan.Notes += "the task $n is DISABLED: no nightly backup is made." }
    }

    $n = "$($script:BackupTask)-Copy"
    if ($CopyTask) {
        $a = "$(@($CopyTask.Actions)[0].Arguments)"
        $user = "$($CopyTask.Principal.UserId)"
        $why = @()
        if (($user -split '\\')[-1] -ne $script:BackupAccount) { $why += "it runs as $user, not $($script:BackupAccount)" }
        if (-not (Test-SamePath (Get-TaskArgument $a 'File') $script_) -or $a -notmatch ' -CopyOnly ') { $why += "it does not run $script_ -CopyOnly" }
        if (-not (Test-SamePath (Get-TaskArgument $a 'Dir') $plan.Dir)) { $why += "it copies from $(Get-TaskArgument $a 'Dir')" }
        if ($CopyTo -and (Get-TaskArgument $a 'CopyTo') -ne $CopyTo) { $why += "it copies to $(Get-TaskArgument $a 'CopyTo')" }
        if ($CopyTo -and $CopyMode -ne 'Account') { $why += 'this setup does not use a copy task' }
        if ("$($CopyTask.State)" -eq 'Disabled') { $why += 'it is disabled' }
        if ($why.Count) { $plan.Notes += "the existing task $n was left as it is, but: $($why -join '; '). To have it made anew, $(& $remove $n)." }
    } elseif ($CopyMode -eq 'Account') {
        if ($ours) { $plan.RegisterCopy = $true }
        else { $plan.Notes += "no copy task was made, because the dump task is not this installer's: NO second copy of the new options is set up." }
    }
    return [pscustomobject]$plan
}

# A password for a new backup account: long, random, and with upper case, lower case and digits (Windows policy).
function New-AccountPassword {
    do { $p = New-RandomPassword 32 } until ($p -cmatch '[A-Z]' -and $p -cmatch '[a-z]' -and $p -match '[0-9]')
    return $p
}

# Shown once, on the console only: written past PowerShell, so it is in no transcript, log or file.
function Show-SecretOnce([string]$Label, [string]$Value) {
    [Console]::WriteLine('')
    [Console]::WriteLine("  $Label (shown ONCE, not stored or logged): $Value")
    [Console]::WriteLine('')
}

# Is this the password of a local account? (Task Scheduler would only refuse it after the dump task is registered.)
function Test-LocalAccountPassword {
    param([pscredential]$Credential)
    Add-Type -AssemblyName System.DirectoryServices.AccountManagement
    $ctx = New-Object System.DirectoryServices.AccountManagement.PrincipalContext([System.DirectoryServices.AccountManagement.ContextType]::Machine)
    try { return $ctx.ValidateCredentials(($Credential.UserName -split '\\')[-1], $Credential.GetNetworkCredential().Password) }
    finally { $ctx.Dispose() }
}

# The backup login must be a plain read-only login. Returns $null when it is fine or does not exist yet, else why
# it is refused. $Query is the psql splat (Psql, HostName, Port).
function Get-BackupRoleProblem {
    param([hashtable]$Query, [string]$AdminUser, [string]$AdminPassword, [string]$DbUser, [string]$Role)
    $no = "-BackupDbUser '$Role' is refused"
    if ($Role -eq $AdminUser) { return "${no}: it is the database administrator. The backup login is read-only. Nothing was changed." }
    if ($Role -eq $DbUser) { return "${no}: it is the application login. The backup login is read-only. Nothing was changed." }
    if ($Role -like 'pg_*') { return "${no}: names that start with pg_ belong to PostgreSQL. Nothing was changed." }
    $sql = "SELECT concat_ws(', ', CASE WHEN r.rolsuper THEN 'is a superuser' END, CASE WHEN r.rolcreaterole THEN 'may create roles' END, " +
        "CASE WHEN r.rolcreatedb THEN 'may create databases' END, CASE WHEN r.rolreplication THEN 'has replication rights' END, " +
        "CASE WHEN r.rolbypassrls THEN 'bypasses row security' END, (SELECT 'is a member of ' || string_agg(g.rolname, ', ' ORDER BY g.rolname) " +
        "FROM pg_auth_members m JOIN pg_roles g ON g.oid = m.roleid WHERE m.member = r.oid AND g.rolname <> 'pg_read_all_data')) " +
        "FROM pg_roles r WHERE r.rolname = $(ConvertTo-SqlLiteral $Role);"
    $why = "$(Invoke-PsqlSql @Query -User $AdminUser -Db 'postgres' -Password $AdminPassword -Sql $sql)".Trim()
    if ($why) { return "${no}: that login already $why. Choose a new name: the installer makes a read-only login. Nothing was changed." }
    return $null
}

# test seam: 'Fixed', 'Network', 'Removable', ...
function Get-DriveKind([string]$DriveRoot) { return "$((New-Object IO.DriveInfo($DriveRoot)).DriveType)" }

# -BackupCopyTo must be \\server\share[...] or a folder on a fixed local drive. Returns $null when it is.
function Get-CopyTargetProblem([string]$CopyTo) {
    if ($CopyTo -match '^\\\\[^\\/?.][^\\/]*\\[^\\/]+') { return $null }
    if ($CopyTo -match '^[A-Za-z]:\\') {
        $kind = Get-DriveKind $CopyTo.Substring(0, 3)
        if ($kind -eq 'Fixed') { return $null }
        return "-BackupCopyTo $CopyTo is on a $kind drive. Use \\server\share (a mapped drive letter is not visible to a task) or a folder on a fixed local drive. Nothing was changed."
    }
    return "-BackupCopyTo $CopyTo must be \\server\share or a folder on a fixed local drive (such as E:\ems). Nothing was changed."
}

# test seam: 'NTFS', 'ReFS', 'FAT32', 'exFAT', ...
function Get-DriveFormat([string]$DriveRoot) { return "$((New-Object IO.DriveInfo($DriveRoot)).DriveFormat)" }

# Can this folder be locked without harm? Returns $null when it can, else why not. Looked at before anything is
# changed. Locking takes everyone else's access away, so the folder may hold nothing but backups.
function Get-BackupFolderProblem([string]$Path) {
    $no = "the backup folder $Path cannot be used:"
    if ($Path -notmatch '^[A-Za-z]:\\') { return "$no it must be a folder on a local drive (the installer cannot lock a share). Use -BackupCopyTo for the NAS. Nothing was changed." }
    $drive = $Path.Substring(0, 3)
    if ($Path.TrimEnd('\').Length -le 2) { return "$no it is a whole drive. Give a folder such as ${drive}Backups\ems. Nothing was changed." }
    if ((Get-DriveKind $drive) -eq 'Network') { return "$no $drive is a network drive. Use a local folder, and -BackupCopyTo for the NAS. Nothing was changed." }
    $format = Get-DriveFormat $drive
    if ($format -notin 'NTFS', 'ReFS') { return "$no drive $drive is $format, which cannot restrict who reads a folder. Use an NTFS or ReFS drive. Nothing was changed." }
    if (Test-Path -LiteralPath $Path) {
        $other = @(Get-ChildItem -LiteralPath $Path -Force | Where-Object { $_.PSIsContainer -or $_.Name -notmatch '^[A-Za-z_][A-Za-z0-9_]*-\d{8}-\d{6}\.dump(\.sha256)?(\.part)?$' })
        if ($other.Count) { return "$no it holds other things than EMS backups ($(($other | Select-Object -First 3 | ForEach-Object { $_.Name }) -join ', ')). Locking it would take other users' access to them away. Give an empty folder, or move them out. Nothing was changed." }
    }
    return $null
}

# Answer 66: only SYSTEM, Administrators and the backup account ($ReaderSid, read only) can read the folder and the
# dumps in it. Rights added by hand are removed. The folder is created when it is missing.
function Protect-BackupFolder([string]$Path, [string]$ReaderSid) {
    Invoke-Act "lock the backup folder $Path (only SYSTEM, Administrators$(if ($ReaderSid) { ' and the backup account' }) can read it)" {
        if (-not (Test-Path -LiteralPath $Path)) { $null = [IO.Directory]::CreateDirectory($Path) }
        $inh = [Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
        $none = [Security.AccessControl.PropagationFlags]::None
        $sec = New-Object Security.AccessControl.DirectorySecurity
        $sec.SetAccessRuleProtection($true, $false)
        foreach ($sid in @($script:SidSystem, $script:SidAdmins) + @($script:ExtraTrust)) {
            $sec.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule((New-Object Security.Principal.SecurityIdentifier($sid)), 'FullControl', $inh, $none, 'Allow')))
        }
        if ($ReaderSid) { $sec.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule((New-Object Security.Principal.SecurityIdentifier($ReaderSid)), 'ReadAndExecute', $inh, $none, 'Allow'))) }
        (Get-Item -LiteralPath $Path -Force).SetAccessControl($sec)
        Set-AdminOwner $Path
        # dumps already there keep rights of their own unless they are reset to the folder's
        foreach ($f in Get-ChildItem -LiteralPath $Path -Force -File) {
            $null = Invoke-Native 'icacls.exe' @($f.FullName, '/reset', '/Q') -Fail
            Set-AdminOwner $f.FullName
        }
    }
}

# The SID of the local backup account, '' when there is none.
function Get-BackupAccountSid {
    $u = Get-LocalUser -Name $script:BackupAccount -ErrorAction SilentlyContinue
    if ($u) { return "$($u.SID.Value)" }
    return ''
}

# Who besides SYSTEM and Administrators can change what is in a backup folder. Returns '' when nobody can, else the
# warning. The installer does not lock the folder. A folder that does not exist yet is judged by the one above it.
function Get-FolderWriteWarning([string]$Path) {
    $p = $Path
    while ($p -and -not (Test-Path -LiteralPath $p)) { $p = Split-Path -Parent $p }
    if (-not $p) { return '' }
    $acl = try { (Get-Item -LiteralPath $p -Force).GetAccessControl() } catch { return "WARNING: cannot read the permissions of ${Path}: check by hand who can change the backups." }
    $trusted = @($script:SidSystem, $script:SidAdmins, $script:SidCreatorOwner) + @($script:ExtraTrust)
    $rights = [int]$script:WriteRights -bor 0x50000000   # also GENERIC_WRITE and GENERIC_ALL
    $who = @()
    foreach ($r in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
        if ($r.AccessControlType -ne 'Allow' -or $r.IdentityReference.Value -in $trusted) { continue }
        if (([int]$r.FileSystemRights -band $rights) -ne 0) { $who += ConvertTo-AccountName $r.IdentityReference.Value }
    }
    if ($who.Count -eq 0) { return '' }
    return "WARNING: $Path can be changed by: $(($who | Select-Object -Unique) -join ', '). Anyone who can write there can delete a backup, or replace a dump together with its .sha256 file, and a restore runs the dump as the database superuser. install.ps1 locks the folder it sets up; this one is not locked: restrict it by hand."
}

# ------------------------------------------------- documents of a release
# The documents the scripts and each other point to, copied with the same layout as in the repo.
# The next ones are copied when the source has them: what a site engineer needs on a PC without the repo. A missing
# one is named and does not stop the build. The drill script keeps its folder, so that it finds db\scripts.
$script:OptionalReleaseFiles = @('docs\ops\clean-install-checklist.md', 'docs\ops\restore-drill-record.md', 'tools\rehearsal\restore-drill.ps1')
function Copy-ReleaseDocs([string]$Repo, [string]$Out) {
    $null = New-Item -ItemType Directory -Force -Path (Join-Path $Out 'docs\ops'), (Join-Path $Out 'docs\runbooks')
    foreach ($f in 'docs\backup-restore.md', 'docs\ops\install.md', 'docs\ops\hardware-validation.md', 'docs\ops\restore-ownership.md') {
        Copy-Item -LiteralPath (Join-Path $Repo $f) -Destination (Join-Path $Out $f)
    }
    foreach ($f in Get-ChildItem -LiteralPath (Join-Path $Repo 'docs\runbooks') -Filter *.md -File) {
        Copy-Item -LiteralPath $f.FullName -Destination (Join-Path $Out "docs\runbooks\$($f.Name)")
    }
    # the runbooks point here for the database certificate
    $tls = Join-Path $Repo 'docs\ops\collector-db-tls.md'
    if (Test-Path -LiteralPath $tls) { Copy-Item -LiteralPath $tls -Destination (Join-Path $Out 'docs\ops\collector-db-tls.md') }
    # the upgrade runbook points here for correcting a meter's counter unit
    $readme = Join-Path $Repo 'db\README.md'
    if (Test-Path -LiteralPath $readme) {
        $null = New-Item -ItemType Directory -Force -Path (Join-Path $Out 'db')
        Copy-Item -LiteralPath $readme -Destination (Join-Path $Out 'db\README.md')
    }
    foreach ($f in $script:OptionalReleaseFiles) {
        $src = Join-Path $Repo $f
        if (-not (Test-Path -LiteralPath $src)) { Write-Warn "NOT in this release (not in this source): $f"; continue }
        $null = New-Item -ItemType Directory -Force -Path (Split-Path -Parent (Join-Path $Out $f))
        Copy-Item -LiteralPath $src -Destination (Join-Path $Out $f)
    }
    [IO.File]::WriteAllText((Join-Path $Out 'INSTALL.md'), "Installing and upgrading: read [docs/ops/install.md](docs/ops/install.md). Backups and restoring: [docs/backup-restore.md](docs/backup-restore.md).`n")
}

# Relative links of the .md files, and documents under docs that the scripts name, that do not exist in the folder.
function Get-BrokenDocLinks([string]$Dir) {
    $bad = @()
    $full = (Get-Item -LiteralPath $Dir).FullName
    $md = @(Get-ChildItem -LiteralPath (Join-Path $full 'docs') -Recurse -File -Filter *.md) + @(Get-ChildItem -LiteralPath $full -File -Filter *.md)
    foreach ($f in $md) {
        foreach ($m in [regex]::Matches([IO.File]::ReadAllText($f.FullName), '\]\(([^)\s]+)\)')) {
            $target = ($m.Groups[1].Value -split '#')[0]
            if (-not $target -or $target -match '^[a-z]+:') { continue }
            if (Test-Path -LiteralPath (Join-Path $f.DirectoryName $target)) { continue }
            # a missing optional document is already named by Copy-ReleaseDocs
            if (@($script:OptionalReleaseFiles | ForEach-Object { Split-Path -Leaf $_ }) -contains (Split-Path -Leaf $target)) { continue }
            $bad += "$($f.Name) -> $target"
        }
    }
    $scripts = Join-Path $full 'install'
    if (Test-Path -LiteralPath $scripts) {
        foreach ($f in Get-ChildItem -LiteralPath $scripts -File -Filter *.ps1) {
            foreach ($m in [regex]::Matches([IO.File]::ReadAllText($f.FullName), 'docs\\[A-Za-z0-9\\._-]+\.md')) {
                if (-not (Test-Path -LiteralPath (Join-Path $full $m.Value)) -and $script:OptionalReleaseFiles -notcontains $m.Value) { $bad += "$($f.Name) -> $($m.Value)" }
            }
        }
    }
    return $bad
}

# The read-only database login of the dump (pg_read_all_data), with its password stored for SYSTEM and
# Administrators only. $Resolved comes from Resolve-DbPassword; $Query is the psql splat (Psql, HostName, Port).
function Save-BackupLogin {
    param($Resolved, [hashtable]$Query, [string]$AdminUser, [string]$AdminPassword, [string]$BackupUser, [string]$SecretFile)
    $ident = ConvertTo-SqlIdent $BackupUser
    $pw = $Resolved.Password
    $run = { param($sql, $hide) $null = Invoke-PsqlSql @Query -User $AdminUser -Db 'postgres' -Password $AdminPassword -Hide $hide -Sql $sql }
    $save = @{
        StoreSecret = {
            Invoke-Act "write $($script:BackupSecretName) (private ACL)" {
                Write-Utf8NoBom $SecretFile ($pw + "`n")
                Set-InstallAcl $SecretFile 'Private'; Set-AdminOwner $SecretFile
            }
        }
        CreateRole  = { Invoke-Act "create the read-only backup login $BackupUser" { & $run ($script:QuietSql + "CREATE ROLE $ident LOGIN PASSWORD $(ConvertTo-SqlLiteral $pw);") @($pw) } }
        AlterRole   = { Invoke-Act "set the NEW password of the backup login $BackupUser" { & $run ($script:QuietSql + "ALTER ROLE $ident PASSWORD $(ConvertTo-SqlLiteral $pw);") @($pw) } }
        Note        = { Write-Info "backup login $BackupUser exists" }
        SecretName  = $script:BackupSecretName
        ResetSwitch = '-ResetBackupPassword'
    }
    Save-DbPassword $Resolved @save
    Invoke-Act "give $BackupUser read access to all data (pg_read_all_data)" { & $run "GRANT pg_read_all_data TO $ident;" @() }
}

# The local account of the workgroup copy step: created if missing (an existing account and its password are
# never changed), a member of Users, and allowed to READ the dump folder.
function Initialize-BackupAccount {
    param([securestring]$Password, [string]$BackupDir)
    $name = $script:BackupAccount
    if (Get-LocalUser -Name $name -ErrorAction SilentlyContinue) {
        Write-Info "local account $name exists: kept as it is"
    } else {
        Invoke-Act "create the local account $name" {
            $null = New-LocalUser -Name $name -Password $Password -PasswordNeverExpires -UserMayNotChangePassword -Description 'Q-Tech EMS: copies backups to the NAS'
            Add-LocalGroupMember -SID $script:SidUsers -Member $name
        }
    }
    Invoke-Act "let $name read the backup folder $BackupDir" {
        if (-not (Test-Path -LiteralPath $BackupDir)) { $null = New-Item -ItemType Directory -Force -Path $BackupDir }
        $null = Invoke-Native 'icacls.exe' @($BackupDir, '/grant', "${name}:(OI)(CI)RX") -Fail
    }
}

# ------------------------------------------------------ release build (H3, H5)
# Answer H3: the release is built with exactly the Node.js of tools\install\node-version.txt.
function Get-NodePinProblem([string]$VersionText, [string]$Pin) {
    $want = "$Pin".Trim() -replace '^v', ''
    if ($want -notmatch '^\d+\.\d+\.\d+$') { return "tools\install\node-version.txt must hold one exact version such as 22.0.0, found: '$Pin'" }
    if ("$VersionText".Trim() -cne "v$want") { return "a release must be built with Node.js v$want exactly (tools\install\node-version.txt), found: '$VersionText'. Use -NodeExe with that version." }
    return $null
}

# Answer H5: only a tagged commit with no local changes can be released. $ExactTag is the text of
# "git describe --tags --exact-match" (empty when HEAD has no tag).
function Get-ReleaseTagProblem([string]$ExactTag, [bool]$Dirty) {
    if (-not $ExactTag) { return 'this commit has no git tag: a release is built only from a tagged commit (git tag <version>, then run again)' }
    if ($Dirty) { return "the working folder has changes that are not in the tag $ExactTag (git status): commit or remove them, tag, then run again" }
    return $null
}
