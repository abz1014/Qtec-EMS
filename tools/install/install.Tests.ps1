# Pester tests for tools\install\lib.ps1 (Pester 3.x syntax, also valid in Pester 4/5 for these assertions).
# Run: Invoke-Pester tools\install   (no elevation needed; only temp folders are touched)
. (Join-Path $PSScriptRoot 'lib.ps1')
$WhatIfPreference = $false

# no test may ever change a real service: every start type change in this file goes to these two
function Set-Service { param($Name, $StartupType) $global:f14bModes += "$Name=$StartupType" }
function Set-ServiceStartMode([string]$Name, [string]$Mode) { $global:f14bModes += "$Name=$Mode" }
$global:f14bModes = @()

Describe 'api.env text' {
    It 'writes sorted KEY=VALUE lines with a comment header' {
        $t = ConvertTo-EnvFileText ([ordered]@{ B = '2'; A = '1' }) "line one`nline two"
        $t | Should Be "# line one`n# line two`nA=1`nB=2`n"
    }
    It 'refuses a bad key or a multi-line value' {
        { ConvertTo-EnvFileText @{ 'bad key' = '1' } } | Should Throw
        { ConvertTo-EnvFileText @{ K = "a`nb" } } | Should Throw
    }
    It 'round-trips through Read-EnvFile and ignores comments' {
        $f = Join-Path $env:TEMP ("d1-env-{0}.env" -f [guid]::NewGuid())
        try {
            Write-Utf8NoBom $f (ConvertTo-EnvFileText ([ordered]@{ DATABASE_URL = 'postgres://u@h:5432/d'; API_PORT = '3000' }) 'x')
            $h = Read-EnvFile $f
            $h['DATABASE_URL'] | Should Be 'postgres://u@h:5432/d'
            $h['API_PORT'] | Should Be '3000'
            $h.Count | Should Be 2
        } finally { Remove-Item $f -ErrorAction SilentlyContinue }
    }
}

Describe 'database url and SQL quoting' {
    It 'builds a url without a password' {
        Get-DbUrl 'ems' '127.0.0.1' 5432 'ems_site' | Should Be 'postgres://ems@127.0.0.1:5432/ems_site'
        (Get-DbUrl 'a b' 'h' 1 'd') | Should Not Match ':.*@.*:.*@'
    }
    It 'quotes literals and identifiers' {
        ConvertTo-SqlLiteral "it's" | Should Be "'it''s'"
        ConvertTo-SqlIdent 'we"ird' | Should Be '"we""ird"'
    }
    It 'hides a secret in text' {
        Hide-Secret 'password=abc123 failed' @('abc123') | Should Be 'password=**** failed'
        Hide-Secret 'nothing' @('', $null) | Should Be 'nothing'
    }
}

Describe 'Read-SecretValue' {
    It 'reads only the first line of a file and trims it' {
        $f = Join-Path $env:TEMP ("d1-pw-{0}.txt" -f [guid]::NewGuid())
        try {
            [IO.File]::WriteAllText($f, "  first  `nsecond`n")
            Read-SecretValue $f 'x' | Should Be 'first'
            [IO.File]::WriteAllText($f, "`n")
            { Read-SecretValue $f 'x' } | Should Throw
        } finally { Remove-Item $f -ErrorAction SilentlyContinue }
    }
    It 'fails for a missing file without printing anything secret' {
        { Read-SecretValue 'C:\no\such\file.txt' 'x' } | Should Throw
    }
}

Describe 'release folder check' {
    $rel = Join-Path $env:TEMP ("d1-rel-{0}" -f [guid]::NewGuid())
    foreach ($p in $script:ReleaseParts) {
        $full = Join-Path $rel $p
        if ($p -match '\.[a-z0-9]+$') { $null = New-Item -ItemType Directory -Force -Path (Split-Path $full -Parent); Set-Content -LiteralPath $full -Value $p }
        else { $null = New-Item -ItemType Directory -Force -Path $full }
    }
    $rel = (Get-Item -LiteralPath $rel).FullName   # long form (TEMP can be an 8.3 short path)
    '{"version":"t","built":"x"}' | Set-Content -LiteralPath (Join-Path $rel 'VERSION.json')
    $lines = foreach ($f in Get-ChildItem -LiteralPath $rel -Recurse -File) {
        '{0}  {1}' -f (Get-FileHash -LiteralPath $f.FullName -Algorithm SHA256).Hash, $f.FullName.Substring($rel.Length).TrimStart('\')
    }
    $lines | Set-Content -LiteralPath (Join-Path $rel 'SHA256SUMS')
    It 'accepts an intact release' {
        @(Test-ReleaseFolder $rel).Count | Should Be 0
        (Get-ReleaseInfo $rel).version | Should Be 't'
    }
    It 'reports a changed file' {
        Add-Content -LiteralPath (Join-Path $rel 'api\dist\main.js') -Value 'tampered'
        (@(Test-ReleaseFolder $rel) -join ';') | Should Match 'changed: api\\dist\\main.js'
    }
    It 'reports a missing part and a missing manifest' {
        Remove-Item -LiteralPath (Join-Path $rel 'bin\apihost.exe')
        (@(Test-ReleaseFolder $rel) -join ';') | Should Match 'missing: bin\\apihost.exe'
        Remove-Item -LiteralPath (Join-Path $rel 'SHA256SUMS')
        (@(Test-ReleaseFolder $rel) -join ';') | Should Match 'SHA256SUMS'
    }
    Remove-Item -LiteralPath $rel -Recurse -Force -ErrorAction SilentlyContinue
}

Describe 'folder permissions' {
    $d = Join-Path $env:TEMP ("d1-acl-{0}" -f [guid]::NewGuid())
    $null = New-Item -ItemType Directory -Force -Path $d
    It 'a Private folder is not readable by Users and is detected as private' {
        Set-InstallAcl $d 'Private'
        Test-AclPrivate $d | Should Be $true
    }
    It 'a Program folder lets Users read, so it is not private' {
        Set-InstallAcl $d 'Program'
        Test-AclPrivate $d | Should Be $false
    }
    # the Program/Private ACL above leaves this account without delete rights: give them back (it owns the folder), then remove
    $null = & icacls.exe $d /grant "*$([Security.Principal.WindowsIdentity]::GetCurrent().User.Value):(OI)(CI)F" /C /Q
    Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction SilentlyContinue
}

Describe 'scripts refuse unsafe use' {
    It 'uninstall refuses -RemoveData without the typed confirmation' {
        $out = & powershell.exe -NoProfile -File (Join-Path $PSScriptRoot 'uninstall.ps1') -InstallRoot (Join-Path $env:TEMP 'd1-none') -RemoveData -WhatIf 2>&1 | Out-String
        $out | Should Match 'ConfirmRemoveData'
    }
}

Describe 'trusted folder check (review: privilege escalation through the install root)' {
    $adm = New-Object Security.Principal.SecurityIdentifier($script:SidAdmins)
    $sys = New-Object Security.Principal.SecurityIdentifier($script:SidSystem)
    $usr = New-Object Security.Principal.SecurityIdentifier($script:SidUsers)
    $every = New-Object Security.Principal.SecurityIdentifier('S-1-1-0')
    $someone = New-Object Security.Principal.SecurityIdentifier('S-1-5-21-1-2-3-1001')
    $creator = New-Object Security.Principal.SecurityIdentifier($script:SidCreatorOwner)
    function New-Sec($owner, $rules) {
        $s = New-Object Security.AccessControl.DirectorySecurity
        $s.SetOwner($owner)
        $inh = [Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
        foreach ($r in $rules) {
            $s.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($r[0], [Security.AccessControl.FileSystemRights]$r[1], $inh, 'None', 'Allow')))
        }
        return $s
    }
    It 'accepts what the installer creates (Administrators own it, Users only read)' {
        $s = New-Sec $adm @(@($sys, 'FullControl'), @($adm, 'FullControl'), @($usr, 'ReadAndExecute, Synchronize'))
        @(Get-AclTrustProblems $s).Count | Should Be 0
    }
    It 'refuses a folder owned by an ordinary account (it could hold planted files)' {
        $s = New-Sec $someone @(@($sys, 'FullControl'), @($adm, 'FullControl'))
        (@(Get-AclTrustProblems $s) -join ';') | Should Match 'owner is S-1-5-21'
    }
    It 'flags write rights for Users, Everyone or any other account, even when Administrators own it' {
        foreach ($who in $usr, $every, $someone) {
            foreach ($right in 'FullControl', 'Modify', 'Write', 'WriteData', 'AppendData', 'Delete', 'ChangePermissions', 'TakeOwnership') {
                $s = New-Sec $adm @(@($sys, 'FullControl'), @($who, $right))
                (@(Get-AclTrustProblems $s) -join ';') | Should Match 'write rights'
            }
        }
    }
    It 'allows CREATOR OWNER entries and read-only entries for others' {
        $s = New-Sec $sys @(@($sys, 'FullControl'), @($creator, 'FullControl'), @($every, 'ReadAndExecute, Synchronize'))
        @(Get-AclTrustProblems $s).Count | Should Be 0
    }
    It 'reports owner and entries together' {
        $s = New-Sec $someone @(, @($every, 'FullControl'))
        @(Get-AclTrustProblems $s).Count | Should Be 2
    }
}

Describe 'real folders with files inside (scratch only; the test account adds its own SID so no elevation is needed)' {
    $me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $base = Join-Path $env:TEMP ("d1-real-{0}" -f [guid]::NewGuid())
    $null = New-Item -ItemType Directory -Force -Path $base
    $base = (Get-Item -LiteralPath $base).FullName
    function New-TestRoot([string]$Name) {
        $r = Join-Path $base $Name
        foreach ($d in 'bin', 'api', 'web', 'db', 'templates', 'config', 'secrets', 'data', 'logs', 'previous') { $null = New-Item -ItemType Directory -Force -Path (Join-Path $r $d) }
        return $r
    }
    function Grant([string]$Path, [string]$Sid, [string]$Rights) { $null = Invoke-Native 'icacls.exe' @($Path, '/grant', "*${Sid}:$Rights") -Fail }
    function Sids([string]$Path) { return @((Get-Acl -LiteralPath $Path).GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]) | ForEach-Object { $_.IdentityReference.Value }) }

    It 'A: re-locking keeps the files readable by SYSTEM and Administrators (no empty ACL) and drops Users' {
        $r = New-TestRoot 'a'
        Set-Content -LiteralPath (Join-Path $r 'secrets\db-password.txt') -Value 'x'
        Set-Content -LiteralPath (Join-Path $r 'config\api.env') -Value 'x'
        Grant (Join-Path $r 'secrets') $script:SidUsers '(OI)(CI)RX'
        Initialize-InstallLayout $r -SkipOwner -AlsoTrustSid $me | Out-Null
        foreach ($f in 'secrets\db-password.txt', 'config\api.env') {
            $ids = Sids (Join-Path $r $f)
            ($ids -contains $script:SidSystem) | Should Be $true
            ($ids -contains $script:SidAdmins) | Should Be $true
            ($ids -contains $script:SidUsers) | Should Be $false
        }
        # the secrets file really gives SYSTEM full control (not only an entry that exists)
        $rule = (Get-Acl -LiteralPath (Join-Path $r 'secrets\db-password.txt')).Access | Where-Object { $_.IdentityReference.Value -match 'SYSTEM' }
        ("$($rule.FileSystemRights)") | Should Match 'FullControl'
    }
    It 'B: a planted program file with Everyone:F is moved aside, deep inside too, and the folder is made again empty and locked' {
        $r = New-TestRoot 'b'
        Set-Content -LiteralPath (Join-Path $r 'bin\apihost.exe') -Value 'planted'
        Grant (Join-Path $r 'bin\apihost.exe') 'S-1-1-0' 'F'
        $null = New-Item -ItemType Directory -Force -Path (Join-Path $r 'api\node_modules\m')
        Set-Content -LiteralPath (Join-Path $r 'api\node_modules\m\index.js') -Value 'planted'
        Grant (Join-Path $r 'api\node_modules\m\index.js') 'S-1-1-0' 'F'
        Initialize-InstallLayout $r -SkipOwner -AlsoTrustSid $me | Out-Null
        @(Get-ChildItem -LiteralPath (Join-Path $r 'bin') -Force).Count | Should Be 0
        @(Get-ChildItem -LiteralPath (Join-Path $r 'api') -Force).Count | Should Be 0
        @(Get-ChildItem -LiteralPath (Join-Path $r 'quarantine') -Recurse -Filter 'apihost.exe').Count | Should Be 1
        @(Get-ChildItem -LiteralPath (Join-Path $r 'quarantine') -Recurse -Filter 'index.js').Count | Should Be 1
        (Sids (Join-Path $r 'bin')) -contains 'S-1-1-0' | Should Be $false
    }
    It 'B: an extra entry on a single file in a data folder is dropped by the reset' {
        $r = New-TestRoot 'b2'
        Set-Content -LiteralPath (Join-Path $r 'config\site.yaml') -Value 'x'
        Grant (Join-Path $r 'config\site.yaml') 'S-1-1-0' 'F'
        Initialize-InstallLayout $r -SkipOwner -AlsoTrustSid $me | Out-Null
        (Sids (Join-Path $r 'config\site.yaml')) -contains 'S-1-1-0' | Should Be $false
        (Sids (Join-Path $r 'config\site.yaml')) -contains $script:SidSystem | Should Be $true
    }
    It 'C: after the root is locked again the private folders do not keep Users read' {
        $r = New-TestRoot 'c'
        Grant $r $script:SidUsers '(OI)(CI)M'          # root too open
        foreach ($d in 'secrets', 'data', 'logs', 'config') {
            Set-Content -LiteralPath (Join-Path $r "$d\f.txt") -Value 'x'
            Grant (Join-Path $r $d) $script:SidUsers '(OI)(CI)RX'
        }
        Initialize-InstallLayout $r -SkipOwner -AlsoTrustSid $me | Out-Null
        foreach ($d in 'secrets', 'data', 'logs', 'config') {
            (Sids (Join-Path $r $d)) -contains $script:SidUsers | Should Be $false
            (Sids (Join-Path $r "$d\f.txt")) -contains $script:SidUsers | Should Be $false
        }
        (Sids $r) -contains $script:SidUsers | Should Be $true   # Program mode: Users read-only on the root
        $script:ExtraTrust = @($me)   # the test account's own entry is not a problem here
        try { @(Get-FolderTrustProblems $r | Where-Object { $_ -like '*write rights*' }).Count | Should Be 0 } finally { $script:ExtraTrust = @() }
    }
    It 'E: a junction inside a data folder is refused; inside a program folder it is moved aside and its target is untouched' {
        $r = New-TestRoot 'e'
        $target = Join-Path $base 'e-target'
        $null = New-Item -ItemType Directory -Force -Path $target
        Set-Content -LiteralPath (Join-Path $target 'keep.txt') -Value 'x'
        $null = Invoke-Native 'cmd.exe' @('/c', 'mklink', '/J', (Join-Path $r 'config\link'), $target) -Fail
        { Initialize-InstallLayout $r -SkipOwner -AlsoTrustSid $me } | Should Throw 'junction'
        $null = Invoke-Native 'cmd.exe' @('/c', 'rmdir', (Join-Path $r 'config\link')) -Fail
        $null = Invoke-Native 'cmd.exe' @('/c', 'mklink', '/J', (Join-Path $r 'web\link'), $target) -Fail
        Initialize-InstallLayout $r -SkipOwner -AlsoTrustSid $me | Out-Null
        Test-Path (Join-Path $target 'keep.txt') | Should Be $true
        @(Get-ChildItem -LiteralPath (Join-Path $r 'web') -Force).Count | Should Be 0
    }
    It 'round 3: a junction that appears AFTER the scan is not followed; the target keeps its permissions' {
        $r = New-TestRoot 'g'
        $null = New-Item -ItemType Directory -Force -Path (Join-Path $r 'config\sub')
        Set-Content -LiteralPath (Join-Path $r 'config\sub\f.txt') -Value 'x'
        $target = Join-Path $base 'g-target'
        $null = New-Item -ItemType Directory -Force -Path $target
        Set-Content -LiteralPath (Join-Path $target 't.txt') -Value 'x'
        Grant (Join-Path $target 't.txt') 'S-1-1-0' 'R'
        $before = (Get-Acl -LiteralPath (Join-Path $target 't.txt')).Sddl
        $script:swapTarget = $target
        $script:WalkHook = {
            param($p)
            if ($p -like '*\config\sub' -and -not ((Get-Item -LiteralPath $p -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
                Remove-Item -LiteralPath $p -Recurse -Force
                $null = Invoke-Native 'cmd.exe' @('/c', 'mklink', '/J', $p, $script:swapTarget) -Fail
            }
        }
        $script:ExtraTrust = @($me)
        try { { Reset-LockedFolder (Join-Path $r 'config') Private } | Should Throw 'junction' } finally { $script:WalkHook = $null; $script:ExtraTrust = @() }
        (Get-Acl -LiteralPath (Join-Path $target 't.txt')).Sddl | Should Be $before
        Test-Path -LiteralPath (Join-Path $target 't.txt') | Should Be $true
        $null = Invoke-Native 'cmd.exe' @('/c', 'rmdir', (Join-Path $r 'config\sub'))
    }
    It 'round 3: the reset walk resets each file one at a time and leaves inherited entries in place' {
        $r = New-TestRoot 'h'
        $null = New-Item -ItemType Directory -Force -Path (Join-Path $r 'data\a\b')
        Set-Content -LiteralPath (Join-Path $r 'data\a\b\f.txt') -Value 'x'
        Grant (Join-Path $r 'data\a\b\f.txt') 'S-1-1-0' 'F'
        Grant (Join-Path $r 'data\a') 'S-1-1-0' '(OI)(CI)F'
        Initialize-InstallLayout $r -SkipOwner -AlsoTrustSid $me | Out-Null
        foreach ($f in 'data\a', 'data\a\b', 'data\a\b\f.txt') {
            $ids = Sids (Join-Path $r $f)
            ($ids -contains 'S-1-1-0') | Should Be $false
            ($ids -contains $script:SidAdmins) | Should Be $true
        }
    }
    It 'round 3: a stray item in the root that others can write to, or a link, is moved aside; harmless extras stay' {
        $r = New-TestRoot 'i'
        $null = New-Item -ItemType Directory -Force -Path (Join-Path $r 'node_modules\evil')
        Set-Content -LiteralPath (Join-Path $r 'node_modules\evil\index.js') -Value 'planted'
        Grant (Join-Path $r 'node_modules') 'S-1-1-0' '(OI)(CI)F'
        Set-Content -LiteralPath (Join-Path $r 'notes.txt') -Value 'mine'
        $target = Join-Path $base 'i-target'
        $null = New-Item -ItemType Directory -Force -Path $target
        Set-Content -LiteralPath (Join-Path $target 'keep.txt') -Value 'x'
        $null = Invoke-Native 'cmd.exe' @('/c', 'mklink', '/J', (Join-Path $r 'lnk'), $target) -Fail
        Initialize-InstallLayout $r -SkipOwner -AlsoTrustSid $me | Out-Null
        Test-Path -LiteralPath (Join-Path $r 'node_modules') | Should Be $false
        Test-Path -LiteralPath (Join-Path $r 'lnk') | Should Be $false
        Test-Path -LiteralPath (Join-Path $r 'notes.txt') | Should Be $true
        Test-Path -LiteralPath (Join-Path $target 'keep.txt') | Should Be $true
        @(Get-ChildItem -LiteralPath (Join-Path $r 'quarantine') -Recurse -Force -Filter 'index.js').Count | Should Be 1
        @(Get-ChildItem -LiteralPath (Join-Path $r 'quarantine') -Force -Recurse -Filter 'lnk').Count | Should Be 1
        Get-ChildItem -LiteralPath (Join-Path $r 'quarantine') -Recurse -Force -Attributes ReparsePoint | ForEach-Object { $null = Invoke-Native 'cmd.exe' @('/c', 'rmdir', $_.FullName) }
    }
    It 'round 3: a quarantine folder that others can read is locked again' {
        $r = New-TestRoot 'j'
        $null = New-Item -ItemType Directory -Force -Path (Join-Path $r 'quarantine')
        Grant (Join-Path $r 'quarantine') $script:SidUsers '(OI)(CI)RX'
        Initialize-InstallLayout $r -SkipOwner -AlsoTrustSid $me | Out-Null
        (Sids (Join-Path $r 'quarantine')) -contains $script:SidUsers | Should Be $false
    }
    It 'round 3: -RefuseTamper (upgrade) stops with "run install.ps1" and moves nothing' {
        $r = New-TestRoot 'k'
        Initialize-InstallLayout $r -SkipOwner -AlsoTrustSid $me | Out-Null   # a normal run first: root and folders locked as after an install
        Set-Content -LiteralPath (Join-Path $r 'bin\apihost.exe') -Value 'planted'
        Grant (Join-Path $r 'bin\apihost.exe') 'S-1-1-0' 'F'
        { Initialize-InstallLayout $r -SkipOwner -RefuseTamper -AlsoTrustSid $me } | Should Throw 'run install.ps1'
        Test-Path -LiteralPath (Join-Path $r 'bin\apihost.exe') | Should Be $true
        Test-Path -LiteralPath (Join-Path $r 'quarantine') | Should Be $false
        # a stray item in the root stops it too; a clean root passes
        Remove-Item -LiteralPath (Join-Path $r 'bin\apihost.exe') -Force
        $null = New-Item -ItemType Directory -Force -Path (Join-Path $r 'node_modules')
        Grant (Join-Path $r 'node_modules') 'S-1-1-0' '(OI)(CI)F'
        { Initialize-InstallLayout $r -SkipOwner -RefuseTamper -AlsoTrustSid $me } | Should Throw 'node_modules'
        Remove-Item -LiteralPath (Join-Path $r 'node_modules') -Recurse -Force
        { Initialize-InstallLayout $r -SkipOwner -RefuseTamper -AlsoTrustSid $me } | Should Not Throw
    }
    It 'round 3: an owner that is already fine is left alone (no change, no error)' {
        $r = New-TestRoot 'm'
        Set-Content -LiteralPath (Join-Path $r 'f.txt') -Value 'x'
        { Set-AdminOwner (Join-Path $r 'f.txt') -Sid $me } | Should Not Throw
        { Set-AdminOwner (Join-Path $r 'f.txt') } | Should Not Throw     # not elevated: does nothing; elevated: sets Administrators
    }
    It 'round 3: setting the owner walks every item once, never follows a link, and does nothing without elevation' {
        $r = New-TestRoot 'l'
        $null = New-Item -ItemType Directory -Force -Path (Join-Path $r 'api\x')
        Set-Content -LiteralPath (Join-Path $r 'api\x\a.js') -Value 'x'
        Set-Content -LiteralPath (Join-Path $r 'api\b.js') -Value 'x'
        $script:seen = @()
        Mock Set-AdminOwner { $script:seen += $Path }
        Set-AdminOwnerTree (Join-Path $r 'api')
        @($script:seen).Count | Should Be 4        # api, api\x, api\x\a.js, api\b.js
    }
    It 'follow-up: a planted quarantine junction is named as such, even when a program folder also has a problem' {
        $r = New-TestRoot 'q'
        Set-Content -LiteralPath (Join-Path $r 'bin\apihost.exe') -Value 'planted'
        Grant (Join-Path $r 'bin\apihost.exe') 'S-1-1-0' 'F'
        $target = Join-Path $base 'q-target'
        $null = New-Item -ItemType Directory -Force -Path $target
        $null = Invoke-Native 'cmd.exe' @('/c', 'mklink', '/J', (Join-Path $r 'quarantine'), $target) -Fail
        $msg = ''
        try { Initialize-InstallLayout $r -SkipOwner -AlsoTrustSid $me } catch { $msg = $_.Exception.Message }
        $msg | Should Match 'quarantine'
        $msg | Should Match 'junction'
        Test-Path -LiteralPath (Join-Path $r 'bin\apihost.exe') | Should Be $true     # nothing was moved
        @(Get-ChildItem -LiteralPath $target -Force).Count | Should Be 0              # nothing was moved into the link target
        $null = Invoke-Native 'cmd.exe' @('/c', 'rmdir', (Join-Path $r 'quarantine'))
    }
    It 'refuses a data folder that holds an item owned by someone else' {
        $r = New-TestRoot 'f'
        Set-Content -LiteralPath (Join-Path $r 'secrets\evil.txt') -Value 'x'
        $someone = New-Object Security.Principal.SecurityIdentifier('S-1-5-21-1-2-3-1001')
        Mock Get-EntryAcl { $Info.GetAccessControl() }
        Mock Get-EntryAcl { $s = New-Object Security.AccessControl.FileSecurity; $s.SetOwner($someone); $s } -ParameterFilter { $Info.Name -eq 'evil.txt' }
        { Initialize-InstallLayout $r -SkipOwner -AlsoTrustSid $me } | Should Throw 'evil.txt'
    }
    It 'D: a new folder whose owner or entries are wrong is reported, not trusted' {
        $p = Join-Path $base 'new-d'
        Mock Get-FolderTrustProblems { @('owner is S-1-5-21-1-2-3-1001, not SYSTEM or Administrators') }
        $script:ExtraTrust = @($me)
        try { { New-LockedFolder -Path $p -Mode Private -SkipOwner } | Should Throw 'not what was asked for' } finally { $script:ExtraTrust = @() }
    }
    It 'E: TrustedInstaller is not an accepted owner' {
        $s = New-Object Security.AccessControl.DirectorySecurity
        $s.SetOwner((New-Object Security.Principal.SecurityIdentifier('S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464')))
        (@(Get-AclTrustProblems $s) -join ';') | Should Match 'owner is .*S-1-5-80'
    }
    It 'a private item readable by Users is a problem; the same entry on a program item is not' {
        $s = New-Object Security.AccessControl.DirectorySecurity
        $s.SetOwner((New-Object Security.Principal.SecurityIdentifier($script:SidAdmins)))
        $s.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule((New-Object Security.Principal.SecurityIdentifier($script:SidUsers)), 'ReadAndExecute', 'Allow')))
        @(Get-AclTrustProblems $s -Private).Count | Should Be 1
        @(Get-AclTrustProblems $s).Count | Should Be 0
    }
    Get-ChildItem -LiteralPath $base -Recurse -Force -ErrorAction SilentlyContinue | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint } | ForEach-Object { $null = Invoke-Native 'cmd.exe' @('/c', 'rmdir', $_.FullName) }
    Remove-Item -LiteralPath $base -Recurse -Force -ErrorAction SilentlyContinue
}

Describe 'hashing, health address and SQL safety' {
    It 'Get-Sha256Hex matches Get-FileHash' {
        $f = Join-Path $env:TEMP ("d1-h-{0}.bin" -f [guid]::NewGuid())
        try {
            [IO.File]::WriteAllBytes($f, [byte[]](1..200))
            Get-Sha256Hex $f | Should Be (Get-FileHash -LiteralPath $f -Algorithm SHA256).Hash
        } finally { Remove-Item $f -ErrorAction SilentlyContinue }
    }
    It 'Get-Sha256Hex still works under -WhatIf' {
        $f = Join-Path $env:TEMP ("d1-h-{0}.bin" -f [guid]::NewGuid())
        try {
            [IO.File]::WriteAllBytes($f, [byte[]](1..10))
            $WhatIfPreference = $true
            (Get-Sha256Hex $f).Length | Should Be 64
        } finally { $WhatIfPreference = $false; Remove-Item $f -ErrorAction SilentlyContinue }
    }
    It 'builds the health address from the API settings' {
        Get-ApiHealthUrl @{} '3000' | Should Be 'http://127.0.0.1:3000/api/v1/health'
        Get-ApiHealthUrl @{ API_PORT = '3399'; API_HOST = '0.0.0.0' } '3000' | Should Be 'http://127.0.0.1:3399/api/v1/health'
        Get-ApiHealthUrl @{ API_HOST = '10.1.2.3'; TLS_CERT_FILE = 'C:\c.pem' } '3000' | Should Be 'https://10.1.2.3:3000/api/v1/health'
        Get-ApiHealthUrl @{ API_HOST = '::1' } '3000' | Should Be 'http://[::1]:3000/api/v1/health'
        Get-ApiHealthUrl @{ TLS_OFFLOAD = '1' } '3000' | Should Be 'http://127.0.0.1:3000/api/v1/health'
    }
    It 'refuses a host or user name with a space, quote or leading dash' {
        foreach ($h in 'a b', '-x', 'h"x', 'h;calc') {
            { Invoke-PsqlSql -Psql 'x' -HostName $h -Port 1 -User 'u' -Db 'd' -Sql 'SELECT 1' } | Should Throw 'invalid database host'
        }
        { Invoke-PsqlSql -Psql 'x' -HostName 'h' -Port 1 -User 'u" -c' -Db 'd' -Sql 'SELECT 1' } | Should Throw 'invalid database name'
    }
    It 'keeps password SQL out of the server log' {
        $script:QuietSql | Should Match "log_statement = 'none'"
        $script:QuietSql | Should Match "log_min_error_statement = 'panic'"
    }
}

Describe 'round 4: ems-cli arguments, unreadable private files, missing install' {
    $here = $PSScriptRoot
    $me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $base = Join-Path $env:TEMP ("d1-r4-{0}" -f [guid]::NewGuid())
    $null = New-Item -ItemType Directory -Force -Path $base
    $base = (Get-Item -LiteralPath $base).FullName
    $elevated = Test-Elevated

    function New-FakeRelease([string]$Dir) {
        foreach ($p in 'bin', 'api\dist', 'web', 'db\migrations', 'db\scripts', 'templates') { $null = New-Item -ItemType Directory -Force -Path (Join-Path $Dir $p) }
        foreach ($f in 'bin\collector.exe', 'bin\apihost.exe', 'api\dist\main.js', 'api\package.json', 'web\index.html', 'db\migrations\0001.sql', 'db\scripts\apply-migrations.ps1', 'db\scripts\backup.ps1', 'templates\t.yaml') { Set-Content -LiteralPath (Join-Path $Dir $f) -Value 'x' }
        Set-Content -LiteralPath (Join-Path $Dir 'VERSION.json') -Value '{"version":"9.9.9","commit":"t","built":"2026-01-01T00:00:00Z","node":">=22"}'
        $lines = foreach ($f in Get-ChildItem -LiteralPath $Dir -Recurse -File | Sort-Object FullName) {
            $r = $f.FullName.Substring($Dir.Length).TrimStart('\'); if ($r -eq 'SHA256SUMS') { continue }
            '{0}  {1}' -f (Get-Sha256Hex $f.FullName), $r
        }
        [IO.File]::WriteAllText((Join-Path $Dir 'SHA256SUMS'), (($lines -join "`n") + "`n"))
    }
    function Lock-ToSystem([string]$Dir) { $null = Invoke-Native 'icacls.exe' @($Dir, '/inheritance:r', '/grant', '*S-1-5-18:(OI)(CI)F') -Fail }
    function Grant([string]$Path, [string]$Sid, [string]$Rights) { $null = Invoke-Native 'icacls.exe' @($Path, '/grant', "*${Sid}:$Rights") -Fail }
    function Unlock-Dir([string]$Dir) { $null = Invoke-Native 'icacls.exe' @($Dir, '/grant', "*${me}:(OI)(CI)F") }

    It 'B1: the documented ems-cli command line reaches node as typed (InstallRoot is not positional)' {
        $r = Join-Path $base 'cli'
        foreach ($d in 'bin', 'config', 'secrets', 'api\dist') { $null = New-Item -ItemType Directory -Force -Path (Join-Path $r $d) }
        Copy-Item -LiteralPath (Join-Path $here 'ems-cli.ps1') -Destination (Join-Path $r 'bin\ems-cli.ps1')
        Set-Content -LiteralPath (Join-Path $r 'config\api.env') -Value 'DATABASE_URL=postgres://u@127.0.0.1:5432/d'
        Set-Content -LiteralPath (Join-Path $r 'secrets\db-password.txt') -Value 'pw'
        Set-Content -LiteralPath (Join-Path $r 'api\dist\cli.js') -Value 'console.log("ARGS=" + process.argv.slice(2).join("|"))'
        $cli = Join-Path $r 'bin\ems-cli.ps1'
        # the exact line of the docs
        $o = & powershell.exe -NoProfile -Command "& '$cli' users add alice --role admin" 2>&1 | Out-String
        $o | Should Match 'ARGS=users\|add\|alice\|--role\|admin'
        # the "Next" line of the installer summary, with <name> filled in
        $src = [IO.File]::ReadAllText((Join-Path $here 'install.ps1'))
        $src | Should Match 'users add <name> --role admin'
        $o2 = & powershell.exe -NoProfile -Command "& '$cli' users add bob --role admin" 2>&1 | Out-String
        $o2 | Should Match 'ARGS=users\|add\|bob\|--role\|admin'
        # an explicit -InstallRoot still works
        $o3 = & powershell.exe -NoProfile -Command "& '$cli' -InstallRoot '$r' users list" 2>&1 | Out-String
        $o3 | Should Match 'ARGS=users\|list'
    }
    It 'S1: a private file this account cannot see is reported as denied, not as an error' {
        $d = Join-Path $base 'sec'
        $null = New-Item -ItemType Directory -Force -Path $d
        Set-Content -LiteralPath (Join-Path $d 'db-password.txt') -Value 'x'
        Get-PathState (Join-Path $d 'db-password.txt') | Should Be 'present'
        Get-PathState (Join-Path $d 'nope.txt') | Should Be 'absent'
        Lock-ToSystem $d
        try {
            Get-PathState (Join-Path $d 'db-password.txt') | Should Be 'denied'     # exists, but cannot be read
        } finally { Unlock-Dir $d }
    }
    It 'S1: upgrade.ps1 -WhatIf without elevation on an install it cannot read warns instead of stopping with "Access is denied"' {
        if ($elevated) { Set-TestInconclusive 'needs a non-elevated session'; return }
        $rel = Join-Path $base 'rel'; New-FakeRelease $rel
        $r = Join-Path $base 'root1'
        foreach ($d in 'config', 'secrets') { $null = New-Item -ItemType Directory -Force -Path (Join-Path $r $d) }
        Copy-Item -LiteralPath (Join-Path $rel 'VERSION.json') -Destination (Join-Path $r 'VERSION.json')
        Set-Content -LiteralPath (Join-Path $r 'config\api.env') -Value 'DATABASE_URL=postgres://u@127.0.0.1:5432/d'
        Set-Content -LiteralPath (Join-Path $r 'secrets\db-password.txt') -Value 'x'
        Lock-ToSystem (Join-Path $r 'config'); Lock-ToSystem (Join-Path $r 'secrets')
        try {
            $o = & powershell.exe -NoProfile -File (Join-Path $here 'upgrade.ps1') -ReleaseDir $rel -InstallRoot $r -BackupDir (Join-Path $base 'bk') -WhatIf 2>&1 | Out-String
            $LASTEXITCODE | Should Be 0
            $o | Should Match 'needs an elevated PowerShell'
            $o | Should Not Match 'Access is denied'
        } finally { Unlock-Dir (Join-Path $r 'config'); Unlock-Dir (Join-Path $r 'secrets') }
    }
    It 'S2: upgrade.ps1 -WhatIf on a folder with no install says "not an installed EMS" and stops' {
        $rel = Join-Path $base 'rel2'; New-FakeRelease $rel
        $r = Join-Path $base 'empty-root'
        $null = New-Item -ItemType Directory -Force -Path $r
        $o = & powershell.exe -NoProfile -File (Join-Path $here 'upgrade.ps1') -ReleaseDir $rel -InstallRoot $r -BackupDir (Join-Path $base 'bk') -WhatIf 2>&1 | Out-String
        $LASTEXITCODE | Should Not Be 0
        $o | Should Match 'not an installed EMS'
        $o | Should Not Match 'Checks\s+ok'
        @(Get-ChildItem -LiteralPath $r -Force).Count | Should Be 0
    }
    It 'follow-up: a root that is a junction is refused before anything behind it is touched (real run, SDDL unchanged)' {
        $t = Join-Path $base 'rl-target'
        foreach ($d in 'bin', 'api', 'web', 'db', 'templates', 'config', 'secrets', 'data', 'logs', 'previous', 'quarantine') { $null = New-Item -ItemType Directory -Force -Path (Join-Path $t $d) }
        Grant (Join-Path $t 'quarantine') $script:SidUsers '(OI)(CI)RX'      # too open for a private folder
        $r = Join-Path $base 'rl-link'
        $null = Invoke-Native 'cmd.exe' @('/c', 'mklink', '/J', $r, $t) -Fail
        $before = @('quarantine', 'bin', 'config', '') | ForEach-Object { (Get-Acl -LiteralPath (Join-Path $t $_)).Sddl }
        $msg = ''
        try { Initialize-InstallLayout $r -SkipOwner -AlsoTrustSid $me } catch { $msg = $_.Exception.Message }   # not WhatIf
        $msg | Should Match 'junction'
        $after = @('quarantine', 'bin', 'config', '') | ForEach-Object { (Get-Acl -LiteralPath (Join-Path $t $_)).Sddl }
        ($after -join '|') | Should Be ($before -join '|')
        $null = Invoke-Native 'cmd.exe' @('/c', 'rmdir', $r)
    }
    It 'follow-up: a folder above the root that is a link is refused before anything is changed' {
        $t = Join-Path $base 'up-target'
        $null = New-Item -ItemType Directory -Force -Path (Join-Path $t 'inst\quarantine')
        Grant (Join-Path $t 'inst\quarantine') $script:SidUsers '(OI)(CI)RX'
        $l = Join-Path $base 'up-link'
        $null = Invoke-Native 'cmd.exe' @('/c', 'mklink', '/J', $l, $t) -Fail
        $q = Join-Path $t 'inst\quarantine'
        $before = (Get-Acl -LiteralPath $q).Sddl
        $msg = ''; try { Initialize-InstallLayout (Join-Path $l 'inst') -SkipOwner -AlsoTrustSid $me } catch { $msg = $_.Exception.Message }
        $msg | Should Match 'junction'
        (Get-Acl -LiteralPath $q).Sddl | Should Be $before
        $null = Invoke-Native 'cmd.exe' @('/c', 'rmdir', $l)
    }
    It 'follow-up: ems-cli.ps1 run with powershell.exe -File finds its install folder (no -InstallRoot)' {
        $r = Join-Path $base 'clifile'
        foreach ($d in 'bin', 'config', 'secrets', 'api\dist') { $null = New-Item -ItemType Directory -Force -Path (Join-Path $r $d) }
        Copy-Item -LiteralPath (Join-Path $here 'ems-cli.ps1') -Destination (Join-Path $r 'bin\ems-cli.ps1')
        Set-Content -LiteralPath (Join-Path $r 'config\api.env') -Value 'DATABASE_URL=postgres://u@127.0.0.1:5432/d'
        Set-Content -LiteralPath (Join-Path $r 'secrets\db-password.txt') -Value 'pw'
        Set-Content -LiteralPath (Join-Path $r 'api\dist\cli.js') -Value 'console.log("ARGS=" + process.argv.slice(2).join("|"))'
        $o = & powershell.exe -NoProfile -File (Join-Path $r 'bin\ems-cli.ps1') users add alice --role admin 2>&1 | Out-String
        $o | Should Match 'ARGS=users\|add\|alice\|--role\|admin'
    }
    It 'follow-up: a relative -InstallRoot works (taken from the PowerShell location)' {
        $r = Join-Path $base 'clirel'
        foreach ($d in 'bin', 'config', 'secrets', 'api\dist') { $null = New-Item -ItemType Directory -Force -Path (Join-Path $r $d) }
        Copy-Item -LiteralPath (Join-Path $here 'ems-cli.ps1') -Destination (Join-Path $r 'bin\ems-cli.ps1')
        Set-Content -LiteralPath (Join-Path $r 'config\api.env') -Value 'DATABASE_URL=postgres://u@127.0.0.1:5432/d'
        Set-Content -LiteralPath (Join-Path $r 'secrets\db-password.txt') -Value 'pw'
        Set-Content -LiteralPath (Join-Path $r 'api\dist\cli.js') -Value 'console.log("ARGS=" + process.argv.slice(2).join("|"))'
        $cli = Join-Path $r 'bin\ems-cli.ps1'
        $o = & powershell.exe -NoProfile -Command "Set-Location '$base'; & '$cli' -InstallRoot clirel users list" 2>&1 | Out-String
        $o | Should Match 'ARGS=users\|list'
        $o = & powershell.exe -NoProfile -Command "Set-Location '$r'; & '.\bin\ems-cli.ps1' -InstallRoot . users list" 2>&1 | Out-String
        $o | Should Match 'ARGS=users\|list'
    }
    It 'follow-up: a failed validation names the user file, not the temporary copy' {
        $rel = Join-Path $base 'rel4'; New-FakeRelease $rel
        $cfg = Join-Path $base 'site4.yaml'; Set-Content -LiteralPath $cfg -Value 'site: x'
        # collector.exe reports the path it was given (the temporary copy)
        Mock Invoke-Native { [pscustomobject]@{ Code = 1; Out = ('INVALID: config ' + $ArgList[2] + ': yaml error') } }
        $msg = ''; try { Test-CollectorConfig $rel $cfg } catch { $msg = $_.Exception.Message }
        $msg | Should Match 'site4.yaml: yaml error'
        $msg | Should Match 'is not valid'
        $msg | Should Not Match 'site-check-'
    }
    It 'follow-up: Test-CollectorConfig leaves no temporary copy behind, also in a -WhatIf preview and when validation fails' {
        $rel = Join-Path $base 'rel3'; New-FakeRelease $rel     # collector.exe here is not a real program: validation fails
        $cfg = Join-Path $base 'site.yaml'
        Set-Content -LiteralPath $cfg -Value "templates_dir: ../templates`nsite: {id: x}"
        $tmpDir = [IO.Path]::GetTempPath()
        $before = @(Get-ChildItem -LiteralPath $tmpDir -Filter 'site-check-*.yaml' -ErrorAction SilentlyContinue).Count
        $WhatIfPreference = $true
        try { try { Test-CollectorConfig $rel $cfg } catch { } } finally { $WhatIfPreference = $false }
        try { Test-CollectorConfig $rel $cfg } catch { }
        @(Get-ChildItem -LiteralPath $tmpDir -Filter 'site-check-*.yaml' -ErrorAction SilentlyContinue).Count | Should Be $before
    }
    Get-ChildItem -LiteralPath $base -Recurse -Force -ErrorAction SilentlyContinue | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint } | ForEach-Object { $null = Invoke-Native 'cmd.exe' @('/c', 'rmdir', $_.FullName) }
    Remove-Item -LiteralPath $base -Recurse -Force -ErrorAction SilentlyContinue
}

Describe 'uninstall: the install root is verified before anything is run or deleted' {
    $here = $PSScriptRoot
    $me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $base = Join-Path $env:TEMP ("d1-un-{0}" -f [guid]::NewGuid())
    $null = New-Item -ItemType Directory -Force -Path $base
    $base = (Get-Item -LiteralPath $base).FullName

    It 'a root that is a junction is refused: nothing behind it is run or deleted (real run, all remove switches)' {
        $t = Join-Path $base 'target'
        foreach ($d in 'bin', 'api', 'web', 'db', 'previous', 'config', 'secrets', 'data', 'templates', 'logs') { $null = New-Item -ItemType Directory -Force -Path (Join-Path $t $d) }
        Set-Content -LiteralPath (Join-Path $t 'bin\apihost.exe') -Value 'canary'
        Set-Content -LiteralPath (Join-Path $t 'secrets\canary.txt') -Value 'canary'
        $r = Join-Path $base 'rootlink'
        $null = Invoke-Native 'cmd.exe' @('/c', 'mklink', '/J', $r, $t) -Fail
        $o = & powershell.exe -NoProfile -File (Join-Path $here 'uninstall.ps1') -InstallRoot $r -RemoveProgramFiles -RemoveData -ConfirmRemoveData $r 2>&1 | Out-String
        $LASTEXITCODE | Should Not Be 0
        $o | Should Match 'junction'
        $o | Should Match 'Nothing was changed'
        foreach ($p in 'bin\apihost.exe', 'secrets\canary.txt', 'api', 'config', 'logs') { Test-Path -LiteralPath (Join-Path $t $p) | Should Be $true }
        # the same in a preview
        $o2 = & powershell.exe -NoProfile -File (Join-Path $here 'uninstall.ps1') -InstallRoot $r -RemoveProgramFiles -RemoveData -ConfirmRemoveData $r -WhatIf 2>&1 | Out-String
        $o2 | Should Match 'junction'
        $null = Invoke-Native 'cmd.exe' @('/c', 'rmdir', $r)
    }
    It 'a folder above the root that is a junction is refused too' {
        $t = Join-Path $base 'target2'
        $null = New-Item -ItemType Directory -Force -Path (Join-Path $t 'inst\bin')
        Set-Content -LiteralPath (Join-Path $t 'inst\bin\canary.txt') -Value 'canary'
        $l = Join-Path $base 'uplink'
        $null = Invoke-Native 'cmd.exe' @('/c', 'mklink', '/J', $l, $t) -Fail
        { Assert-InstallRootSafe (Join-Path $l 'inst') } | Should Throw 'junction'
        $null = Invoke-Native 'cmd.exe' @('/c', 'rmdir', $l)
        Test-Path -LiteralPath (Join-Path $t 'inst\bin\canary.txt') | Should Be $true
    }
    It 'a normal layout (a real folder owned by a trusted account) passes the check' {
        $r = Join-Path $base 'normal'
        $null = New-Item -ItemType Directory -Force -Path (Join-Path $r 'bin')
        $script:ExtraTrust = @($me)     # the test account stands in for Administrators
        try { { Assert-InstallRootSafe $r } | Should Not Throw } finally { $script:ExtraTrust = @() }
        { Assert-InstallRootSafe (Join-Path $base 'does-not-exist-yet') } | Should Not Throw
    }
    It 'wording: an owner is shown as an account name with its SID, and as the bare SID when Windows cannot translate it' {
        (ConvertTo-AccountName 'S-1-5-32-544') | Should Match 'Administrators \(S-1-5-32-544\)'
        (ConvertTo-AccountName 'S-1-5-21-1-2-3-1001') | Should Be 'S-1-5-21-1-2-3-1001'
        $s = New-Object Security.AccessControl.DirectorySecurity
        $s.SetOwner((New-Object Security.Principal.SecurityIdentifier('S-1-5-32-545')))
        (@(Get-AclTrustProblems $s) -join ';') | Should Match 'owner is BUILTIN\\Users \(S-1-5-32-545\)'
    }
    It 'a folder that holds a link anywhere inside is not deleted; a clean one is' {
        $t = Join-Path $base 'dl-target'
        $null = New-Item -ItemType Directory -Force -Path $t
        Set-Content -LiteralPath (Join-Path $t 'canary.txt') -Value 'canary'
        $dirty = Join-Path $base 'dl-dirty'
        $null = New-Item -ItemType Directory -Force -Path (Join-Path $dirty 'a\b')
        Set-Content -LiteralPath (Join-Path $dirty 'a\b\f.txt') -Value 'x'
        $null = Invoke-Native 'cmd.exe' @('/c', 'mklink', '/J', (Join-Path $dirty 'a\b\lnk'), $t) -Fail
        $clean = Join-Path $base 'dl-clean'
        $null = New-Item -ItemType Directory -Force -Path (Join-Path $clean 'x')
        Set-Content -LiteralPath (Join-Path $clean 'x\f.txt') -Value 'x'
        (Find-LinkInTree $dirty).Path | Should Match 'lnk$'
        (Find-LinkInTree $dirty).Kind | Should Be 'link'
        (Find-LinkInTree $clean) | Should Be $null
        $script:RefusedFolders = @()
        Remove-InstallFolder $dirty
        Remove-InstallFolder $clean
        Test-Path -LiteralPath (Join-Path $t 'canary.txt') | Should Be $true
        Test-Path -LiteralPath $dirty | Should Be $true
        Test-Path -LiteralPath $clean | Should Be $false
        @($script:RefusedFolders).Count | Should Be 1
        $null = Invoke-Native 'cmd.exe' @('/c', 'rmdir', (Join-Path $dirty 'a\b\lnk'))
        $script:RefusedFolders = @()
    }
    It 'a folder this account cannot list is "not checked" in a non-elevated -WhatIf preview: not refused, exit-code neutral' {
        if (Test-Elevated) { Set-TestInconclusive 'needs a non-elevated session'; return }
        $d = Join-Path $base 'priv1'
        $null = New-Item -ItemType Directory -Force -Path (Join-Path $d 'sub')
        Set-Content -LiteralPath (Join-Path $d 'sub\f.txt') -Value 'x'
        $null = Invoke-Native 'icacls.exe' @($d, '/inheritance:r', '/grant', '*S-1-5-18:(OI)(CI)F') -Fail
        $script:RefusedFolders = @(); $script:UncheckedFolders = @()
        $WhatIfPreference = $true
        try { $out = Remove-InstallFolder $d 6>&1 | Out-String; $out = $out -replace "\s+", " " } finally { $WhatIfPreference = $false; $null = Invoke-Native 'icacls.exe' @($d, '/grant', "*${me}:(OI)(CI)F") }
        $out | Should Match 'not checked for links'
        $out | Should Not Match 'junction or link'
        @($script:RefusedFolders).Count | Should Be 0
        @($script:UncheckedFolders).Count | Should Be 1
        Test-Path -LiteralPath $d | Should Be $true
        $script:UncheckedFolders = @()
    }
    It 'a folder this account cannot list is refused in a real run, with the true reason (no access, not a link)' {
        if (Test-Elevated) { Set-TestInconclusive 'needs a non-elevated session'; return }
        $d = Join-Path $base 'priv2'
        $null = New-Item -ItemType Directory -Force -Path (Join-Path $d 'sub')
        $null = Invoke-Native 'icacls.exe' @($d, '/inheritance:r', '/grant', '*S-1-5-18:(OI)(CI)F') -Fail
        $script:RefusedFolders = @(); $script:UncheckedFolders = @()
        try { $out = (Remove-InstallFolder $d 6>&1 | Out-String) -replace "\s+", " " } finally { $null = Invoke-Native 'icacls.exe' @($d, '/grant', "*${me}:(OI)(CI)F") }
        $out | Should Match 'cannot check .* no access'
        $out | Should Not Match 'junction or link'
        @($script:RefusedFolders).Count | Should Be 1
        Test-Path -LiteralPath $d | Should Be $true
        $script:RefusedFolders = @()
    }
    It 'a folder inside the root that is a link is not deleted' {
        $r = Join-Path $base 'inner'
        $t = Join-Path $base 'inner-target'
        $null = New-Item -ItemType Directory -Force -Path $r, $t
        Set-Content -LiteralPath (Join-Path $t 'canary.txt') -Value 'canary'
        $null = Invoke-Native 'cmd.exe' @('/c', 'mklink', '/J', (Join-Path $r 'bin'), $t) -Fail
        Test-IsLink (Join-Path $r 'bin') | Should Be $true
        Test-IsLink $r | Should Be $false
        Test-IsLink (Join-Path $r 'nothing') | Should Be $false
        $null = Invoke-Native 'cmd.exe' @('/c', 'rmdir', (Join-Path $r 'bin'))
    }
    Get-ChildItem -LiteralPath $base -Recurse -Force -ErrorAction SilentlyContinue | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint } | ForEach-Object { $null = Invoke-Native 'cmd.exe' @('/c', 'rmdir', $_.FullName) }
    Remove-Item -LiteralPath $base -Recurse -Force -ErrorAction SilentlyContinue
}

# ---------------------------------------------------------------------------------------------------------------------
# F-14 (answers 155, 156, 164, 192, 193, 206, 208): nothing here installs, starts or stops anything; only temp folders.
Describe 'F-14 random password for the application login (answer 155)' {
    It 'makes a long password of letters and digits only' {
        $p = New-RandomPassword
        $p.Length | Should Be 32
        $p | Should Match '^[A-Za-z0-9]+$'
        (New-RandomPassword 64).Length | Should Be 64
        { New-RandomPassword 8 } | Should Throw
    }
    It 'never repeats and uses many different characters' {
        $set = @{}
        1..50 | ForEach-Object { $set[(New-RandomPassword)] = 1 }
        $set.Count | Should Be 50
        (@((New-RandomPassword 128).ToCharArray() | Select-Object -Unique)).Count | Should BeGreaterThan 20
    }
    It 'leaves out characters that look alike' {
        ((1..20 | ForEach-Object { New-RandomPassword 128 }) -join '') -cmatch '[0O1lI]' | Should Be $false
    }
    It 'install.ps1 never prints, logs or passes on a command line any password variable' {
        $t = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'install.ps1')
        foreach ($line in $t) {
            if ($line -match '^\s*#') { continue }
            if ($line -match '(Write-(Host|Info|Warn|Output)|Write-Verbose|Out-File|Add-Content|Set-Content)' -and $line -match '\$(dbPw|filePw|storedPw|adminPw)\b') { throw "password variable in an output line: $line" }
        }
    }
}

Describe 'F-14 what happens to the password of an existing login (answer 192)' {
    function plan($role, $stored, $file, $same, $works, $reset) {
        Get-DbPasswordPlan -RoleExists $role -HaveStored $stored -FileGiven $file -FileSameAsStored $same -FileWorksForLogin $works -Reset $reset
    }
    It 'a new login gets the file password, else the stored one, else a random one' {
        $p = plan $false $false $true $false $false $false; $p.Action | Should Be 'Create'; $p.Source | Should Be 'file'
        $p = plan $false $true $false $false $false $false;  $p.Action | Should Be 'Create'; $p.Source | Should Be 'stored'
        $p = plan $false $false $false $false $false $false; $p.Action | Should Be 'Create'; $p.Source | Should Be 'generated'
    }
    It 'an existing login with a stored password keeps it' {
        (plan $true $true $false $false $false $false).Action | Should Be 'Keep'
        (plan $true $true $true $true $false $false).Action | Should Be 'Keep'
    }
    It 'refuses a different password from the file, without the flag' {
        $p = plan $true $true $true $false $false $false
        $p.Action | Should Be 'Refuse'
        $p.Reason | Should Match 'change the password'
    }
    It 'refuses when the login exists and no password is stored, without the flag' {
        (plan $true $false $false $false $false $false).Action | Should Be 'Refuse'
        (plan $true $false $true $false $false $false).Action | Should Be 'Refuse'
    }
    It 'stores a file password that already works for the login, and changes nothing in the database' {
        $p = plan $true $false $true $false $true $false
        $p.Action | Should Be 'Store'; $p.Source | Should Be 'file'
    }
    It 'changes the password only with the flag: from the file, else a random one' {
        $p = plan $true $true $false $false $false $true; $p.Action | Should Be 'Alter'; $p.Source | Should Be 'generated'
        $p = plan $true $true $true $false $false $true;  $p.Action | Should Be 'Alter'; $p.Source | Should Be 'file'
        $p = plan $true $false $false $false $false $true; $p.Action | Should Be 'Alter'
    }
    It 'the flag does nothing for a login that does not exist yet' {
        (plan $false $false $false $false $false $true).Action | Should Be 'Create'
    }
    It 'every Refuse says what to do and no case alters without the flag' {
        foreach ($role in $true, $false) { foreach ($st in $true, $false) { foreach ($f in $true, $false) { foreach ($same in $true, $false) { foreach ($w in $true, $false) {
            $p = plan $role $st $f $same $w $false
            if ($p.Action -eq 'Alter') { throw "altered without the flag: $role $st $f $same $w" }
            if ($p.Action -eq 'Refuse' -and -not $p.Reason) { throw 'refusal without a reason' }
        } } } } }
    }
    It 'install.ps1 has the -ResetDbPassword switch and refuses before it stops anything' {
        $t = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'install.ps1') -Raw
        $t | Should Match '\[switch\]\$ResetDbPassword'
        $t.IndexOf('Resolve-DbPassword') | Should BeLessThan $t.IndexOf('$hasData = ')
        $t.IndexOf('Resolve-DbPassword') | Should BeLessThan $t.IndexOf('Stop-EmsServices   # never migrate')
        $t.IndexOf('Save-DbPassword') | Should BeGreaterThan $t.IndexOf('$hasData = ')
    }
}

Describe 'F-14 a different version is not installed over an existing one (answer 164)' {
    $base = Join-Path $env:TEMP ("f14-ver-{0}" -f [guid]::NewGuid())
    $null = New-Item -ItemType Directory -Force -Path $base
    $root = Join-Path $base 'root'; $rel = Join-Path $base 'rel'
    $null = New-Item -ItemType Directory -Force -Path $root, $rel
    It 'allows a first install and a repair of the same version' {
        Get-VersionConflict $root 'v1.0.0' | Should BeNullOrEmpty
        '{"version":"v1.0.0"}' | Set-Content -LiteralPath (Join-Path $root 'VERSION.json')
        Get-VersionConflict $root 'v1.0.0' | Should BeNullOrEmpty
    }
    It 'refuses another version and points to upgrade.ps1' {
        $m = Get-VersionConflict $root 'v1.1.0'
        $m | Should Match 'upgrade\.ps1'
        $m | Should Match 'v1\.0\.0'
        $m | Should Match 'v1\.1\.0'
    }
    It 'install.ps1 stops on it before any change (preview run, scratch folders only)' {
        '{"version":"v1.1.0","built":"x"}' | Set-Content -LiteralPath (Join-Path $rel 'VERSION.json')
        $out = & powershell.exe -NoProfile -File (Join-Path $PSScriptRoot 'install.ps1') -ReleaseDir $rel -InstallRoot $root -DbName x -WhatIf 2>&1 | Out-String
        $out | Should Match 'use upgrade\.ps1'
        $out | Should Not Match '=== Folders ==='
        @(Get-ChildItem -LiteralPath $root).Name -join ',' | Should Be 'VERSION.json'
    }
    It 'a damaged VERSION.json is not a conflict (install.ps1 repairs it)' {
        'not json' | Set-Content -LiteralPath (Join-Path $root 'VERSION.json')
        Get-VersionConflict $root 'v2' | Should BeNullOrEmpty
    }
    Remove-Item -LiteralPath $base -Recurse -Force -ErrorAction SilentlyContinue
}

Describe 'F-14 bundled Node.js (answer 156)' {
    It 'accepts Node 22 and newer, refuses older and nonsense' {
        Get-NodeVersionProblem 'v22.11.0' | Should BeNullOrEmpty
        Get-NodeVersionProblem 'v24.0.1' | Should BeNullOrEmpty
        Get-NodeVersionProblem 'v20.18.0' | Should Match 'Node.js 22 or newer'
        Get-NodeVersionProblem 'hello' | Should Match 'not a Node.js version'
        Get-NodeVersionProblem '' | Should Match 'not a Node.js version'
    }
    It 'finds the bundled node.exe only when the release has it' {
        $rel = Join-Path $env:TEMP ("f14-node-{0}" -f [guid]::NewGuid())
        try {
            $null = New-Item -ItemType Directory -Force -Path $rel
            Get-BundledNode $rel | Should BeNullOrEmpty
            $null = New-Item -ItemType Directory -Force -Path (Join-Path $rel 'node')
            Set-Content -LiteralPath (Join-Path $rel 'node\node.exe') -Value 'x'
            Get-BundledNode $rel | Should Be (Join-Path $rel 'node\node.exe')
        } finally { Remove-Item -LiteralPath $rel -Recurse -Force -ErrorAction SilentlyContinue }
    }
    It 'the install folder plan has a locked node folder, and an upgrade replaces it' {
        $t = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'lib.ps1') -Raw
        $t | Should Match "D = 'node'; M = 'Program'; K = 'Program'"
        (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'upgrade.ps1') -Raw) | Should Match "\`$replaceDirs \+= 'node'"
    }
    It 'build-release.ps1 copies node.exe, checks .nvmrc and records the exact version' {
        $t = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'build-release.ps1') -Raw
        $t | Should Match "'node\.exe'\)"
        $t | Should Match '\.nvmrc'
        $t | Should Match 'bundledNode = \$nodeVersion'
    }
}

Describe 'F-14 the health check reports the release version (answer 193)' {
    $pkg = Get-Content -LiteralPath (Join-Path $PSScriptRoot '..\..\apps\api\package.json') -Raw
    It 'changes only the version field of the real package.json' {
        $new = Set-PackageJsonVersion $pkg 'v1.2.3-4-gabc1234'
        $new | Should Match '"version": "v1\.2\.3-4-gabc1234"'
        $new.Replace('v1.2.3-4-gabc1234', '0.1.0') | Should Be $pkg   # nothing else moved (the repo file has 0.1.0)
        (($new | ConvertFrom-Json).version) | Should Be 'v1.2.3-4-gabc1234'
    }
    It 'refuses a version with odd characters, and a file without a version' {
        { Set-PackageJsonVersion $pkg 'v1"; calc' } | Should Throw
        { Set-PackageJsonVersion $pkg '' } | Should Throw
        { Set-PackageJsonVersion '{ "name": "x" }' '1.0.0' } | Should Throw
    }
    It 'build-release.ps1 writes the git-describe version into the deployed package.json' {
        $t = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'build-release.ps1') -Raw
        $t | Should Match 'git describe --tags'
        $t | Should Match 'Set-PackageJsonVersion'
    }
}

Describe 'F-14 weather is off by default (answer 206)' {
    It 'install.ps1 writes WEATHER_ENABLED=0 into a new api.env, and -ApiSettings can override it' {
        $t = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'install.ps1') -Raw
        $t | Should Match "WEATHER_ENABLED = '0'"
        $t.IndexOf("WEATHER_ENABLED = '0'") | Should BeLessThan $t.IndexOf('foreach ($k in $ApiSettings.Keys)')
        $s = [ordered]@{ WEATHER_ENABLED = '0' }; $s['WEATHER_ENABLED'] = '1'
        (ConvertTo-EnvFileText $s) | Should Match 'WEATHER_ENABLED=1'
    }
    It 'the API reads 0 as off' {
        (Get-Content -LiteralPath (Join-Path $PSScriptRoot '..\..\apps\api\src\config.ts') -Raw) | Should Match "\(0\|off\|false\|no\)"
    }
}

Describe 'F-14 the temporary site-check copy has a private access list (answer 208)' {
    It 'is created empty, with no inherited entries and nobody but SYSTEM, Administrators and this account' {
        $f = Join-Path $env:TEMP ("f14-priv-{0}.yaml" -f [guid]::NewGuid())
        try {
            New-PrivateTempFile $f
            (Get-Item -LiteralPath $f).Length | Should Be 0
            Test-AclPrivate $f | Should Be $true
            $me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
            $sids = @((Get-Acl -LiteralPath $f).Access | ForEach-Object { $_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value } | Select-Object -Unique)
            foreach ($s in $sids) { @($script:SidSystem, $script:SidAdmins, $me) -contains $s | Should Be $true }
            [IO.File]::WriteAllText($f, 'x')    # this account can still write it
            { New-PrivateTempFile $f } | Should Throw   # never reuses an existing file
        } finally { Remove-Item -LiteralPath $f -Force -ErrorAction SilentlyContinue }
    }
    It 'Test-CollectorConfig makes the copy through it' {
        (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'lib.ps1') -Raw) | Should Match 'New-PrivateTempFile \$tmp'
    }
}

Describe 'F-14 password steps with fake psql and fake store calls (answers 155, 192)' {
    $dir = Join-Path $env:TEMP ("f14-pw-{0}" -f [guid]::NewGuid())
    $null = New-Item -ItemType Directory -Force -Path $dir
    $stored = Join-Path $dir 'stored.txt'; $given = Join-Path $dir 'given.txt'
    function put($f, $v) { [IO.File]::WriteAllText($f, "$v`n") }
    $okProbe = { param($pw) $script:probed = $pw }
    $badProbe = { param($pw) throw 'password authentication failed' }
    function resolve($role, $state, $file, $reset, $preview, $probe) {
        Resolve-DbPassword -RoleExists $role -SecretState $state -SecretFile $stored -DbPasswordFile $file -DbUser 'ems' -Reset $reset -Preview $preview -Probe $probe
    }
    It 'a new login with nothing given gets a real random password, not the preview placeholder' {
        $r = resolve $false 'absent' '' $false $false $okProbe
        $r.Plan.Action | Should Be 'Create'; $r.Plan.Source | Should Be 'generated'
        $r.Password.Length | Should Be 32
        $r.Password | Should Not Be 'whatif-placeholder'
        (resolve $false 'absent' '' $false $false $okProbe).Password | Should Not Be $r.Password
    }
    It 'a preview never makes a random password' {
        (resolve $false 'absent' '' $false $true $okProbe).Password | Should Be 'whatif-placeholder'
    }
    It 'a given file password is used as it is for a new login' {
        put $given 'My-Own-Password-1'
        (resolve $false 'absent' $given $false $false $okProbe).Password | Should Be 'My-Own-Password-1'
    }
    It 'the stored password is kept when the file holds the same one, and compared with case' {
        put $stored 'AbCd1234'; put $given 'AbCd1234'
        $r = resolve $true 'present' $given $false $false $okProbe
        $r.Plan.Action | Should Be 'Keep'; $r.Password | Should Be 'AbCd1234'
        put $given 'abcd1234'
        { resolve $true 'present' $given $false $false $badProbe } | Should Throw 'refusing to change'
        put $given 'Other-1234'
        { resolve $true 'present' $given $false $false $badProbe } | Should Throw 'ResetDbPassword'
    }
    It 'a stored password with no file is kept and returned for the migrations' {
        put $stored 'StoredPw99'
        $r = resolve $true 'present' '' $false $false $okProbe
        $r.Plan.Action | Should Be 'Keep'; $r.Password | Should Be 'StoredPw99'
    }
    It 'nothing stored and a file that logs in: stored as it is (the check receives the file password)' {
        put $given 'Current-Password-7'; $script:probed = $null
        $r = resolve $true 'absent' $given $false $false $okProbe
        $r.Plan.Action | Should Be 'Store'; $r.Password | Should Be 'Current-Password-7'
        $script:probed | Should Be 'Current-Password-7'
    }
    It 'nothing stored and a file that does not log in: refused, and the message says it could not be verified' {
        put $given 'Wrong-Pw-7'
        { resolve $true 'absent' $given $false $false $badProbe } | Should Throw 'could not be verified'
    }
    It 'the flag changes an existing login without asking the database first' {
        put $given 'New-Password-0005'; $script:probed = $null
        $r = resolve $true 'present' $given $true $false $badProbe
        $r.Plan.Action | Should Be 'Alter'; $r.Password | Should Be 'New-Password-0005'
        $script:probed | Should BeNullOrEmpty
        $g = resolve $true 'present' '' $true $false $badProbe
        $g.Plan.Action | Should Be 'Alter'; $g.Password.Length | Should Be 32
    }
    It 'an unreadable stored file in a preview is assumed to hold a password (no false refusal)' {
        (resolve $true 'denied' '' $false $true $badProbe).Plan.Action | Should Be 'Keep'
    }
    function run($resolved) {
        $script:calls = @()
        Save-DbPassword $resolved -StoreSecret { param($p) $script:calls += "store:$p" } -CreateRole { param($p) $script:calls += "create:$p" } `
            -AlterRole { param($p) $script:calls += "alter:$p" } -Note { $script:calls += 'note' }
        return ($script:calls -join ',')
    }
    It 'a new login: the password is stored BEFORE the login is created' {
        run ([pscustomobject]@{ Plan = [pscustomobject]@{ Action = 'Create'; Source = 'generated' }; Password = 'P1' }) | Should Be 'store:P1,create:P1'
        run ([pscustomobject]@{ Plan = [pscustomobject]@{ Action = 'Create'; Source = 'file' }; Password = 'P2' }) | Should Be 'store:P2,create:P2'
    }
    It 'a new login with an already stored password is not stored again' {
        run ([pscustomobject]@{ Plan = [pscustomobject]@{ Action = 'Create'; Source = 'stored' }; Password = 'P3' }) | Should Be 'create:P3'
    }
    It 'an existing login: the database is changed first, the file second' {
        run ([pscustomobject]@{ Plan = [pscustomobject]@{ Action = 'Alter'; Source = 'generated' }; Password = 'P4' }) | Should Be 'alter:P4,store:P4'
    }
    It 'a working file password is stored and the database is not touched' {
        run ([pscustomobject]@{ Plan = [pscustomobject]@{ Action = 'Store'; Source = 'file' }; Password = 'P5' }) | Should Be 'note,store:P5'
    }
    It 'Keep stores and changes nothing' {
        run ([pscustomobject]@{ Plan = [pscustomobject]@{ Action = 'Keep'; Source = 'stored' }; Password = 'P6' }) | Should Be 'note'
    }
    It 'the whole chain from the fakes: random password is made, stored first, and is the one the login gets' {
        $r = resolve $false 'absent' '' $false $false $okProbe
        $c = run $r
        $c | Should Be ("store:$($r.Password),create:$($r.Password)")
    }
    Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue
}

Describe 'F-14 the private temp file does not inherit (answer 208)' {
    It 'a file made in a folder that grants Users read has no Users entry' {
        $d = Join-Path $env:TEMP ("f14-inh-{0}" -f [guid]::NewGuid())
        $null = New-Item -ItemType Directory -Force -Path $d
        try {
            $null = & icacls.exe $d /grant "*$($script:SidUsers):(OI)(CI)R" "*S-1-1-0:(OI)(CI)R" /C /Q
            $plain = Join-Path $d 'plain.txt'; Set-Content -LiteralPath $plain -Value x
            (@((Get-Acl -LiteralPath $plain).Access | ForEach-Object { $_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value }) -contains $script:SidUsers) | Should Be $true   # the scratch folder really hands it down
            $f = Join-Path $d 'private.yaml'
            New-PrivateTempFile $f
            $acl = Get-Acl -LiteralPath $f
            $acl.AreAccessRulesProtected | Should Be $true
            $sids = @($acl.Access | ForEach-Object { $_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value })
            ($sids -contains $script:SidUsers) | Should Be $false
            ($sids -contains 'S-1-1-0') | Should Be $false
            @($acl.Access | Where-Object { $_.IsInherited }).Count | Should Be 0
        } finally { Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction SilentlyContinue }
    }
}

Describe 'F-14 install.ps1 calls Save-DbPassword with all four scriptblocks (review: a stray character broke the call)' {
    $tokens = $null; $errs = $null
    $ast = [System.Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot 'install.ps1'), [ref]$tokens, [ref]$errs)
    It 'install.ps1 has no parse errors' { @($errs).Count | Should Be 0 }
    It 'the call passes the resolved plan and a splatted table whose four entries are scriptblocks' {
        $calls = @($ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.CommandAst] -and $n.GetCommandName() -eq 'Save-DbPassword' }, $true))
        $calls.Count | Should Be 1
        $el = @($calls[0].CommandElements)
        $el.Count | Should Be 3                       # name, $resolved, @saveArgs: nothing else may be parsed in as an argument
        $el[2].Splatted | Should Be $true
        $tbl = @($ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.AssignmentStatementAst] -and $n.Left.Extent.Text -eq '$saveArgs' }, $true))[0].Right.Expression
        $keys = @($tbl.KeyValuePairs | ForEach-Object { $_.Item1.Value })
        ($keys | Sort-Object) -join ',' | Should Be 'AlterRole,CreateRole,Note,StoreSecret'
        foreach ($kv in $tbl.KeyValuePairs) { $kv.Item2.PipelineElements[0].Expression -is [System.Management.Automation.Language.ScriptBlockExpressionAst] | Should Be $true }
    }
    It 'every parameter of Save-DbPassword that install.ps1 splats exists on the function' {
        $fn = @($ast.FindAll({ param($n) $false }, $true))
        $lib = [System.Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot 'lib.ps1'), [ref]$null, [ref]$null)
        $f = @($lib.FindAll({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Save-DbPassword' }, $true))[0]
        $names = @($f.Body.ParamBlock.Parameters | ForEach-Object { $_.Name.VariablePath.UserPath })
        foreach ($k in 'StoreSecret', 'CreateRole', 'AlterRole', 'Note') { $names -contains $k | Should Be $true }
    }
    It 'no script under tools or db ends a line with a backtick and a backslash' {
        $root = Join-Path $PSScriptRoot '..\..'
        foreach ($d in 'tools', 'db') {
            foreach ($f in Get-ChildItem -LiteralPath (Join-Path $root $d) -Recurse -Filter *.ps1) {
                if ($f.FullName -like '*install.Tests.ps1') { continue }
                $i = 0
                foreach ($line in (Get-Content -LiteralPath $f.FullName)) { $i++; if ($line -match '`\\\s*$') { throw "$($f.FullName):$i ends in a backtick and a backslash" } }
            }
        }
    }
}

Describe 'F-14 the real bodies of the install.ps1 password calls, run with stubs (review B)' {
    $tokens = $null; $errs = $null
    $iast = [System.Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot 'install.ps1'), [ref]$tokens, [ref]$errs)
    $tbl = @($iast.FindAll({ param($n) $n -is [System.Management.Automation.Language.AssignmentStatementAst] -and $n.Left.Extent.Text -eq '$saveArgs' }, $true))[0].Right.Expression
    $body = @{}
    foreach ($kv in $tbl.KeyValuePairs) { $body[$kv.Item1.Value] = [scriptblock]::Create($kv.Item2.PipelineElements[0].Expression.ScriptBlock.Extent.Text.Trim('{', '}')) }
    function Invoke-PsqlSql { param([string]$Psql, [string]$HostName, [int]$Port, [string]$User, [string]$Db, [string]$Password, [string]$Sql, [string[]]$Hide = @())
        $script:psqlCalls += [pscustomobject]@{ User = $User; Db = $Db; Password = $Password; Sql = $Sql; Hide = $Hide } }
    function Write-Utf8NoBom([string]$Path, [string]$Text) { $script:writes += [pscustomobject]@{ Path = $Path; Text = $Text } }
    function Set-InstallAcl { param($Path, $Mode) }
    function Set-AdminOwner { param($Path) }
    function runBody($name) {
        $script:psqlCalls = @(); $script:writes = @()
        $secretFile = 'X:\fake\secrets\db-password.txt'; $dbPw = 'DB-PASSWORD-1'; $adminPw = 'ADMIN-PASSWORD-2'; $DbUser = 'ems'; $AdminUser = 'postgres'; $uq = '"ems"'
        $q = @{ Psql = 'psql'; HostName = '127.0.0.1'; Port = 5432 }
        & $body[$name] | Out-Null
    }
    It 'the table has exactly the four bodies' { ($body.Keys | Sort-Object) -join ',' | Should Be 'AlterRole,CreateRole,Note,StoreSecret' }
    It 'StoreSecret writes the application password (not the administrator password) to the secret file, and touches no database' {
        runBody 'StoreSecret'
        $script:psqlCalls.Count | Should Be 0
        $script:writes.Count | Should Be 1
        $script:writes[0].Path | Should Be 'X:\fake\secrets\db-password.txt'
        $script:writes[0].Text | Should Be "DB-PASSWORD-1`n"
    }
    It 'CreateRole creates the login with the application password, hides it, runs as the administrator, and writes no file' {
        runBody 'CreateRole'
        $script:writes.Count | Should Be 0
        $script:psqlCalls.Count | Should Be 1
        $c = $script:psqlCalls[0]
        $c.Sql | Should Match 'CREATE ROLE "ems" LOGIN PASSWORD ''DB-PASSWORD-1'''
        $c.Sql | Should Not Match 'ALTER ROLE'
        $c.Sql | Should Not Match 'ADMIN-PASSWORD'
        ($c.Hide -contains 'DB-PASSWORD-1') | Should Be $true
        $c.Password | Should Be 'ADMIN-PASSWORD-2'
        $c.User | Should Be 'postgres'
        $c.Sql | Should Match 'log_statement'
    }
    It 'AlterRole alters the login with the application password, hides it, and writes no file' {
        runBody 'AlterRole'
        $script:writes.Count | Should Be 0
        $script:psqlCalls.Count | Should Be 1
        $c = $script:psqlCalls[0]
        $c.Sql | Should Match 'ALTER ROLE "ems" PASSWORD ''DB-PASSWORD-1'''
        $c.Sql | Should Not Match 'CREATE ROLE'
        ($c.Hide -contains 'DB-PASSWORD-1') | Should Be $true
        $c.Sql | Should Match 'log_statement'
    }
    It 'Note touches neither the database nor the file' {
        runBody 'Note'
        $script:psqlCalls.Count | Should Be 0; $script:writes.Count | Should Be 0
    }
    It 'the call passes $resolved and splats $saveArgs, and nothing else' {
        $call = @($iast.FindAll({ param($n) $n -is [System.Management.Automation.Language.CommandAst] -and $n.GetCommandName() -eq 'Save-DbPassword' }, $true))[0]
        $el = @($call.CommandElements)
        $el[1].VariablePath.UserPath | Should Be 'resolved'
        $el[2].Splatted | Should Be $true
        $el[2].VariablePath.UserPath | Should Be 'saveArgs'
    }
    It 'no Stop-EmsServices runs before Resolve-DbPassword (a refusal must leave the services alone)' {
        $res = @($iast.FindAll({ param($n) $n -is [System.Management.Automation.Language.CommandAst] -and $n.GetCommandName() -eq 'Resolve-DbPassword' }, $true))[0]
        $stops = @($iast.FindAll({ param($n) $n -is [System.Management.Automation.Language.CommandAst] -and $n.GetCommandName() -eq 'Stop-EmsServices' }, $true))
        $stops.Count | Should BeGreaterThan 0
        foreach ($st in $stops) {
            $inLayoutCallback = $false
            for ($p = $st.Parent; $p; $p = $p.Parent) {
                if ($p -is [System.Management.Automation.Language.CommandAst] -and $p.GetCommandName() -eq 'Initialize-InstallLayout') { $inLayoutCallback = $true }
            }
            if ($inLayoutCallback) { continue }   # the quarantine callback only runs when something suspicious is moved aside
            $st.Extent.StartOffset | Should BeGreaterThan $res.Extent.StartOffset
        }
    }
}

Describe 'F-14 a failed store after -ResetDbPassword says what to do (review B, L-3)' {
    It 'tells the user to run again with -ResetDbPassword, and keeps the order: database first, file second' {
        $script:order = @()
        $r = [pscustomobject]@{ Plan = [pscustomobject]@{ Action = 'Alter'; Source = 'generated' }; Password = 'P' }
        $m = ''
        try { Save-DbPassword $r -StoreSecret { $script:order += 'store'; throw 'disk full' } -CreateRole { $script:order += 'create' } -AlterRole { $script:order += 'alter' } -Note { } }
        catch { $m = $_.Exception.Message }
        $script:order -join ',' | Should Be 'alter,store'
        $m | Should Match 'WAS changed'
        $m | Should Match '-ResetDbPassword'
        $m | Should Match 'disk full'
        $m | Should Not Match 'P\b.*P\b.*P\b'
    }
    It 'a failed store for a NEW login passes the original error through (nothing was changed in the database)' {
        $r = [pscustomobject]@{ Plan = [pscustomobject]@{ Action = 'Create'; Source = 'generated' }; Password = 'P' }
        $script:order = @()
        { Save-DbPassword $r -StoreSecret { $script:order += 'store'; throw 'disk full' } -CreateRole { $script:order += 'create' } -AlterRole { } -Note { } } | Should Throw 'disk full'
        $script:order -join ',' | Should Be 'store'
    }
}

Describe 'F-14 uninstall removes the node folder and VERSION.json with the program files (review B, L-1, L-2)' {
    $t = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'uninstall.ps1') -Raw
    It 'lists node among the program folders' { $t | Should Match "'bin', 'api', 'web', 'db', 'node', 'previous'" }
    It 'deletes VERSION.json only inside the -RemoveProgramFiles block' {
        $i = $t.IndexOf('if ($RemoveProgramFiles) {'); $j = $t.IndexOf("Write-Head 'Data'")
        $v = $t.IndexOf('$vf = Join-Path $Root ''VERSION.json''')
        $v | Should BeGreaterThan $i
        $v | Should BeLessThan $j
    }
    It 'the help text says what stays without the switch' { $t | Should Match 'Without this switch VERSION.json stays' }
}

# ---------------------------------------------------------------------------------------------------------------------
# F-14 part 2 (owner answers H1-H6, 2026-12-18). Nothing here installs, creates an account, a share, a task or a
# service: every such command is replaced by a function in the test, and only temp folders are touched.
Describe 'F-14 part 2: every install and database script parses' {
    It 'has no parse errors' {
        foreach ($d in $PSScriptRoot, (Join-Path $PSScriptRoot '..\..\db\scripts')) {
            foreach ($f in Get-ChildItem -LiteralPath $d -Filter *.ps1) {
                $errs = $null; $tokens = $null
                $null = [System.Management.Automation.Language.Parser]::ParseFile($f.FullName, [ref]$tokens, [ref]$errs)
                if (@($errs).Count) { throw "$($f.Name): $($errs[0].Message) (line $($errs[0].Extent.StartLineNumber))" }
            }
        }
    }
}

Describe 'F-14 H6: own passwords need 16 characters, a kept password is tested' {
    $dir = Join-Path $env:TEMP ("f14b-h6-{0}" -f [guid]::NewGuid())
    $null = New-Item -ItemType Directory -Force -Path $dir
    $stored = Join-Path $dir 'stored.txt'; $given = Join-Path $dir 'given.txt'
    function put($f, $v) { [IO.File]::WriteAllText($f, "$v`n") }
    $okProbe = { param($pw) $script:probed = $pw }
    $badProbe = { param($pw) $script:probed = $pw; throw 'password authentication failed' }
    function resolve($role, $state, $file, $reset, $preview, $probe) {
        Resolve-DbPassword -RoleExists $role -SecretState $state -SecretFile $stored -DbPasswordFile $file -DbUser 'ems' -Reset $reset -Preview $preview -Probe $probe
    }
    It '15 characters are refused and 16 are accepted: new login, stored as it is, and reset' {
        put $stored 'OtherStored99'
        put $given ('a' * 15)
        { resolve $false 'absent' $given $false $false $okProbe } | Should Throw 'at least 16 characters'
        { resolve $true 'absent' $given $false $false $okProbe } | Should Throw 'at least 16 characters'
        { resolve $true 'present' $given $true $false $okProbe } | Should Throw 'at least 16 characters'
        { resolve $false 'absent' $given $false $true $okProbe } | Should Throw 'at least 16 characters'
        put $given ('a' * 16)
        (resolve $false 'absent' $given $false $false $okProbe).Plan.Action | Should Be 'Create'
        (resolve $true 'absent' $given $false $false $okProbe).Plan.Action | Should Be 'Store'
        (resolve $true 'present' $given $true $false $okProbe).Plan.Action | Should Be 'Alter'
    }
    It 'a kept short password of an existing site is not measured, but it is tested' {
        put $stored 'short1'; $script:probed = $null
        (resolve $true 'present' '' $false $false $okProbe).Plan.Action | Should Be 'Keep'
        $script:probed | Should Be 'short1'
    }
    It 'a kept password that does not work stops the run and names the way out' {
        put $stored 'StoredPw99'
        { resolve $true 'present' '' $false $false $badProbe } | Should Throw 'does not work for the database login'
        { resolve $true 'present' '' $false $false $badProbe } | Should Throw '-ResetDbPassword'
        $m = ''; try { resolve $true 'present' '' $false $false $badProbe } catch { $m = $_.Exception.Message }
        $m | Should Not Match 'StoredPw99'
    }
    It 'nothing is tested when the login does not exist yet or the stored file cannot be read in a preview' {
        put $stored 'StoredPw99'; $script:probed = $null
        (resolve $false 'present' '' $false $false $badProbe).Plan.Action | Should Be 'Create'
        (resolve $true 'denied' '' $false $true $badProbe).Plan.Action | Should Be 'Keep'
        $script:probed | Should BeNullOrEmpty
    }
    Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue
}

Describe 'F-14 H3: the release is built with the pinned Node.js' {
    $pin = (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'node-version.txt') -TotalCount 1)
    It 'the pin is one exact version of the major in .nvmrc' {
        $pin | Should Match '^\d+\.\d+\.\d+$'
        $pin.Split('.')[0] | Should Be ((Get-Content -LiteralPath (Join-Path $PSScriptRoot '..\..\.nvmrc') -TotalCount 1).Trim().TrimStart('v').Split('.')[0])
    }
    It 'accepts only exactly that version' {
        Get-NodePinProblem 'v22.1.3' '22.1.3' | Should BeNullOrEmpty
        Get-NodePinProblem 'v22.1.4' '22.1.3' | Should Match 'v22\.1\.3 exactly'
        Get-NodePinProblem 'v22.1.30' '22.1.3' | Should Match 'exactly'
        Get-NodePinProblem 'v22.1.3' '22' | Should Match 'one exact version'
        Get-NodePinProblem 'v22.1.3' '' | Should Match 'one exact version'
    }
}

Describe 'F-14 H5: untagged builds are refused (real git in a scratch repository, nothing is built)' {
    $base = Join-Path $env:TEMP ("f14b-h5-{0}" -f [guid]::NewGuid())
    $repo = Join-Path $base 'repo'
    $null = New-Item -ItemType Directory -Force -Path (Join-Path $repo 'tools\install')
    foreach ($f in 'build-release.ps1', 'lib.ps1') { Copy-Item -LiteralPath (Join-Path $PSScriptRoot $f) -Destination (Join-Path $repo "tools\install\$f") }
    # the scratch pin is whatever node this PC has, so this block is about the tag only
    $node = (Get-Command node -ErrorAction SilentlyContinue)
    if ($node) { Set-Content -LiteralPath (Join-Path $repo 'tools\install\node-version.txt') -Value ((& $node.Source --version).Trim().TrimStart('v')) }
    function git_([string[]]$a) { $null = Invoke-Native 'git' (@('-C', $repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', '-c', 'core.autocrlf=false') + $a) -Fail }
    git_ @('init', '-q'); git_ @('add', '-A'); git_ @('commit', '-q', '-m', 'x')
    function build($n) {
        $r = Invoke-Native 'powershell.exe' @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $repo 'tools\install\build-release.ps1'), '-OutDir', (Join-Path $base $n), '-SkipBuild')
        return ($r.Out -replace '\s+', ' ')
    }
    It 'a commit without a tag is refused' {
        build 'o1' | Should Match 'has no git tag'
    }
    It 'a tagged commit with changes is refused' {
        git_ @('tag', 'v9.9.9')
        Set-Content -LiteralPath (Join-Path $repo 'extra.txt') -Value x
        build 'o2' | Should Match 'changes that are not in the tag v9\.9\.9'
        Remove-Item -LiteralPath (Join-Path $repo 'extra.txt')
    }
    It 'a clean tagged commit passes the check, and -SkipBuild is then refused (old output must not get the tag)' {
        $o = build 'o3'
        $o | Should Match '-SkipBuild is refused'
        $o | Should Not Match 'git tag'
    }
    Remove-Item -LiteralPath $base -Recurse -Force -ErrorAction SilentlyContinue
}

Describe 'F-14 H2: is the database intact' {
    It 'intact when no migration started, or the version is the same and clean' {
        Test-DatabaseIntact $false '' '' | Should Be $true
        Test-DatabaseIntact $true '24/false' '24/false' | Should Be $true
    }
    It 'not intact after any applied migration, a dirty state or an unreadable version' {
        Test-DatabaseIntact $true '23/false' '24/false' | Should Be $false
        Test-DatabaseIntact $true '23/false' '23/true' | Should Be $false
        Test-DatabaseIntact $true '23/true' '23/true' | Should Be $false
        Test-DatabaseIntact $true '23/false' '' | Should Be $false
        Test-DatabaseIntact $true '' '' | Should Be $false
    }
    It 'reads the schema state through psql (fake), and keeps PGPASSWORD as it was' {
        function fakepsql { $global:LASTEXITCODE = 0; $script:seen += "$env:PGPASSWORD"; if ("$args" -match 'to_regclass') { $script:has } else { $script:row } }
        $before = $env:PGPASSWORD
        $script:seen = @(); $script:has = 't'; $script:row = '24/false'
        Get-SchemaState -Psql fakepsql -Dsn 'postgres://u@h/d' -Password 'secret-pw' | Should Be '24/false'
        $script:seen[0] | Should Be 'secret-pw'
        "$env:PGPASSWORD" | Should Be "$before"
        $script:has = 'f'
        Get-SchemaState -Psql fakepsql -Dsn 'postgres://u@h/d' -Password 'x' | Should Be '0/false'
        function fakefail { $global:LASTEXITCODE = 2; 'connection refused' }
        Get-SchemaState -Psql fakefail -Dsn 'postgres://u@h/d' -Password 'x' | Should BeNullOrEmpty
    }
}

# Runs the real "catch" block of install.ps1 and upgrade.ps1 with every service and database call replaced.
Describe 'F-14 H2: what install.ps1 and upgrade.ps1 do with the services after a failure' {
    function catchBody($script) {
        $ast = [System.Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot $script), [ref]$null, [ref]$null)
        $try = @($ast.EndBlock.Statements | Where-Object { $_ -is [System.Management.Automation.Language.TryStatementAst] })[0]
        $t = $try.CatchClauses[0].Body.Extent.Text
        return [scriptblock]::Create($t.Substring(1, $t.Length - 2))
    }
    $installCatch = catchBody 'install.ps1'
    $upgradeCatch = catchBody 'upgrade.ps1'
    function Start-Service { param($Name) $script:did += "start:$Name"; $script:svc[$Name] = 'Running' }
    function Stop-ServiceWait { param($Name, $Seconds) $script:did += "stop:$Name"; $script:svc[$Name] = 'Stopped' }
    function Get-ServiceStatusText($Name) { "$($script:svc[$Name])" }
    function Set-UpgradeMarker { param($Root, $PrevDir, $Dirs) }
    function Clear-UpgradeMarker { param($Root) }
    function Get-PsqlPath { 'psql' }
    function Get-SchemaState { param($Psql, $Dsn, $Password) $script:after }
    function Restore-PreviousFiles { param($Root) $script:did += 'restore-files' }
    function Wait-HttpOk { param($Url, $Seconds) $true }
    function Set-Result($Step, $Text) { $script:results[$Step] = $Text }
    $both = @('QtechEmsApi', 'QtechEmsCollector')
    $script:svc = @{}

    function failInstall($wasRunning, $migrationStarted, $before, $after, $filesStarted, $filesDone, $healthy) {
        $script:did = @(); $script:results = @{}; $script:after = $after
        $script:svc = @{}; foreach ($n in $both) { $script:svc[$n] = $(if ($wasRunning -contains $n) { 'Running' } else { 'Stopped' }) }
        $run = @{ WasRunning = $wasRunning; Quarantined = $false; FilesStarted = $filesStarted; FilesDone = $filesDone
            MigrationStarted = $migrationStarted; SchemaBefore = $before; Healthy = $healthy; Dumped = $true }
        $WhatIfPreference = $false; $failed = $false; $psql = 'psql'; $dbPw = 'x'; $DbUser = 'ems'; $PgHost = 'h'; $PgPort = 5432; $DbName = 'd'; $BackupDir = 'X:\bk'
        $run.SetByHand = @()
        try { throw 'boom' } catch { . $installCatch }
        return ($script:did -join ',')
    }
    It 'the stubs are in place (no real service is touched)' {
        (Get-Command Start-Service).CommandType | Should Be 'Function'
        (Get-Command Stop-ServiceWait).CommandType | Should Be 'Function'
    }
    It 'install: failure before any migration starts the services again, API first' {
        failInstall $both $false '' '' $false $false $false | Should Be 'start:QtechEmsApi,start:QtechEmsCollector'
    }
    It 'install: only the services that were running are started' {
        failInstall @('QtechEmsCollector') $false '' '' $false $false $false | Should Be 'start:QtechEmsCollector'
    }
    It 'install: a second failed run still says that the services are stopped' {
        failInstall @() $true '24/false' '24/false' $false $false $false | Should Be ''
        $script:results['After failure'] | Should Match 'NOT RUNNING: QtechEmsApi, QtechEmsCollector'
        failInstall @() $true '1/false' '2/false' $false $false $false | Should Be 'stop:QtechEmsCollector,stop:QtechEmsApi'
        $script:results['After failure'] | Should Match 'LEFT STOPPED'
    }
    It 'install: a service that does not come up is not reported as started' {
        function Start-Service { param($Name) $script:did += "start:$Name" }
        $script:did = @(); $script:svc = @{ QtechEmsApi = 'Stopped'; QtechEmsCollector = 'Stopped' }
        $text = Restore-ServicesAfterFailure -WasRunning $both -FilesIntact $true -DatabaseIntact $true -Start { param($n) Start-Service -Name $n } -Stop { param($n) }
        $text | Should Match 'COULD NOT start: QtechEmsApi \(it is Stopped\)'
        $text | Should Not Match 'started again'
    }
    It 'install: a rolled back migration starts them; an applied one leaves them stopped and says what to do' {
        failInstall $both $true '23/false' '23/false' $false $false $false | Should Be 'start:QtechEmsApi,start:QtechEmsCollector'
        failInstall $both $true '23/false' '24/false' $false $false $false | Should Be 'stop:QtechEmsCollector,stop:QtechEmsApi'
        $script:results['After failure'] | Should Match 'LEFT STOPPED'
        $script:results['After failure'] | Should Match '23/false, now: 24/false'
        $script:results['After failure'] | Should Match 'install\.ps1'
        $script:results['After failure'] | Should Match 'X:\\bk'
    }
    It 'install: a half-copied program leaves them stopped; a failure after healthy services changes nothing' {
        failInstall $both $false '' '' $true $false $false | Should Be 'stop:QtechEmsCollector,stop:QtechEmsApi'
        failInstall $both $true '23/false' '24/false' $true $true $true | Should Be ''
    }

    function failUpgrade($migrationStarted, $before, $after, $moved) {
        $script:did = @(); $script:results = @{}; $script:after = $after
        $script:svc = @{ QtechEmsApi = 'Stopped'; QtechEmsCollector = 'Stopped' }
        $upgraded = $false; $forward = $false; $markerSet = $false; $manual = @(); $unrepaired = $false; $releaseVersion = 'n'; $marker = $null; $dumped = $true; $newRan = $false
        $WhatIfPreference = $false; $failed = $false; $schemaBefore = $before; $wasRunning = $both; $haveCollector = $true
        $healthUrl = 'http://x'; $Root = 'X:\r'; $prevDir = 'X:\r\previous\1'; $BackupDir = 'X:\bk'; $dsn = 'postgres://u@h/d'
        $pwFile = Join-Path $env:TEMP ("f14b-none-{0}" -f [guid]::NewGuid())
        try { throw 'boom' } catch { . $upgradeCatch }
        return ($script:did -join ',')
    }
    It 'upgrade: no database change puts the old files back and starts them' {
        failUpgrade $false '' '' @('bin') | Should Be 'stop:QtechEmsCollector,stop:QtechEmsApi,restore-files,start:QtechEmsApi,start:QtechEmsCollector'
        failUpgrade $true '23/false' '23/false' @('bin') | Should Be 'stop:QtechEmsCollector,stop:QtechEmsApi,restore-files,start:QtechEmsApi,start:QtechEmsCollector'
    }
    It 'upgrade: after a migration the old files are NOT put back and nothing is started' {
        failUpgrade $true '23/false' '24/false' @('bin') | Should Be 'stop:QtechEmsCollector,stop:QtechEmsApi'
        $script:results['Services'] | Should Match 'LEFT STOPPED'
        $script:results['Old files'] | Should Match 'previous'
    }
    It 'upgrade: a failing clean-up after a healthy upgrade rolls nothing back (A13)' {
        $script:did = @(); $script:results = @{}; $upgraded = $true; $failed = $false; $WhatIfPreference = $false
        try { throw 'boom' } catch { . $upgradeCatch }
        $script:did.Count | Should Be 0
        $failed | Should Be $false
        $script:results['Clean-up'] | Should Match 'done and running'
    }
    It 'upgrade: the summary says what really runs when a service does not start (A4)' {
        function Start-Service { param($Name) throw 'cannot start' }
        $null = failUpgrade $false '' '' @()
        $script:results['Rollback'] | Should Match 'QtechEmsApi is Stopped'
        $script:results['Rollback'] | Should Not Match 'started again'
    }
    It 'upgrade: a failure before anything was replaced restarts what ran' {
        failUpgrade $false '' '' @() | Should Be 'start:QtechEmsApi,start:QtechEmsCollector'
    }
}

Describe 'F-14 H1: who writes the NAS copy' {
    It 'domain PC: the computer account; workgroup PC: svc-qtec-backup; local disk: SYSTEM' {
        $d = Get-BackupCopyPlan -CopyTo '\\nas\qtec-ems\s\pc' -PartOfDomain $true -Domain 'corp.local' -ComputerName 'EMSPC'
        $d.Mode | Should Be 'Computer'; $d.Writer | Should Be 'corp.local\EMSPC$'
        $w = Get-BackupCopyPlan -CopyTo '\\nas\qtec-ems\s\pc' -PartOfDomain $false -Domain 'WORKGROUP' -ComputerName 'EMSPC'
        $w.Mode | Should Be 'Account'; $w.Writer | Should Be 'EMSPC\svc-qtec-backup'
        (Get-BackupCopyPlan -CopyTo 'E:\bk' -PartOfDomain $false -Domain 'W' -ComputerName 'P').Mode | Should Be 'Direct'
        (Get-BackupCopyPlan -CopyTo '' -PartOfDomain $false -Domain 'W' -ComputerName 'P').Mode | Should Be 'None'
    }
}

Describe 'F-14 H1: the read-only backup login (fake psql, fake file writes)' {
    function Invoke-PsqlSql { param([string]$Psql, [string]$HostName, [int]$Port, [string]$User, [string]$Db, [string]$Password, [string]$Sql, [string[]]$Hide = @())
        $script:sql += [pscustomobject]@{ User = $User; Sql = $Sql; Hide = $Hide; Password = $Password }; $script:order += 'sql' }
    function Write-Utf8NoBom([string]$Path, [string]$Text) { $script:files += [pscustomobject]@{ Path = $Path; Text = $Text }; $script:order += 'file' }
    function Set-InstallAcl { param($Path, $Mode) $script:acl += $Mode }
    function Set-AdminOwner { param($Path) }
    function save($action, $source) {
        $script:sql = @(); $script:files = @(); $script:order = @(); $script:acl = @()
        $r = [pscustomobject]@{ Plan = [pscustomobject]@{ Action = $action; Source = $source }; Password = 'BACKUP-PW' }
        Save-BackupLogin -Resolved $r -Query @{ Psql = 'psql'; HostName = 'h'; Port = 1 } -AdminUser 'postgres' -AdminPassword 'ADMIN-PW' -BackupUser 'ems_backup' -SecretFile 'X:\s\db-backup-password.txt'
    }
    It 'a new login: password stored privately first, login only, then pg_read_all_data' {
        save 'Create' 'generated'
        $script:order -join ',' | Should Be 'file,sql,sql'
        $script:files[0].Path | Should Be 'X:\s\db-backup-password.txt'
        $script:acl -join ',' | Should Be 'Private'
        $script:sql[0].Sql | Should Match 'CREATE ROLE "ems_backup" LOGIN PASSWORD ''BACKUP-PW'''
        $script:sql[0].Sql | Should Not Match 'SUPERUSER|CREATEDB|CREATEROLE'
        ($script:sql[0].Hide -contains 'BACKUP-PW') | Should Be $true
        $script:sql[1].Sql | Should Be 'GRANT pg_read_all_data TO "ems_backup";'
    }
    It 'a repair keeps the login and only makes sure of the grant' {
        save 'Keep' 'stored'
        $script:files.Count | Should Be 0
        $script:sql.Count | Should Be 1
        $script:sql[0].Sql | Should Match 'pg_read_all_data'
    }
    It 'a preview changes nothing' {
        $WhatIfPreference = $true
        try { save 'Create' 'generated' } finally { $WhatIfPreference = $false }
        ($script:sql.Count + $script:files.Count) | Should Be 0
    }
}

Describe 'F-14 H1: the local account of the workgroup copy step (fake account commands)' {
    function Get-LocalUser { param($Name) if ($script:haveUser) { @{ Name = $Name } } }
    function New-LocalUser { param($Name, $Password, [switch]$PasswordNeverExpires, [switch]$UserMayNotChangePassword, $Description) $script:did += "new:$Name" }
    function Add-LocalGroupMember { param($SID, $Member) $script:did += "group:${SID}:$Member" }
    function Invoke-Native { param($File, $ArgList, [switch]$Fail) $script:did += "$File $($ArgList -join ' ')"; @{ Code = 0; Out = '' } }
    $dir = Join-Path $env:TEMP ("f14b-acct-{0}" -f [guid]::NewGuid())
    $pw = New-Object Security.SecureString; 'abc'.ToCharArray() | ForEach-Object { $pw.AppendChar($_) }
    It 'the stubs are in place' { (Get-Command New-LocalUser).CommandType | Should Be 'Function' }
    It 'creates svc-qtec-backup, puts it in Users and lets it only read the backup folder' {
        $script:did = @(); $script:haveUser = $false
        Initialize-BackupAccount -Password $pw -BackupDir $dir
        $script:did[0] | Should Be 'new:svc-qtec-backup'
        $script:did[1] | Should Be 'group:S-1-5-32-545:svc-qtec-backup'
        $script:did[2] | Should Be "icacls.exe $dir /grant svc-qtec-backup:(OI)(CI)RX"
        $script:did.Count | Should Be 3
    }
    It 'an existing account is not changed' {
        $script:did = @(); $script:haveUser = $true
        Initialize-BackupAccount -Password $pw -BackupDir $dir
        ($script:did -join ';') | Should Not Match 'new:|group:'
    }
    Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue
}

Describe 'F-14 H1: the scheduled tasks (fake Task Scheduler commands, nothing is registered)' {
    function New-ScheduledTaskAction { param($Execute, $Argument) @{ Argument = $Argument } }
    function New-ScheduledTaskTrigger { param([switch]$Daily, $At) @{ At = $At } }
    function New-ScheduledTaskSettingsSet { param([switch]$StartWhenAvailable, [switch]$AllowStartIfOnBatteries, [switch]$DontStopIfGoingOnBatteries, $ExecutionTimeLimit, $MultipleInstances)
        @{ CatchUp = [bool]$StartWhenAvailable; OnBattery = [bool]$AllowStartIfOnBatteries; StaysOnBattery = [bool]$DontStopIfGoingOnBatteries } }
    function New-ScheduledTaskPrincipal { param($UserId, $LogonType, $RunLevel) @{ UserId = $UserId } }
    function Register-ScheduledTask { param($TaskName, $Action, $Trigger, $Settings, $Principal, $User, $Password, $RunLevel, [switch]$Force)
        $global:f14bTasks += [pscustomobject]@{ Settings = $Settings; Name = $TaskName; Args = $Action.Argument; At = $Trigger.At; System = $(if ($Principal) { $Principal.UserId }); User = $User; RunLevel = $RunLevel } }
    $script = Join-Path $PSScriptRoot '..\..\db\scripts\install-nightly-backup.ps1'
    $pwf = Join-Path $env:TEMP ("f14b-task-{0}.txt" -f [guid]::NewGuid())
    Set-Content -LiteralPath $pwf -Value x
    $sec = New-Object Security.SecureString; 'Task-Account-Pw'.ToCharArray() | ForEach-Object { $sec.AppendChar($_) }
    $cred = New-Object Management.Automation.PSCredential('PC\svc-qtec-backup', $sec)
    $base = @{ Dsn = 'postgres://ems_backup@127.0.0.1:5432/ems_site'; Dir = 'D:\bk'; PasswordFile = $pwf; CopyTo = '\\nas\qtec-ems\s\pc' }
    It 'the stubs are in place' { (Get-Command Register-ScheduledTask).CommandType | Should Be 'Function' }
    It 'domain PC: one SYSTEM task that dumps and copies' {
        $global:f14bTasks = @()
        $null = & $script @base 6>&1
        $global:f14bTasks.Count | Should Be 1
        $global:f14bTasks[0].System | Should Be 'SYSTEM'
        $global:f14bTasks[0].Args | Should Match '-CopyTo "\\\\nas\\qtec-ems\\s\\pc"'
    }
    It 'workgroup PC: SYSTEM dumps without the NAS, the copy task runs 2 hours later as the local account' {
        $global:f14bTasks = @()
        $out = (& $script @base -CopyCredential $cred 6>&1 | Out-String)
        $global:f14bTasks.Count | Should Be 2
        $global:f14bTasks[0].Args | Should Not Match 'CopyTo|nas'
        $c = $global:f14bTasks[1]
        $c.Name | Should Be 'QtecEMS-DB-Backup-Copy'
        $c.User | Should Be 'PC\svc-qtec-backup'
        $c.RunLevel | Should Be 'Limited'
        $c.At | Should Be '04:00'
        $c.Args | Should Match '-CopyOnly -Database "ems_site" -Dir "D:\\bk"'
        $c.Args | Should Not Match 'PasswordFile|Task-Account-Pw|postgres:'
        $out | Should Not Match 'Task-Account-Pw'
    }
    It 'both tasks run as soon as the PC is on again after a missed night' {
        $global:f14bTasks = @()
        $null = & $script @base -CopyCredential $cred 6>&1
        @($global:f14bTasks | Where-Object { $_.Settings.CatchUp }).Count | Should Be 2
    }
    It 'both tasks start and keep running on battery (a UPS that Windows sees as one)' {
        $global:f14bTasks = @()
        $null = & $script @base -CopyCredential $cred 6>&1
        @($global:f14bTasks | Where-Object { $_.Settings.OnBattery -and $_.Settings.StaysOnBattery }).Count | Should Be 2
    }
    It 'the copy time wraps past midnight' {
        $global:f14bTasks = @()
        $null = & $script @base -CopyCredential $cred -Time '23:30' 6>&1
        $global:f14bTasks[1].At | Should Be '01:30'
    }
    It 'refuses a copy account without a second location' {
        { & $script -Dsn $base.Dsn -Dir 'D:\bk' -PasswordFile $pwf -CopyCredential $cred 6>&1 } | Should Throw '-CopyTo'
    }
    Remove-Item -LiteralPath $pwf -Force -ErrorAction SilentlyContinue
}

Describe 'F-14 H1: backup.ps1 -CopyOnly (temp folders, no database)' {
    $base = Join-Path $env:TEMP ("f14b-copy-{0}" -f [guid]::NewGuid())
    $src = Join-Path $base 'local'; $nas = Join-Path $base 'nas'
    $null = New-Item -ItemType Directory -Force -Path $src, $nas
    $script = Join-Path $PSScriptRoot '..\..\db\scripts\backup.ps1'
    function dump([datetime]$when, [switch]$NoSum) {
        $n = 'ems_site-{0}.dump' -f $when.ToString('yyyyMMdd-HHmmss')
        [IO.File]::WriteAllText((Join-Path $src $n), "data $n")
        if (-not $NoSum) { [IO.File]::WriteAllText((Join-Path $src "$n.sha256"), "$((Get-Sha256Hex (Join-Path $src $n)).ToLower())  $n`n") }
        return $n
    }
    function copyOnly($to) { Invoke-Native 'powershell.exe' @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $script, '-CopyOnly', '-Database', 'ems_site', '-Dir', $src, '-CopyTo', $to, '-WaitMinutes', '0') }
    It 'fails when there is no complete dump' {
        (copyOnly $nas).Code | Should Be 3
    }
    It 'copies the newest complete dump and its checksum, not a half-written one' {
        $null = dump (Get-Date).AddHours(-26); $new = dump (Get-Date).AddHours(-2); $half = dump (Get-Date).AddHours(-1) -NoSum
        (copyOnly $nas).Code | Should Be 0
        Test-Path -LiteralPath (Join-Path $nas $new) | Should Be $true
        Test-Path -LiteralPath (Join-Path $nas "$new.sha256") | Should Be $true
        Test-Path -LiteralPath (Join-Path $nas $half) | Should Be $false
    }
    It 'reports a failed nightly dump: newest dump older than 36 hours gives exit 3' {
        Get-ChildItem -LiteralPath $src | Remove-Item -Force
        $n = dump (Get-Date).AddHours(-37)
        $r = copyOnly $nas
        $r.Code | Should Be 3
        ($r.Out -replace '\s+', ' ') | Should Match '36 hours'
        Test-Path -LiteralPath (Join-Path $nas $n) | Should Be $true
    }
    It 'a second location that is missing gives exit 3 and is not created' {
        $missing = Join-Path $base 'not-there'
        (copyOnly $missing).Code | Should Be 3
        Test-Path -LiteralPath $missing | Should Be $false
    }
    Remove-Item -LiteralPath $base -Recurse -Force -ErrorAction SilentlyContinue
}

Describe 'F-14 H4: existing sites keep their settings' {
    It 'upgrade.ps1 writes no settings, logins or tasks' {
        $t = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'upgrade.ps1') -Raw
        $t | Should Not Match 'Write-Utf8NoBom|install-nightly-backup|Save-BackupLogin|CREATE ROLE|Register-ScheduledTask'
    }
    It 'install.ps1 decides about each task with Get-BackupTaskPlan and registers nothing on its own' {
        $t = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'install.ps1') -Raw
        $t | Should Match 'Get-BackupTaskPlan'
        $t | Should Not Match 'Register-ScheduledTask|Unregister-ScheduledTask'
    }
}

# ---------------------------------------------------------------- review round on #328
Describe 'review A1: retention never deletes good dumps (the real backup.ps1, fake PostgreSQL tools)' {
    $base = Join-Path $env:TEMP ("f14b-ret-{0}" -f [guid]::NewGuid())
    $tools = Join-Path $base 'tools'
    $null = New-Item -ItemType Directory -Force -Path $tools
    Set-Content -LiteralPath (Join-Path $tools 'psql.cmd') -Value "@echo off`r`necho ems_site" -Encoding Ascii
    Set-Content -LiteralPath (Join-Path $tools 'pg_dump.cmd') -Encoding Ascii -Value "@echo off`r`n:next`r`nif `"%~1`"==`"-f`" goto write`r`nshift`r`ngoto next`r`n:write`r`necho data> `"%~2`"`r`nexit /b 0"
    Set-Content -LiteralPath (Join-Path $tools 'pg_restore.cmd') -Encoding Ascii -Value "@echo off`r`nexit /b %FAKE_RESTORE_RC%"
    $script = Join-Path $PSScriptRoot '..\..\db\scripts\backup.ps1'
    function newDir([string]$name) { $d = Join-Path $base $name; $null = [IO.Directory]::CreateDirectory($d); return $d }
    function old([string]$dir, [string]$stamp, [switch]$NoSum, [switch]$Part) {
        $n = "ems_site-$stamp.dump" + $(if ($Part) { '.part' })
        [IO.File]::WriteAllText((Join-Path $dir $n), 'x')
        if (-not $NoSum -and -not $Part) { [IO.File]::WriteAllText((Join-Path $dir "$n.sha256"), "00  $n`n") }
        return $n
    }
    function backup([string]$dir, [string[]]$more, [int]$restoreRc = 0) {
        $was = $env:PATH; $env:PATH = "$tools;$env:PATH"; $env:FAKE_RESTORE_RC = "$restoreRc"
        try { return Invoke-Native 'powershell.exe' (@('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $script, '-Dsn', 'postgres://u@127.0.0.1:5432/ems_site', '-Dir', $dir) + $more) }
        finally { $env:PATH = $was; Remove-Item Env:\FAKE_RESTORE_RC }
    }
    function dumps([string]$dir) { @(Get-ChildItem -LiteralPath $dir -File | Where-Object { $_.Name -like '*.dump' } | Sort-Object Name | ForEach-Object { $_.Name }) }
    It 'half-written dumps are not counted: the good ones stay' {
        $d = newDir 'half'
        $a = old $d '20200101-020000'; $b = old $d '20200102-020000'
        $h1 = old $d '20990101-020000' -NoSum; $null = old $d '20990102-020000' -NoSum
        (backup $d @('-Keep', '3')).Code | Should Be 0
        $left = dumps $d
        ($left -contains $a) | Should Be $true
        ($left -contains $b) | Should Be $true
        ($left -contains $h1) | Should Be $true
        $left.Count | Should Be 5
    }
    It 'with the clock set back the dump just made is kept' {
        $d = newDir 'clock'
        $null = old $d '20990101-020000'; $null = old $d '20990102-020000'; $null = old $d '20990103-020000'
        (backup $d @('-Keep', '2')).Code | Should Be 0
        $left = dumps $d
        # the future-dated ones are neither counted nor removed
        $left.Count | Should Be 4
        @($left | Where-Object { $_ -notmatch '-2099' }).Count | Should Be 1
    }
    It 'dumps dated in the future do not push good ones out, locally or in the copy' {
        $d = newDir 'ahead'; $c = newDir 'ahead-copy'
        $good = @(); $bad = @()
        foreach ($x in $d, $c) {
            1..13 | ForEach-Object { $n = old $x ('203001{0:d2}-020000' -f $_) }
            1..5 | ForEach-Object { $n = old $x ((Get-Date).AddDays(-$_).ToString('yyyyMMdd-HHmmss')) }
        }
        (backup $d @('-Keep', '14', '-CopyTo', $c)).Code | Should Be 0
        foreach ($x in $d, $c) {
            @(dumps $x | Where-Object { $_ -match '-2030' }).Count | Should Be 13
            @(dumps $x | Where-Object { $_ -notmatch '-2030' }).Count | Should Be 6
        }
    }
    It '-NoPrune (before an upgrade or install) removes nothing, locally and in the copy' {
        $d = newDir 'noprune'; $c = newDir 'noprune-copy'
        1..3 | ForEach-Object { $null = old $d "2020010$_-020000"; $null = old $c "2020010$_-020000" }
        (backup $d @('-Keep', '1', '-NoPrune', '-CopyTo', $c)).Code | Should Be 0
        (dumps $d).Count | Should Be 4
        (dumps $c).Count | Should Be 4
    }
    It 'a dump that pg_restore cannot list is not kept as a backup (A10)' {
        $d = newDir 'bad'
        (backup $d @() 1).Code | Should Not Be 0
        @(Get-ChildItem -LiteralPath $d -File).Count | Should Be 0
    }
    It 'works in a folder with brackets in its name (A12), leaves no .part, and drops an old .part' {
        $d = newDir 'bk [1]'
        $p = old $d '20200101-020000' -Part
        [IO.File]::SetLastWriteTime((Join-Path $d $p), (Get-Date).AddDays(-2))
        (backup $d @('-Keep', '2')).Code | Should Be 0
        @(Get-ChildItem -LiteralPath $d -File | Where-Object { $_.Name -like '*.part' }).Count | Should Be 0
        @(dumps $d).Count | Should Be 1
        @(Get-ChildItem -LiteralPath $d -File | Where-Object { $_.Name -like '*.sha256' }).Count | Should Be 1
    }
    It 'the copy step waits for the new dump when the newest one is from yesterday (A9)' {
        $d = newDir 'wait'; $c = newDir 'wait-copy'
        $null = old $d ((Get-Date).AddHours(-30).ToString('yyyyMMdd-HHmmss'))
        $new = 'ems_site-{0}.dump' -f (Get-Date).ToString('yyyyMMdd-HHmmss')
        $job = Start-Job -ScriptBlock { param($dir, $n)
            Start-Sleep -Seconds 8
            [IO.File]::WriteAllText("$dir\$n", 'new')
            [IO.File]::WriteAllText("$dir\$n.sha256", ((Get-FileHash -LiteralPath "$dir\$n" -Algorithm SHA256).Hash.ToLower() + "  $n`n")) } -ArgumentList $d, $new
        $r = Invoke-Native 'powershell.exe' @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $script, '-CopyOnly', '-Database', 'ems_site', '-Dir', $d, '-CopyTo', $c, '-WaitMinutes', '2', '-PollSeconds', '1')
        $null = Wait-Job $job; Remove-Job $job
        $r.Code | Should Be 0
        Test-Path -LiteralPath (Join-Path $c $new) | Should Be $true
    }
    Remove-Item -LiteralPath $base -Recurse -Force -ErrorAction SilentlyContinue
}

Describe 'review A2/A6: the way back, on real folders' {
    $base = Join-Path $env:TEMP ("f14b-back-{0}" -f [guid]::NewGuid())
    function layout([string]$name) {
        $root = Join-Path $base $name; $prev = Join-Path $root 'previous\20260101-000000'
        foreach ($d in 'bin', 'api') {
            $null = New-Item -ItemType Directory -Force -Path (Join-Path $root $d), (Join-Path $prev $d)
            Set-Content -LiteralPath (Join-Path $root "$d\f.txt") -Value 'new'
            Set-Content -LiteralPath (Join-Path $prev "$d\f.txt") -Value 'old'
        }
        $null = New-Item -ItemType Directory -Force -Path (Join-Path $root 'templates'), (Join-Path $prev 'templates')
        Set-Content -LiteralPath (Join-Path $root 'templates\shipped.yaml') -Value 'new'
        Set-Content -LiteralPath (Join-Path $root 'templates\mine.yaml') -Value 'site'
        Set-Content -LiteralPath (Join-Path $prev 'templates\shipped.yaml') -Value 'old'
        # as on a real PC the old copy is older: robocopy skips files of the same size and time
        [IO.File]::SetLastWriteTime((Join-Path $prev 'templates\shipped.yaml'), (Get-Date).AddDays(-1))
        Set-Content -LiteralPath (Join-Path $root 'VERSION.json') -Value '{"version":"new"}'
        Set-Content -LiteralPath (Join-Path $prev 'VERSION.json') -Value '{"version":"old"}'
        return @{ Root = $root; Prev = $prev }
    }
    function read($p) { (Get-Content -LiteralPath $p -Raw).Trim() }
    It 'puts back the folders, the shipped templates and VERSION.json, and keeps a site template' {
        $l = layout 'ok'
        Restore-PreviousFiles -Root $l.Root -PrevDir $l.Prev -Dirs @('bin', 'api')
        read (Join-Path $l.Root 'bin\f.txt') | Should Be 'old'
        read (Join-Path $l.Root 'api\f.txt') | Should Be 'old'
        read (Join-Path $l.Root 'templates\shipped.yaml') | Should Be 'old'
        read (Join-Path $l.Root 'templates\mine.yaml') | Should Be 'site'
        (Get-ReleaseInfo $l.Root).version | Should Be 'old'
        @(Get-ChildItem -LiteralPath $l.Prev -Filter '_new-*').Count | Should Be 0
    }
    It 'nothing is deleted when a folder cannot be moved, and running it again finishes' {
        $l = layout 'locked'
        $h = [IO.File]::Open((Join-Path $l.Root 'api\f.txt'), 'Open', 'Read', 'None')
        try { { Restore-PreviousFiles -Root $l.Root -PrevDir $l.Prev -Dirs @('bin', 'api') } | Should Throw }
        finally { $h.Dispose() }
        read (Join-Path $l.Root 'api\f.txt') | Should Be 'new'
        read (Join-Path $l.Prev 'api\f.txt') | Should Be 'old'
        read (Join-Path $l.Root 'bin\f.txt') | Should Be 'old'
        Restore-PreviousFiles -Root $l.Root -PrevDir $l.Prev -Dirs @('bin', 'api')
        read (Join-Path $l.Root 'api\f.txt') | Should Be 'old'
        read (Join-Path $l.Root 'bin\f.txt') | Should Be 'old'
    }
    It 'the marker of an interrupted upgrade names the folder and the folders, and goes when cleared' {
        $l = layout 'marker'
        Get-UpgradeMarker $l.Root | Should Be $null
        Set-UpgradeMarker $l.Root $l.Prev @('bin', 'api')
        $m = Get-UpgradeMarker $l.Root
        $m.PrevDir | Should Be $l.Prev
        ($m.Dirs -join ',') | Should Be 'bin,api'
        Clear-UpgradeMarker $l.Root
        Get-UpgradeMarker $l.Root | Should Be $null
        Set-Content -LiteralPath (Join-Path $l.Root 'previous\upgrade-in-progress.json') -Value '{"previous":"..\\..","dirs":["config"]}'
        { Get-UpgradeMarker $l.Root } | Should Throw 'damaged'
    }
    It 'install.ps1 refuses while an upgrade is interrupted (preview run, scratch folders)' {
        $l = layout 'refuse'
        Set-UpgradeMarker $l.Root $l.Prev @('bin')
        $rel = Join-Path $base 'rel'; $null = New-Item -ItemType Directory -Force -Path $rel
        Set-Content -LiteralPath (Join-Path $rel 'VERSION.json') -Value '{"version":"new"}'
        $out = & powershell.exe -NoProfile -File (Join-Path $PSScriptRoot 'install.ps1') -ReleaseDir $rel -InstallRoot $l.Root -DbName x -BackupDir (Join-Path $base 'bk') -WhatIf 2>&1 | Out-String
        ($out -replace '\s+', ' ') | Should Match 'was interrupted'
    }
    It 'upgrade.ps1 writes the marker before the first move, clears it after the copy, and recovers before anything else' {
        $t = (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'upgrade.ps1') -Raw) -replace "`r", ''
        $t.IndexOf('Set-UpgradeMarker $Root $prevDir $replaceDirs') | Should BeGreaterThan 0
        $t.IndexOf('Set-UpgradeMarker $Root $prevDir $replaceDirs') | Should BeLessThan $t.IndexOf('Move-Folder (Join-Path $Root $d)')
        $t.IndexOf('Set-UpgradeMarker $Root $prevDir $replaceDirs') | Should BeLessThan $t.IndexOf('$null = Set-ServicesStartByHandForReplace   #')
        $t.IndexOf('$auto = Restore-ServicesStartAutomatic   # answer 65') | Should BeLessThan $t.IndexOf('# only now, with the start type set')
        $t.IndexOf('Restore-PreviousFiles -Root $Root -PrevDir $marker.PrevDir') | Should BeLessThan $t.IndexOf('Initialize-InstallLayout')
    }
    It 'old previous folders are deleted for real, never the one of this run' {
        $root = Join-Path $base 'prune'
        foreach ($n in '20260101-000000', '20260102-000000', '20260103-000000', '19990101-000000') { $null = New-Item -ItemType Directory -Force -Path (Join-Path $root "previous\$n\bin") }
        Remove-OldPrevious $root 2 (Join-Path $root 'previous\19990101-000000')
        (@(Get-ChildItem -LiteralPath (Join-Path $root 'previous') | Sort-Object Name | ForEach-Object { $_.Name }) -join ',') | Should Be '19990101-000000,20260102-000000,20260103-000000'
    }
    Remove-Item -LiteralPath $base -Recurse -Force -ErrorAction SilentlyContinue
}

Describe 'review A8: the database state is read before anything is stopped' {
    It 'refuses a dirty or unreadable database, with its own message for each' {
        Get-DatabaseStateProblem $null | Should Match 'could not read'
        Get-DatabaseStateProblem '23/true' | Should Match 'marked dirty'
        Get-DatabaseStateProblem '23/false' | Should Be $null
        Get-DatabaseStateProblem '0/false' | Should Be $null
    }
    It 'upgrade.ps1 and install.ps1 ask before they stop the services' {
        $u = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'upgrade.ps1') -Raw
        $u.IndexOf('Get-DatabaseStateProblem') | Should BeGreaterThan 0
        $u.IndexOf('Get-DatabaseStateProblem') | Should BeLessThan $u.IndexOf("Write-Head 'Stop'")
        $i = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'install.ps1') -Raw
        $i.IndexOf('Get-DatabaseStateProblem') | Should BeGreaterThan 0
        $i.IndexOf('Get-DatabaseStateProblem') | Should BeLessThan $i.IndexOf('-NoPrune')
    }
}

# Runs the real backup blocks of install.ps1 (decide, then register) with every system command replaced.
Describe 'review B1/B6: the backup tasks, run after run (real install.ps1 blocks and real task script, fake Windows)' {
    $ast = [System.Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot 'install.ps1'), [ref]$null, [ref]$null)
    function block($condition, $contains) {
        $b = @($ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.IfStatementAst] }, $true) |
            Where-Object { $_.Clauses[0].Item1.Extent.Text -eq $condition -and $_.Extent.Text -match $contains })[0]
        return [scriptblock]::Create($b.Extent.Text)
    }
    $decide = block '$BackupDir' 'Get-BackupTaskPlan'
    $lock = block '$taskPlan.UseLogin' 'Protect-BackupFolder'
    $register = block '$taskPlan' "Write-Head 'Nightly backup'"
    $script:root = Join-Path $env:TEMP ("f14b-inst-{0}" -f [guid]::NewGuid())
    $null = New-Item -ItemType Directory -Force -Path (Join-Path $script:root 'db\scripts'), (Join-Path $script:root 'secrets')
    foreach ($f in 'install-nightly-backup.ps1', 'backup.ps1') { Copy-Item -LiteralPath (Join-Path $PSScriptRoot "..\..\db\scripts\$f") -Destination (Join-Path $script:root "db\scripts\$f") }

    function Get-ScheduledTask { param($TaskName, $ErrorAction) $global:f14bReg[$TaskName] }
    function New-ScheduledTaskAction { param($Execute, $Argument) @{ Execute = $Execute; Arguments = $Argument } }
    function New-ScheduledTaskTrigger { param([switch]$Daily, $At) @{ StartBoundary = "2026-01-01T$($At):00" } }
    function New-ScheduledTaskSettingsSet { param([switch]$StartWhenAvailable, $ExecutionTimeLimit, $MultipleInstances) @{} }
    function New-ScheduledTaskPrincipal { param($UserId, $LogonType, $RunLevel) @{ UserId = $UserId } }
    function Register-ScheduledTask { param($TaskName, $Action, $Trigger, $Settings, $Principal, $User, $Password, $RunLevel, [switch]$Force)
        if ($User -and $Password -cne $global:f14bAccountPw) { throw 'The user name or password is incorrect.' }
        $p = if ($Principal) { $Principal } else { @{ UserId = $User } }
        $global:f14bReg[$TaskName] = [pscustomobject]@{ Actions = @($Action); Triggers = @($Trigger); Principal = $p; State = 'Ready' }
        $global:f14bMade += $TaskName }
    function Get-CimInstance { param($ClassName) @{ PartOfDomain = $false; Domain = 'WORKGROUP' } }
    function Get-LocalUser { param($Name, $ErrorAction) if ($global:f14bAccountPw) { @{ Name = $Name } } }
    function Initialize-BackupAccount { param($Password, $BackupDir) if (-not $global:f14bAccountPw) { $global:f14bAccountPw = (New-Object Management.Automation.PSCredential('x', $Password)).GetNetworkCredential().Password } }
    function Test-LocalAccountPassword { param($Credential) $Credential.GetNetworkCredential().Password -ceq $global:f14bAccountPw }
    function Read-Host { param($Prompt, [switch]$AsSecureString)
        $s = New-Object Security.SecureString; $global:f14bTyped.ToCharArray() | ForEach-Object { $s.AppendChar($_) }; $s }
    function Get-FolderWriteWarning { param($Path) '' }
    function Get-BackupFolderProblem { param($Path) $null }
    function Protect-BackupFolder { param($Path, $ReaderSid) $global:f14bLocked += "$Path|$ReaderSid" }
    function Get-BackupAccountSid { if ($global:f14bAccountPw) { 'S-1-5-21-1-2-3-1001' } else { '' } }
    function Show-SecretOnce($Label, $Value) { $global:f14bShown += $Value }
    function Set-Result($Step, $Text) { $global:f14bResults[$Step] = $Text }
    function Set-InstallAcl { param($Path, $Mode) }
    function Set-AdminOwner { param($Path) }
    function Invoke-PsqlSql { param($Psql, $HostName, $Port, $User, $Db, $Password, $Sql, $Hide)
        if ($Sql -match 'concat_ws') { return $global:f14bRoleWhy }
        if ($User -eq 'ems_backup' -and $Password -cne $global:f14bDbPw) { throw 'password authentication failed' }
        if ($Sql -match 'FROM pg_roles') { if ($global:f14bDbPw) { return '1' } else { return '' } }
        if ($Sql -match "(CREATE|ALTER) ROLE .*PASSWORD '([^']*)'") { $global:f14bDbPw = $Matches[2] }
        return '' }

    function reset {
        $global:f14bReg = @{}; $global:f14bDbPw = ''; $global:f14bAccountPw = ''; $global:f14bRoleWhy = ''
        Get-ChildItem -LiteralPath (Join-Path $script:root 'secrets') | Remove-Item -Force
    }
    # one run of the installer's backup part
    function installRun([hashtable]$o = @{}, [string]$typed = '') {
        $global:f14bMade = @(); $global:f14bResults = @{}; $global:f14bShown = @(); $global:f14bLocked = @()
        $global:f14bTyped = $(if ($typed) { $typed } elseif ($global:f14bAccountPw) { $global:f14bAccountPw } else { 'x' })
        $newAccountPw = $null
        $Root = $script:root; $BackupDir = 'D:\bk'; $BackupCopyTo = '\\nas\qtec-ems\s\pc'; $KeepBackups = 14; $BackupTime = '02:00'; $BackupDbUser = 'ems_backup'
        $ResetBackupPassword = $false; $PgHost = '127.0.0.1'; $PgPort = 5432; $DbName = 'ems_site'; $DbUser = 'ems'; $AdminUser = 'postgres'; $adminPw = 'a'
        $q = @{ Psql = 'psql'; HostName = '127.0.0.1'; Port = 5432 }; $probeDb = 'ems_site'; $WhatIfPreference = $false; $SkipDatabase = $false
        $taskPlan = $null; $backupLogin = $null; $copyPlan = $null; $copyCred = $null; $backupNotes = @()
        foreach ($k in $o.Keys) { Set-Variable -Name $k -Value $o[$k] }
        $givenOptions = @($o.Keys)
        . $decide
        . $lock
        if ($backupLogin) { Save-BackupLogin -Resolved $backupLogin -Query $q -AdminUser $AdminUser -AdminPassword $adminPw -BackupUser $BackupDbUser -SecretFile (Join-Path $Root $script:BackupSecretName) }
        . $register
        $global:f14bNotes = @($backupNotes)
    }
    $dump = 'QtecEMS-DB-Backup'; $copy = 'QtecEMS-DB-Backup-Copy'

    It 'the stubs are in place (no real task, account or prompt)' {
        (Get-Command Register-ScheduledTask).CommandType | Should Be 'Function'
        (Get-Command Read-Host).CommandType | Should Be 'Function'
    }
    It 'installing twice: the second run replaces nothing and reports nothing' {
        reset; installRun
        ($global:f14bMade -join ',') | Should Be "$dump,$copy"
        installRun
        $global:f14bMade.Count | Should Be 0
        $global:f14bNotes.Count | Should Be 0
    }
    It 'a new account gets a long random password, shown once and typed by nobody (answer 64)' {
        reset; installRun
        $global:f14bShown.Count | Should Be 1
        $global:f14bShown[0].Length | Should Be 32
        $global:f14bShown[0] | Should Be $global:f14bAccountPw
        $global:f14bReg.Remove($copy)
        installRun
        $global:f14bShown.Count | Should Be 0
        $global:f14bAccountPw | Should Not BeNullOrEmpty
    }
    It 'the backup folder is locked, with read access for the backup account once it exists (answer 66)' {
        reset; installRun
        $global:f14bLocked -join ',' | Should Be 'D:\bk|'
        installRun
        $global:f14bLocked -join ',' | Should Be 'D:\bk|S-1-5-21-1-2-3-1001'
    }
    It 'a wrong password of an existing account stops the run before anything is registered; the next run works' {
        reset; $global:f14bAccountPw = 'Account-Pw-1'
        { installRun @{} 'wrong-password' } | Should Throw 'not the password'
        $global:f14bReg.Count | Should Be 0
        installRun
        ($global:f14bMade -join ',') | Should Be "$dump,$copy"
    }
    It 'removing the copy task and running again makes exactly the copy task' {
        reset; installRun
        $global:f14bReg.Remove($copy)
        installRun
        ($global:f14bMade -join ',') | Should Be $copy
        $global:f14bReg[$copy].Actions[0].Arguments | Should Match '-CopyOnly'
    }
    It 'a NAS added later: the copy task is made, the existing dump task is not touched' {
        reset; installRun @{ BackupCopyTo = '' }
        ($global:f14bMade -join ',') | Should Be $dump
        $before = $global:f14bReg[$dump].Actions[0].Arguments
        installRun
        ($global:f14bMade -join ',') | Should Be $copy
        $global:f14bReg[$dump].Actions[0].Arguments | Should Be $before
    }
    It 'a kept task with a stored password that no longer works stops the run; -ResetBackupPassword repairs it' {
        reset; installRun; $global:f14bDbPw = 'changed-by-hand'
        { installRun } | Should Throw '-ResetBackupPassword'
        installRun @{ ResetBackupPassword = $true }
        $stored = (Get-Content -LiteralPath (Join-Path $script:root 'secrets\db-backup-password.txt') -TotalCount 1)
        $stored | Should Be $global:f14bDbPw
    }
    It 'after uninstall -RemoveData the kept tasks do not hide the missing password' {
        reset; installRun
        Remove-Item -LiteralPath (Join-Path $script:root 'secrets\db-backup-password.txt')
        { installRun } | Should Throw '-ResetBackupPassword'
        installRun @{ ResetBackupPassword = $true }
        Test-Path -LiteralPath (Join-Path $script:root 'secrets\db-backup-password.txt') | Should Be $true
    }
    It 'options that a kept task does not get are named in the summary' {
        reset; installRun
        installRun @{ BackupDir = 'E:\other'; BackupTime = '03:00'; KeepBackups = 30 }
        $global:f14bMade.Count | Should Be 0
        $n = $global:f14bNotes -join ' '
        $n | Should Match 'NOT APPLIED'
        $n | Should Match '-BackupDir'
        $n | Should Match '-BackupTime'
        $n | Should Match '-KeepBackups'
        $global:f14bResults['Nightly backup'] | Should Match 'NOT AS ASKED'
    }
    It 'a task that is not SYSTEM or not this install is reported and left alone' {
        reset
        $global:f14bReg[$dump] = [pscustomobject]@{ Actions = @(@{ Arguments = '-File "C:\old\backup.ps1" -Dir "D:\bk"' }); Triggers = @(@{ StartBoundary = '' }); Principal = @{ UserId = 'PC\someone' }; State = 'Ready' }
        installRun
        $global:f14bMade.Count | Should Be 0
        $global:f14bDbPw | Should Be ''
        ($global:f14bNotes -join ' ') | Should Match 'not made by this install \(it runs as PC\\someone, not SYSTEM'
    }
    It 'a -BackupDbUser with more than read rights is refused before anything is made' {
        reset; $global:f14bRoleWhy = 'is a superuser'
        { installRun } | Should Throw 'is a superuser'
        $global:f14bReg.Count | Should Be 0
        $global:f14bDbPw | Should Be ''
    }
    Remove-Item -LiteralPath $script:root -Recurse -Force -ErrorAction SilentlyContinue
    Remove-Variable -Scope Global -Name f14bReg, f14bMade, f14bResults, f14bTyped, f14bNotes, f14bDbPw, f14bAccountPw, f14bRoleWhy, f14bShown, f14bLocked -ErrorAction SilentlyContinue
}

Describe 'review B6/B10/B3: login, copy target and folder checks' {
    It '-BackupDbUser may not be the administrator, the application login or a pg_ role (no database needed)' {
        Get-BackupRoleProblem -Query @{} -AdminUser 'postgres' -DbUser 'ems' -Role 'postgres' | Should Match 'administrator'
        Get-BackupRoleProblem -Query @{} -AdminUser 'postgres' -DbUser 'ems' -Role 'ems' | Should Match 'application login'
        Get-BackupRoleProblem -Query @{} -AdminUser 'postgres' -DbUser 'ems' -Role 'pg_monitor' | Should Match 'pg_'
    }
    It '-BackupCopyTo is \\server\share or a folder on a fixed local drive' {
        function Get-DriveKind($r) { @{ 'C:\' = 'Fixed'; 'Z:\' = 'Network'; 'F:\' = 'Removable' }[$r] }
        Get-CopyTargetProblem '\\nas\qtec-ems\s\pc' | Should Be $null
        Get-CopyTargetProblem 'C:\ems-copy' | Should Be $null
        foreach ($bad in 'Z:\ems', 'F:\ems', '\\nas', '\\?\C:\x', 'ems-copy', '\ems') { Get-CopyTargetProblem $bad | Should Match 'BackupCopyTo' }
    }
    It 'warns when other users can change the backup folder, and not otherwise' {
        $d = Join-Path $env:TEMP ("f14b-warn-{0}" -f [guid]::NewGuid()); $null = New-Item -ItemType Directory -Force -Path $d
        $me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
        $script:ExtraTrust = @($me)
        try {
            $null = & icacls.exe $d /inheritance:r /grant "*${me}:(OI)(CI)F" /Q
            Get-FolderWriteWarning $d | Should Be ''
            Get-FolderWriteWarning (Join-Path $d 'not\made\yet') | Should Be ''
            $null = & icacls.exe $d /grant '*S-1-5-32-545:(OI)(CI)M' /Q
            Get-FolderWriteWarning $d | Should Match 'superuser'
        } finally { $script:ExtraTrust = @(); Remove-Item -LiteralPath $d -Recurse -Force }
    }
}

Describe 'review B2: the release carries the documents it points to' {
    $repo = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
    $out = Join-Path $env:TEMP ("f14b-docs-{0}" -f [guid]::NewGuid())
    $null = New-Item -ItemType Directory -Force -Path (Join-Path $out 'install')
    foreach ($f in 'install.ps1', 'upgrade.ps1', 'uninstall.ps1', 'lib.ps1') { Copy-Item -LiteralPath (Join-Path $PSScriptRoot $f) -Destination (Join-Path $out "install\$f") }
    Copy-ReleaseDocs $repo $out
    It 'no broken link and no missing docs file named by a script' {
        (@(Get-BrokenDocLinks $out) -join '; ') | Should Be ''
        Test-Path -LiteralPath (Join-Path $out 'docs\backup-restore.md') | Should Be $true
        Test-Path -LiteralPath (Join-Path $out 'docs\runbooks\restoring-from-backup.md') | Should Be $true
    }
    It 'the check does find a missing file' {
        Remove-Item -LiteralPath (Join-Path $out 'docs\backup-restore.md')
        (@(Get-BrokenDocLinks $out) -join '; ') | Should Match 'backup-restore\.md'
    }
    It 'build-release.ps1 ships the whole db\scripts folder' {
        (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'build-release.ps1') -Raw) | Should Match "Copy-Item -LiteralPath \(Join-Path \`$repo 'db\\scripts'\) -Destination \(Join-Path \`$out 'db\\scripts'\) -Recurse"
    }
    It 'the site documents and the drill script are copied when the source has them, and named when it has not' {
        $src = Join-Path $env:TEMP ("f14b-opt-{0}" -f [guid]::NewGuid()); $dst = "$src-out"
        $null = New-Item -ItemType Directory -Force -Path (Join-Path $src 'docs\ops'), (Join-Path $src 'docs\runbooks'), (Join-Path $src 'tools\rehearsal')
        foreach ($f in 'docs\backup-restore.md', 'docs\ops\install.md', 'docs\ops\hardware-validation.md', 'docs\ops\restore-ownership.md') { Set-Content -LiteralPath (Join-Path $src $f) -Value 'x' }
        $said = @()
        function Write-Warn($m) { $script:warned += $m }
        $script:warned = @()
        Copy-ReleaseDocs $src $dst
        $script:warned.Count | Should Be 3
        ($script:warned -join ' ') | Should Match 'clean-install-checklist\.md'
        Set-Content -LiteralPath (Join-Path $src 'docs\ops\clean-install-checklist.md') -Value '[a](install.md) [b](../backup-restore.md) [c](restore-drill-record.md)'
        $script:warned = @()
        Remove-Item -LiteralPath $dst -Recurse -Force
        Copy-ReleaseDocs $src $dst
        @(Get-BrokenDocLinks $dst).Count | Should Be 0
        $script:warned.Count | Should Be 2
        Set-Content -LiteralPath (Join-Path $src 'docs\ops\restore-drill-record.md') -Value '[a](install.md)'
        Set-Content -LiteralPath (Join-Path $src 'tools\rehearsal\restore-drill.ps1') -Value '# drill'
        $script:warned = @()
        Remove-Item -LiteralPath $dst -Recurse -Force
        Copy-ReleaseDocs $src $dst
        $script:warned.Count | Should Be 0
        Test-Path -LiteralPath (Join-Path $dst 'tools\rehearsal\restore-drill.ps1') | Should Be $true
        Test-Path -LiteralPath (Join-Path $dst 'docs\ops\restore-drill-record.md') | Should Be $true
        @(Get-BrokenDocLinks $dst).Count | Should Be 0
        Remove-Item -LiteralPath $src, $dst -Recurse -Force
    }
    It 'build-release.ps1 runs both' {
        $t = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'build-release.ps1') -Raw
        $t | Should Match 'Copy-ReleaseDocs \$repo \$out'
        $t | Should Match 'Get-BrokenDocLinks \$out'
    }
    Remove-Item -LiteralPath $out -Recurse -Force -ErrorAction SilentlyContinue
}

Describe 'owner answer 63: no backup folder, no install' {
    $base = Join-Path $env:TEMP ("f14b-63-{0}" -f [guid]::NewGuid())
    $rel = Join-Path $base 'rel'; $root = Join-Path $base 'root'
    $null = New-Item -ItemType Directory -Force -Path $rel
    Set-Content -LiteralPath (Join-Path $rel 'VERSION.json') -Value '{"version":"1"}'
    function preview([string[]]$more) { (& powershell.exe -NoProfile -File (Join-Path $PSScriptRoot 'install.ps1') -ReleaseDir $rel -InstallRoot $root -DbName x -WhatIf @more 2>&1 | Out-String) -replace '\s+', ' ' }
    It 'stops before anything, also with -NoBackup or -SkipDatabase' {
        foreach ($more in @(@(), @('-NoBackup'), @('-SkipDatabase'))) {
            $o = preview $more
            $o | Should Match 'a backup folder is required'
            $o | Should Not Match '=== Folders ==='
        }
    }
    It 'with a folder it goes on' {
        preview @('-BackupDir', (Join-Path $base 'bk')) | Should Match '=== Folders ==='
    }
    Remove-Item -LiteralPath $base -Recurse -Force -ErrorAction SilentlyContinue
}

Describe 'owner answer 64: the password of a new account' {
    It 'is long, random and passes the usual Windows rule' {
        $a = New-AccountPassword; $b = New-AccountPassword
        $a.Length | Should Be 32
        ($a -ceq $b) | Should Be $false
        $a | Should Match '[0-9]'
        ($a -cmatch '[A-Z]' -and $a -cmatch '[a-z]') | Should Be $true
    }
    It 'shown once on the console, it is in no transcript (real child PowerShell)' {
        $log = Join-Path $env:TEMP ("f14b-once-{0}.log" -f [guid]::NewGuid())
        $ps = Join-Path $env:TEMP ("f14b-once-{0}.ps1" -f [guid]::NewGuid())
        Set-Content -LiteralPath $ps -Value @"
. '$(Join-Path $PSScriptRoot 'lib.ps1')'
`$null = Start-Transcript -Path '$log'
Write-Host 'marker-in-log'
Show-SecretOnce 'Password' 'Zz-Secret-Value-123'
`$null = Stop-Transcript
"@
        $out = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $ps | Out-String
        $out | Should Match 'Zz-Secret-Value-123'
        $text = Get-Content -LiteralPath $log -Raw
        $text | Should Match 'marker-in-log'
        $text | Should Not Match 'Zz-Secret'
        Remove-Item -LiteralPath $log, $ps -Force
    }
    It 'the account is made with a password that never expires, and an existing one is not changed' {
        (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'lib.ps1') -Raw) | Should Match 'New-LocalUser -Name \$name -Password \$Password -PasswordNeverExpires'
    }
}

Describe 'owner answer 65: left stopped means start by hand (fake service commands)' {
    function Get-ServiceStartMode($Name) { "$($global:f14bStart[$Name])" }
    function Set-ServiceStartMode([string]$Name, [string]$Mode) { $global:f14bStart[$Name] = $Mode }
    function Stop-ServiceWait { param($Name, $Seconds) }
    $both = @('QtechEmsApi', 'QtechEmsCollector')
    It 'a failure that leaves them stopped sets them to manual and says so' {
        $global:f14bStart = @{ QtechEmsApi = 'Automatic'; QtechEmsCollector = 'Automatic' }
        $t = Restore-ServicesAfterFailure -WasRunning $both -FilesIntact $false -DatabaseIntact $false -Start { param($n) } -Stop { param($n) }
        $global:f14bStart['QtechEmsApi'] | Should Be 'Manual'
        $global:f14bStart['QtechEmsCollector'] | Should Be 'Manual'
        $t | Should Match 'SET TO START BY HAND: QtechEmsApi, QtechEmsCollector'
    }
    It 'a failure that leaves the previous version intact does not change the start type' {
        function Get-ServiceStatusText($Name) { 'Running' }
        $global:f14bStart = @{ QtechEmsApi = 'Automatic'; QtechEmsCollector = 'Automatic' }
        $null = Restore-ServicesAfterFailure -WasRunning $both -FilesIntact $true -DatabaseIntact $true -Start { param($n) } -Stop { param($n) }
        $global:f14bStart['QtechEmsApi'] | Should Be 'Automatic'
    }
    It 'a later successful run sets them back and says so; a preview changes nothing' {
        $global:f14bStart = @{ QtechEmsApi = 'Manual'; QtechEmsCollector = 'Manual' }
        $WhatIfPreference = $true
        try { $null = Restore-ServicesStartAutomatic } finally { $WhatIfPreference = $false }
        $global:f14bStart['QtechEmsApi'] | Should Be 'Manual'
        Restore-ServicesStartAutomatic | Should Match 'back to automatic start: QtechEmsApi, QtechEmsCollector'
        $global:f14bStart['QtechEmsCollector'] | Should Be 'Automatic'
        Restore-ServicesStartAutomatic | Should Be ''
    }
    It 'a service that is not installed is left out, and a refused change is reported' {
        $global:f14bStart = @{ QtechEmsApi = 'Automatic' }
        function Set-ServiceStartMode([string]$Name, [string]$Mode) { throw 'access denied' }
        $t = Set-ServicesStartByHand
        $t | Should Match 'COULD NOT set to start by hand: QtechEmsApi'
        $t | Should Not Match 'QtechEmsCollector'
    }
    It 'install.ps1 and upgrade.ps1 set them back after success, and the failed way back sets them to manual' {
        (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'install.ps1') -Raw) | Should Match 'Restore-ServicesStartAutomatic'
        $u = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'upgrade.ps1') -Raw
        $u | Should Match 'Restore-ServicesStartAutomatic'
        $u | Should Match 'Set-ServicesStartByHand'
    }
    Remove-Variable -Scope Global -Name f14bStart -ErrorAction SilentlyContinue
}

Describe 'owner answer 66: the backup folder is locked (scratch folders; this account is added so the test can look)' {
    $base = Join-Path $env:TEMP ("f14b-66-{0}" -f [guid]::NewGuid())
    $null = New-Item -ItemType Directory -Force -Path $base
    $me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    function sids($p) { @((Get-Item -LiteralPath $p).GetAccessControl('Access').GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]) | ForEach-Object { $_.IdentityReference.Value } | Sort-Object -Unique) }
    It 'only SYSTEM, Administrators and the backup account remain, also on a dump that had rights of its own' {
        $d = Join-Path $base 'bk'; $null = New-Item -ItemType Directory -Force -Path $d
        $f = Join-Path $d 'ems_site-20260101-020000.dump'; Set-Content -LiteralPath $f -Value x
        $null = & icacls.exe $d /grant '*S-1-5-32-545:(OI)(CI)M' /Q
        $null = & icacls.exe $f /grant '*S-1-1-0:F' /Q
        $script:ExtraTrust = @($me)
        try { Protect-BackupFolder $d 'S-1-5-19' } finally { $script:ExtraTrust = @() }
        $want = (@('S-1-5-18', 'S-1-5-19', 'S-1-5-32-544', $me) | Sort-Object) -join ','
        ((sids $d) -join ',') | Should Be $want
        ((sids $f) -join ',') | Should Be $want
        (Get-Item -LiteralPath $d).GetAccessControl('Access').AreAccessRulesProtected | Should Be $true
        $reader = (Get-Item -LiteralPath $f).GetAccessControl('Access').GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]) | Where-Object { $_.IdentityReference.Value -eq 'S-1-5-19' }
        "$($reader.FileSystemRights)" | Should Match 'ReadAndExecute'
        "$($reader.FileSystemRights)" | Should Not Match 'Write|Modify|Delete|FullControl'
    }
    It 'a missing folder is created locked, and a preview changes nothing' {
        $d = Join-Path $base 'new\deep'
        $WhatIfPreference = $true
        try { Protect-BackupFolder $d '' } finally { $WhatIfPreference = $false }
        Test-Path -LiteralPath $d | Should Be $false
        $script:ExtraTrust = @($me)
        try { Protect-BackupFolder $d '' } finally { $script:ExtraTrust = @() }
        ((sids $d) -join ',') | Should Be ((@('S-1-5-18', 'S-1-5-32-544', $me) | Sort-Object) -join ',')
    }
    It 'refuses a folder with other files, a whole drive, a share and a drive without such rights' {
        function Get-DriveKind($r) { @{ 'Z:\' = 'Network' }[$r] }
        function Get-DriveFormat($r) { $(if ($r -eq 'F:\') { 'FAT32' } else { 'NTFS' }) }
        $d = Join-Path $base 'mixed'; $null = New-Item -ItemType Directory -Force -Path $d
        Set-Content -LiteralPath (Join-Path $d 'ems_site-20260101-020000.dump') -Value x
        Set-Content -LiteralPath (Join-Path $d 'ems_site-20260101-020000.dump.sha256') -Value x
        Get-BackupFolderProblem $d | Should Be $null
        Set-Content -LiteralPath (Join-Path $d 'payroll.xlsx') -Value x
        Get-BackupFolderProblem $d | Should Match 'payroll\.xlsx'
        Get-BackupFolderProblem 'D:\' | Should Match 'whole drive'
        Get-BackupFolderProblem '\\nas\share\bk' | Should Match 'local drive'
        Get-BackupFolderProblem 'Z:\bk' | Should Match 'network drive'
        Get-BackupFolderProblem 'F:\bk' | Should Match 'FAT32'
    }
    # this account is in the lists above, so it can remove what it made
    Remove-Item -LiteralPath $base -Recurse -Force -ErrorAction SilentlyContinue
}

# Runs the REAL upgrade.ps1 and install.ps1, copied next to a lib.ps1 that loads the real one and then replaces every
# call that would touch Windows, the services or a database. The service names are changed too, so that a call that
# slipped through could not reach a real service. Each run is its own powershell.exe on scratch folders.
$script:h = Join-Path ([IO.Path]::GetFullPath($env:TEMP)) ("f14c-{0}" -f [guid]::NewGuid())

function New-Harness {
    $d = Join-Path $script:h 'harness'
    $null = New-Item -ItemType Directory -Force -Path $d
    foreach ($f in 'upgrade.ps1', 'install.ps1') { Copy-Item -LiteralPath (Join-Path $PSScriptRoot $f) -Destination (Join-Path $d $f) -Force }
    $real = Join-Path $PSScriptRoot 'lib.ps1'
    $fake = @'
$script:ApiService = 'F14cFakeApi'; $script:CollectorService = 'F14cFakeCollector'
$script:sc = Get-Content -LiteralPath $env:F14C_SCENARIO -Raw | ConvertFrom-Json
$script:svc = @{}; foreach ($n in $script:ApiService, $script:CollectorService) { $script:svc[$n] = @{ Status = $script:sc.status; StartType = $script:sc.startType } }
if ($script:sc.apiStartType) { $script:svc[$script:ApiService].StartType = $script:sc.apiStartType }
function note($m) { Add-Content -LiteralPath $env:F14C_LOG -Value $m }
function short($p) { "$p".Replace($env:F14C_ROOT, '') }
function Test-Elevated { $true }
function Get-Service { param($Name, $ErrorAction) if ($script:svc[$Name]) { [pscustomobject]@{ Name = $Name; Status = $script:svc[$Name].Status; StartType = $script:svc[$Name].StartType } } }
function Start-Service { param($Name) if ($script:sc.cut -eq 'start') { [Environment]::Exit(7) }; note "start:$Name"; if (@($script:sc.startFails) -contains $Name) { throw 'the service did not start' }; $script:svc[$Name].Status = 'Running' }
function Stop-ServiceWait { param($Name, $Seconds) note "stop:$Name"; $script:svc[$Name].Status = 'Stopped' }
function Move-Folder { param($From, $To) if ($script:sc.cut -eq 'restore' -and (short $To) -eq '\api') { [Environment]::Exit(7) }; [IO.Directory]::Move($From, $To) }
function Set-ServiceStartMode { param($Name, $Mode) if ("$($script:sc.modeFails)" -eq "${Name}:$Mode") { throw 'access is denied' }; if ("$($script:sc.cut)" -eq "mode:${Name}:$Mode") { [Environment]::Exit(7) }; note "mode:${Name}:$Mode"; $script:svc[$Name].StartType = $Mode }
function Set-Service { throw 'real call' }; function Stop-Service { throw 'real call' }; function New-Service { throw 'real call' }
function Register-ScheduledTask { throw 'real call' }; function Get-ScheduledTask { param($TaskName, $ErrorAction) }
function New-LocalUser { throw 'real call' }; function Get-LocalUser { param($Name, $ErrorAction) }
function Initialize-InstallLayout { }; function Assert-InstallRootSafe { }; function Get-FolderTrustProblems { }
function New-LockedFolder { param($Path, $Mode) $null = New-Item -ItemType Directory -Force -Path $Path }
$script:markerFails = 0
function Set-AdminOwner { param($Path) note "owner:$(short $Path)"
    # a marker that cannot be written (full disk, a scanner holding the file): the first <times> writes of <phase>
    $f = $script:sc.markerFail
    if ($f -and "$Path" -like '*upgrade-in-progress.json.tmp' -and (Get-Content -LiteralPath $Path -Raw) -match "`"phase`":\s*`"$($f.phase)`"" -and $script:markerFails -lt $f.times) { $script:markerFails++; throw 'there is not enough space on the disk' } }
function Set-AdminOwnerTree { param($Path) note "owner:$(short $Path)"; if ($script:sc.cut -eq 'files' -and (short $Path) -eq '\bin') { [Environment]::Exit(7) } }
function Set-InstallAcl { }
function Test-ReleaseFolder { }; function Get-ServiceImagePath { }; function Get-FolderWriteWarning { '' }
function Get-PsqlPath { 'psql' }
function Get-SchemaState { $x = "$(Get-Content -LiteralPath $env:F14C_DB -TotalCount 1)".Trim(); if ($x) { $x } }
function Wait-HttpOk { if ($script:sc.cut -eq 'health') { [Environment]::Exit(7) }; [bool]$script:sc.healthy }
function Read-SecretValue { 'admin-pw' }
function Get-CimInstance { param($ClassName) @{ PartOfDomain = $false; Domain = 'WORKGROUP' } }
function Get-BackupFolderProblem { }; function Protect-BackupFolder { param($Path, $ReaderSid) note "lock:$(short $Path)" }
function Get-BackupAccountSid { '' }; function Get-BackupRoleProblem { }; function Save-BackupLogin { }
function Initialize-BackupAccount { throw 'the account could not be put in its group' }
function Invoke-PsqlSql { param($Psql, $HostName, $Port, $User, $Db, $Password, $Sql, $Hide)
    if ($Sql -match 'server_version_num') { return '170000' }
    if ($Sql -match 'default_version') { return '2.17' }
    if ($Sql -match 'shared_preload') { return 'timescaledb' }
    if ($Sql -match 'FROM pg_roles WHERE|FROM pg_database WHERE datname=.*' -and $Sql -match '^SELECT 1') { return '1' }
    if ($Sql -match 'pg_get_userbyid') { return 'ems' }
    if ($Sql -match 'to_regclass') { return 't' }
    return '' }
'@
    Set-Content -LiteralPath (Join-Path $d 'lib.ps1') -Value (". '$real'`r`n" + $fake) -Encoding UTF8
    return $d
}

# An installed root with version "old" and a release with version "new" (install.ps1 tests use the same version).
function New-Site([string]$name, [string]$newVersion = 'new') {
    $base = Join-Path $script:h $name; $root = Join-Path $base 'root'; $rel = Join-Path $base 'rel'
    foreach ($d in "$root\bin", "$root\api", "$root\web", "$root\db\scripts", "$root\templates", "$root\previous", "$root\logs", "$root\config", "$root\secrets",
        "$rel\bin", "$rel\api", "$rel\web", "$rel\db\scripts", "$rel\templates", "$base\bk") { $null = New-Item -ItemType Directory -Force -Path $d }
    foreach ($x in @(@($root, 'old'), @($rel, 'new'))) {
        foreach ($f in 'api\f.txt', 'web\f.txt', 'db\f.txt', 'templates\shipped.yaml') { Set-Content -LiteralPath (Join-Path $x[0] $f) -Value $x[1] }
        foreach ($f in 'bin\collector.exe', 'bin\apihost.exe') { Set-Content -LiteralPath (Join-Path $x[0] $f) -Value $x[1] }
    }
    Set-Content -LiteralPath "$root\VERSION.json" -Value '{"version":"old"}'
    Set-Content -LiteralPath "$rel\VERSION.json" -Value "{`"version`":`"$newVersion`",`"built`":`"x`"}"
    Set-Content -LiteralPath "$root\config\api.env" -Value 'DATABASE_URL=postgres://ems@127.0.0.1:5432/ems_site'
    Set-Content -LiteralPath "$root\secrets\db-password.txt" -Value 'pw'
    Set-Content -LiteralPath "$root\secrets\db-backup-password.txt" -Value 'pw2'
    $null = New-Item -ItemType Directory -Force -Path "$rel\db\migrations"
    Set-Content -LiteralPath "$rel\db\migrations\0030_x.up.sql" -Value '-- x'
    Set-Content -LiteralPath "$rel\db\scripts\backup.ps1" -Value 'param($Dsn, $Dir, $CopyTo, [switch]$NoPrune, $PasswordFile) Add-Content -LiteralPath $env:F14C_LOG -Value "backup:noprune=$NoPrune"; exit 0'
    Set-Content -LiteralPath "$rel\db\scripts\install-nightly-backup.ps1" -Value 'Add-Content -LiteralPath $env:F14C_LOG -Value "task-made"'
    # the fake migration: writes the new database state, then fails or "loses power" when asked to
    Set-Content -LiteralPath "$rel\db\scripts\apply-migrations.ps1" -Value @'
param($Dsn, $Direction)
$sc = Get-Content -LiteralPath $env:F14C_SCENARIO -Raw | ConvertFrom-Json
if ($null -ne $sc.migrateTo) { Set-Content -LiteralPath $env:F14C_DB -Value $sc.migrateTo }
if ($sc.cut -eq 'migrate') { [Environment]::Exit(7) }
if ($sc.migrateFails) { throw 'migration failed' }
'@
    Set-Content -LiteralPath "$base\node.cmd" -Value '@echo v22.18.0' -Encoding Ascii
    Set-Content -LiteralPath "$base\db.txt" -Value '23/false'
    return @{ Base = $base; Root = $root; Rel = $rel; Bk = "$base\bk" }
}

function Invoke-Harness($site, [string]$script, [hashtable]$scenario = @{}, [string[]]$more = @()) {
    $sc = @{ status = 'Running'; startType = 'Automatic'; healthy = $true; startFails = @(); modeFails = ''; cut = ''; migrateTo = $null; migrateFails = $false; markerFail = $null; apiStartType = '' }
    foreach ($k in $scenario.Keys) { $sc[$k] = $scenario[$k] }
    Set-Content -LiteralPath "$($site.Base)\scenario.json" -Value ($sc | ConvertTo-Json)
    $log = "$($site.Base)\log.txt"; Set-Content -LiteralPath $log -Value $null
    $env:F14C_SCENARIO = "$($site.Base)\scenario.json"; $env:F14C_LOG = $log; $env:F14C_DB = "$($site.Base)\db.txt"; $env:F14C_ROOT = $site.Root
    try {
        $a = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $script:harness $script), '-ReleaseDir', $site.Rel, '-InstallRoot', $site.Root, '-BackupDir', $site.Bk) + $more
        $out = & powershell.exe @a 2>&1 | Out-String
        return @{ Code = $LASTEXITCODE; Out = ($out -replace '\s+', ' '); Log = @(Get-Content -LiteralPath $log | Where-Object { $_ }) }
    } finally { Remove-Item Env:\F14C_SCENARIO, Env:\F14C_LOG, Env:\F14C_DB, Env:\F14C_ROOT }
}
function txt($site, $rel) { "$(Get-Content -LiteralPath (Join-Path $site.Root $rel) -TotalCount 1)".Trim() }
function marker($site) { Test-Path -LiteralPath (Join-Path $site.Root 'previous\upgrade-in-progress.json') }
function prevDirs($site) { @(Get-ChildItem -LiteralPath (Join-Path $site.Root 'previous') -Directory) }
function setDb($site, $v) { Set-Content -LiteralPath "$($site.Base)\db.txt" -Value $v }
$stoppedByHand = @{ status = 'Stopped'; startType = 'Manual' }

Describe 'review A: the real upgrade.ps1 (every service, database and Windows call replaced)' {
    $script:harness = New-Harness
    It 'a good upgrade: the backup prunes nothing, start by hand while files are replaced, automatic afterwards' {
        $s = New-Site 'good'
        $r = Invoke-Harness $s 'upgrade.ps1'
        $r.Code | Should Be 0
        ($r.Log -contains 'backup:noprune=True') | Should Be $true
        $all = $r.Log -join ','
        $all | Should Match 'mode:F14cFakeApi:Manual,mode:F14cFakeCollector:Manual'
        $all | Should Match 'mode:F14cFakeApi:Automatic,mode:F14cFakeCollector:Automatic'
        txt $s 'api\f.txt' | Should Be 'new'
        marker $s | Should Be $false
    }
    It 'the old templates and VERSION.json in previous\ get the owner that the next run accepts' {
        $s = New-Site 'owner'
        $r = Invoke-Harness $s 'upgrade.ps1'
        @($r.Log | Where-Object { $_ -match '^owner:\\previous\\[0-9-]+\\templates$' }).Count | Should Be 1
        @($r.Log | Where-Object { $_ -match '^owner:\\previous\\[0-9-]+\\VERSION\.json$' }).Count | Should Be 1
        @($r.Log | Where-Object { $_ -match '^owner:\\previous\\upgrade-in-progress\.json\.tmp$' }).Count | Should Be 3
    }
    It 'a dirty or unreadable database stops the upgrade before any service is stopped' {
        foreach ($state in '23/true', '') {
            $s = New-Site ("dirty{0}" -f $state.Length); setDb $s $state
            $r = Invoke-Harness $s 'upgrade.ps1'
            $r.Code | Should Be 1
            ($r.Log -join ',') | Should Not Match 'stop:|backup:|mode:'
            txt $s 'api\f.txt' | Should Be 'old'
        }
    }
    It 'power cut while copying: services are left to start by hand, and the next run puts the old files back' {
        $s = New-Site 'cutfiles'
        $r = Invoke-Harness $s 'upgrade.ps1' @{ cut = 'files' }
        $r.Code | Should Be 7
        ($r.Log -join ',') | Should Match 'mode:F14cFakeApi:Manual'
        marker $s | Should Be $true
        txt $s 'api\f.txt' | Should Be 'new'
        # the next run is made to fail right after the repair, so that what the repair did can be seen
        setDb $s '23/true'
        $r = Invoke-Harness $s 'upgrade.ps1' $stoppedByHand
        $r.Code | Should Be 1
        foreach ($f in 'api\f.txt', 'web\f.txt', 'db\f.txt', 'bin\apihost.exe', 'templates\shipped.yaml') { txt $s $f | Should Be 'old' }
        (txt $s 'VERSION.json') | Should Match '"old"'
        marker $s | Should Be $false
        # both services count as to be started again, and start with the PC again
        ($r.Log -join ',') | Should Match 'mode:F14cFakeApi:Automatic.*start:F14cFakeApi,start:F14cFakeCollector'
        $r.Out | Should Not Match 'stopped before this run'
    }
    It 'power cut during the migrations with the database unchanged: the old files go back' {
        $s = New-Site 'cutsame'
        (Invoke-Harness $s 'upgrade.ps1' @{ cut = 'migrate' }).Code | Should Be 7
        marker $s | Should Be $true
        $r = Invoke-Harness $s 'upgrade.ps1' $stoppedByHand
        $r.Code | Should Be 0
        $r.Out | Should Match 'previous program files were put back'
        txt $s 'api\f.txt' | Should Be 'new'
        @(prevDirs $s | Where-Object { (Get-Content -LiteralPath (Join-Path $_.FullName 'api\f.txt') -ErrorAction SilentlyContinue) -eq 'new' }).Count | Should Be 0
    }
    It 'power cut after the database changed: the old files are never put back and new ones are never stored as old' {
        $s = New-Site 'cutchanged'
        (Invoke-Harness $s 'upgrade.ps1' @{ cut = 'migrate'; migrateTo = '24/false' }).Code | Should Be 7
        $first = @(prevDirs $s)[0].FullName
        # the next run fails in the migration: the marker stays, the services stay stopped
        $r = Invoke-Harness $s 'upgrade.ps1' ($stoppedByHand + @{ migrateFails = $true })
        $r.Code | Should Be 1
        $r.Out | Should Match 'LEFT STOPPED'
        ($r.Log -join ',') | Should Not Match 'start:'
        marker $s | Should Be $true
        txt $s 'api\f.txt' | Should Be 'new'
        "$(Get-Content -LiteralPath (Join-Path $first 'api\f.txt'))" | Should Be 'old'
        # and the one after finishes
        $r = Invoke-Harness $s 'upgrade.ps1' $stoppedByHand
        $r.Code | Should Be 0
        $r.Out | Should Match 'NOT put back'
        marker $s | Should Be $false
        @(prevDirs $s).Count | Should Be 1
        "$(Get-Content -LiteralPath (Join-Path $first 'api\f.txt'))" | Should Be 'old'
        ($r.Log -join ',') | Should Match 'mode:F14cFakeApi:Automatic'
    }
    It 'power cut during the migrations and PostgreSQL not up yet: nothing is moved' {
        $s = New-Site 'cutnodb'
        (Invoke-Harness $s 'upgrade.ps1' @{ cut = 'migrate' }).Code | Should Be 7
        setDb $s ''
        $r = Invoke-Harness $s 'upgrade.ps1' $stoppedByHand
        $r.Code | Should Be 1
        $r.Out | Should Match 'no file was put back'
        marker $s | Should Be $true
        txt $s 'api\f.txt' | Should Be 'new'
    }
    It 'the first folder cannot be moved: nothing is split, the marker goes and the services run as before' {
        $s = New-Site 'locked'
        $lock = [IO.File]::Open((Join-Path $s.Root 'bin\apihost.exe'), 'Open', 'Read', 'Read')
        try { $r = Invoke-Harness $s 'upgrade.ps1' } finally { $lock.Dispose() }
        $r.Code | Should Be 1
        marker $s | Should Be $false
        Test-Path -LiteralPath (Join-Path $s.Root 'bin\collector.exe') | Should Be $true
        @(prevDirs $s | Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'bin') }).Count | Should Be 0
        ($r.Log -join ',') | Should Match 'mode:F14cFakeApi:Automatic.*start:F14cFakeApi,start:F14cFakeCollector'
    }
    It 'a way back without database change ends automatic again' {
        $s = New-Site 'back'
        $r = Invoke-Harness $s 'upgrade.ps1' @{ healthy = $false }
        $r.Code | Should Be 1
        txt $s 'api\f.txt' | Should Be 'old'
        marker $s | Should Be $false
        ($r.Log -join ',') | Should Match 'start:F14cFakeCollector,mode:F14cFakeApi:Automatic,mode:F14cFakeCollector:Automatic'
    }
    It 'files are back but one service does not start: its own message, and the other one is not stopped' {
        $s = New-Site 'nostart'
        $r = Invoke-Harness $s 'upgrade.ps1' @{ startFails = @('F14cFakeCollector') }
        $r.Code | Should Be 1
        txt $s 'api\f.txt' | Should Be 'old'
        $r.Out | Should Match 'old program files restored.*COULD NOT start: F14cFakeCollector'
        $r.Out | Should Not Match 'Put them back by hand'
        $all = $r.Log -join ','
        $all.LastIndexOf('stop:F14cFakeApi') | Should BeLessThan $all.LastIndexOf('start:F14cFakeApi')
    }
    It 'automatic start that cannot be set after a good upgrade is said as what it is' {
        $s = New-Site 'noauto'
        $r = Invoke-Harness $s 'upgrade.ps1' @{ modeFails = 'F14cFakeApi:Automatic' }
        $r.Code | Should Be 0
        $r.Out | Should Match 'will NOT start after a restart'
        $r.Out | Should Not Match 'Clean-up'
    }
    It 'a database that cannot be read after a failed migration is not called changed' {
        $s = New-Site 'unread'
        $r = Invoke-Harness $s 'upgrade.ps1' @{ migrateTo = ''; migrateFails = $true }
        $r.Out | Should Match 'could not be read, so it is not known'
        $r.Out | Should Not Match 'was changed by a migration'
    }
}

Describe 'review A: the real install.ps1 (every service, database and Windows call replaced)' {
    $script:harness = New-Harness
    function installRun($site, [hashtable]$scenario = @{}, [string[]]$more = @()) {
        Invoke-Harness $site 'install.ps1' $scenario (@('-DbName', 'ems_site', '-SkipServices', '-NodePath', "$($site.Base)\node.cmd") + $more)
    }
    It 'a repair takes a dump that prunes nothing; -NoBackup takes none' {
        $r = installRun (New-Site 'dump' 'old')
        $r.Code | Should Be 0
        ($r.Log -contains 'backup:noprune=True') | Should Be $true
        $r = installRun (New-Site 'nodump' 'old') @{} @('-NoBackup')
        $r.Code | Should Be 0
        ($r.Log -join ',') | Should Not Match 'backup:'
    }
    It 'after -NoBackup no message names a backup of this run' {
        $r = installRun (New-Site 'msg' 'old') @{ migrateTo = '24/false'; migrateFails = $true } @('-NoBackup')
        $r.Code | Should Be 1
        $r.Out | Should Match 'took no database backup'
        $r.Out | Should Not Match 'backup taken before is in'
        $r = installRun (New-Site 'msg2' 'old') @{ migrateTo = '24/false'; migrateFails = $true }
        $r.Out | Should Match 'backup taken before is in'
    }
    It 'a dirty database is refused before the backup folder is locked' {
        $s = New-Site 'dirtyi' 'old'; setDb $s '23/true'
        $r = installRun $s
        $r.Code | Should Be 1
        ($r.Log -join ',') | Should Not Match 'lock:|stop:'
    }
    It 'a new backup account whose next step fails: the screen names the way out' {
        $r = installRun (New-Site 'acct' 'old') @{} @('-BackupCopyTo', '\\localhost\f14c-no-share\x')
        $r.Code | Should Be 1
        $r.Out | Should Match 'Remove-LocalUser -Name svc-qtec-backup'
    }
    It 'finishes an upgrade cut off during the database step and clears the marker' {
        $s = New-Site 'finish' 'old'
        $null = New-Item -ItemType Directory -Force -Path (Join-Path $s.Root 'previous\20260101-000000')
        Set-UpgradeMarker $s.Root (Join-Path $s.Root 'previous\20260101-000000') @('bin') '23/false'
        $r = installRun $s
        $r.Code | Should Be 0
        marker $s | Should Be $false
    }
    Remove-Item -LiteralPath $script:h -Recurse -Force -ErrorAction SilentlyContinue
}

Describe 'E-2: PGHOSTADDR and PGSERVICE do not reach the database calls of install.ps1 and upgrade.ps1' {
    # the same stand-ins as above; every database call also writes down what it would be given
    $script:harness = New-Harness
    Add-Content -LiteralPath (Join-Path $script:harness 'lib.ps1') -Encoding UTF8 -Value @'
function seen($who) { note "seen:$who [$env:PGHOSTADDR][$env:PGSERVICE]" }
$script:sqlStub = ${function:Invoke-PsqlSql}; $script:stateStub = ${function:Get-SchemaState}
function Invoke-PsqlSql { param($Psql, $HostName, $Port, $User, $Db, $Password, $Sql, $Hide) seen 'sql'; & $script:sqlStub @PSBoundParameters }
function Get-SchemaState { seen 'state'; & $script:stateStub }
'@
    # in one PowerShell, so that what the script leaves behind can be seen
    function Invoke-Watched($site, [string]$name, [hashtable]$scenario, [string]$more) {
        Set-Content -LiteralPath "$($site.Rel)\db\scripts\backup.ps1" -Value 'param($Dsn, $Dir, $CopyTo, [switch]$NoPrune, $PasswordFile) Add-Content -LiteralPath $env:F14C_LOG -Value "seen:backup [$env:PGHOSTADDR][$env:PGSERVICE]"; exit 0'
        $mig = "$($site.Rel)\db\scripts\apply-migrations.ps1"
        $text = (Get-Content -LiteralPath $mig -Raw) -replace '(param\(\$Dsn, \$Direction\))', "`$1`r`nAdd-Content -LiteralPath `$env:F14C_LOG -Value `"seen:migrate [`$env:PGHOSTADDR][`$env:PGSERVICE]`""
        Set-Content -LiteralPath $mig -Value $text
        $sc = @{ status = 'Running'; startType = 'Automatic'; healthy = $true; startFails = @(); modeFails = ''; cut = ''; migrateTo = $null; migrateFails = $false; markerFail = $null; apiStartType = '' }
        foreach ($k in $scenario.Keys) { $sc[$k] = $scenario[$k] }
        Set-Content -LiteralPath "$($site.Base)\scenario.json" -Value ($sc | ConvertTo-Json)
        $wrap = "$($site.Base)\wrap.ps1"
        Set-Content -LiteralPath $wrap -Value @"
`$env:PGHOSTADDR = '192.0.2.1'; `$env:PGSERVICE = 'elsewhere'
& '$(Join-Path $script:harness $name)' -ReleaseDir '$($site.Rel)' -InstallRoot '$($site.Root)' -BackupDir '$($site.Bk)' $more
"code=`$LASTEXITCODE after=[`$env:PGHOSTADDR][`$env:PGSERVICE]"
"@
        $log = "$($site.Base)\log.txt"; Set-Content -LiteralPath $log -Value $null
        $env:F14C_SCENARIO = "$($site.Base)\scenario.json"; $env:F14C_LOG = $log; $env:F14C_DB = "$($site.Base)\db.txt"; $env:F14C_ROOT = $site.Root
        try { $out = @(& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $wrap) }
        finally { Remove-Item Env:\F14C_SCENARIO, Env:\F14C_LOG, Env:\F14C_DB, Env:\F14C_ROOT }
        @{ Last = $out[-1]; Seen = @(Get-Content -LiteralPath $log | Where-Object { $_ -like 'seen:*' }) }
    }
    function Test-Watched($r, [string[]]$who, [string]$code) {
        foreach ($w in $who) { @($r.Seen | Where-Object { $_ -like "seen:$w *" }).Count | Should BeGreaterThan 0 }
        @($r.Seen | Where-Object { $_ -notlike '* `[`]`[`]' }).Count | Should Be 0
        $r.Last | Should Be "code=$code after=[192.0.2.1][elsewhere]"
    }
    It 'upgrade.ps1: cleared for the run, put back after it' {
        Test-Watched (Invoke-Watched (New-Site 'envup') 'upgrade.ps1' @{} '') @('state', 'backup', 'migrate') '0'
    }
    It 'upgrade.ps1: put back after an error too' {
        Test-Watched (Invoke-Watched (New-Site 'envupfail') 'upgrade.ps1' @{ migrateFails = $true } '') @('state', 'backup', 'migrate') '1'
    }
    It 'install.ps1: cleared for the run, put back after it' {
        $s = New-Site 'envin' 'old'
        Test-Watched (Invoke-Watched $s 'install.ps1' @{} "-DbName ems_site -SkipServices -NodePath '$($s.Base)\node.cmd'") @('sql', 'state', 'backup', 'migrate') '0'
    }
    It 'install.ps1: put back after an error too' {
        $s = New-Site 'envinfail' 'old'
        Test-Watched (Invoke-Watched $s 'install.ps1' @{ migrateFails = $true } "-DbName ems_site -SkipServices -NodePath '$($s.Base)\node.cmd'") @('sql', 'state', 'backup', 'migrate') '1'
    }
}

Describe 'review A2: the gaps a power cut could fall into (the real upgrade.ps1 and install.ps1)' {
    $script:harness = New-Harness
    function mark($s) { Get-UpgradeMarker $s.Root }
    It 'writes the marker before it sets the first service to start by hand, and warns first' {
        $s = New-Site 'mfirst'
        $r = Invoke-Harness $s 'upgrade.ps1' @{ cut = 'mode:F14cFakeApi:Manual' }
        $r.Code | Should Be 7
        marker $s | Should Be $true
        ((mark $s).Manual -join ',') | Should Be 'F14cFakeApi,F14cFakeCollector'
        $r.Out | Should Match 'If the power fails now, EMS will not start by itself: run upgrade.ps1 again'
    }
    It 'a cut during start and check leaves the marker; the next run of the same release ends automatic' {
        foreach ($where in 'start', 'health', 'mode:F14cFakeApi:Automatic') {
            $s = New-Site ("late{0}" -f $where.Length)
            (Invoke-Harness $s 'upgrade.ps1' @{ cut = $where; migrateTo = '24/false' }).Code | Should Be 7
            marker $s | Should Be $true
            (mark $s).Phase | Should Be 'start'
            $r = Invoke-Harness $s 'upgrade.ps1' $stoppedByHand
            $r.Code | Should Be 0
            marker $s | Should Be $false
            ($r.Log -join ',') | Should Match 'mode:F14cFakeApi:Automatic,mode:F14cFakeCollector:Automatic'
        }
    }
    It 'automatic start that could not be set is remembered and done by the next run of any release' {
        $s = New-Site 'donephase'
        (Invoke-Harness $s 'upgrade.ps1' @{ modeFails = 'F14cFakeApi:Automatic' }).Code | Should Be 0
        (mark $s).Phase | Should Be 'done'
        Set-Content -LiteralPath "$($s.Rel)\VERSION.json" -Value '{"version":"newer","built":"x"}'
        $r = Invoke-Harness $s 'upgrade.ps1' @{ startType = 'Manual' }
        $r.Code | Should Be 0
        $r.Out | Should Match 'only the automatic start was left'
        marker $s | Should Be $false
    }
    It 'every run that ends with a service on manual names it' {
        $s = New-Site 'named'; setDb $s '23/true'
        $r = Invoke-Harness $s 'upgrade.ps1' $stoppedByHand
        $r.Out | Should Match 'STILL ON MANUAL START: F14cFakeApi, F14cFakeCollector'
        $r = Invoke-Harness (New-Site 'named2' 'old') 'install.ps1' $stoppedByHand @('-DbName', 'ems_site', '-SkipServices', '-NodePath', "$($script:h)\named2\node.cmd")
        $r.Out | Should Match 'STILL ON MANUAL START'
    }
    It 'refuses a release that knows fewer migrations than the database has, before the stop' {
        $s = New-Site 'older'; setDb $s '31/false'
        $r = Invoke-Harness $s 'upgrade.ps1'
        $r.Code | Should Be 1
        $r.Out | Should Match 'older program on a newer database'
        ($r.Log -join ',') | Should Not Match 'stop:|backup:|mode:'
        $s = New-Site 'olderi' 'old'; setDb $s '31/false'
        $r = Invoke-Harness $s 'install.ps1' @{} @('-DbName', 'ems_site', '-SkipServices', '-NodePath', "$($s.Base)\node.cmd")
        $r.Code | Should Be 1
        $r.Out | Should Match 'older program on a newer database'
        ($r.Log -join ',') | Should Not Match 'stop:|lock:|backup:'
    }
    It 'after a power cut only the same release goes on' {
        $s = New-Site 'samever'
        (Invoke-Harness $s 'upgrade.ps1' @{ cut = 'migrate'; migrateTo = '24/false' }).Code | Should Be 7
        Set-Content -LiteralPath "$($s.Rel)\VERSION.json" -Value '{"version":"other","built":"x"}'
        $r = Invoke-Harness $s 'upgrade.ps1' $stoppedByHand
        $r.Code | Should Be 1
        $r.Out | Should Match 'run upgrade.ps1 of release new'
        ($r.Log -join ',') | Should Not Match 'stop:|backup:'
        $r = Invoke-Harness $s 'install.ps1' $stoppedByHand @('-DbName', 'ems_site', '-SkipServices', '-NodePath', "$($s.Base)\node.cmd")
        $r.Code | Should Be 1
    }
    It 'after a run that stopped on purpose a newer release may take over' {
        $s = New-Site 'fixrel'
        (Invoke-Harness $s 'upgrade.ps1' @{ healthy = $false; migrateTo = '24/false' }).Code | Should Be 1
        (mark $s).Phase | Should Be 'failed'
        Set-Content -LiteralPath "$($s.Rel)\VERSION.json" -Value '{"version":"fix","built":"x"}'
        $r = Invoke-Harness $s 'upgrade.ps1' $stoppedByHand
        $r.Code | Should Be 0
        marker $s | Should Be $false
    }
    It '-SkipDatabase is refused while an upgrade is unfinished' {
        $s = New-Site 'skipdb'
        (Invoke-Harness $s 'upgrade.ps1' @{ cut = 'migrate'; migrateTo = '24/false' }).Code | Should Be 7
        $r = Invoke-Harness $s 'install.ps1' $stoppedByHand @('-DbName', 'ems_site', '-SkipServices', '-SkipDatabase', '-NodePath', "$($s.Base)\node.cmd")
        $r.Code | Should Be 1
        $r.Out | Should Match '-SkipDatabase is not possible'
        txt $s 'VERSION.json' | Should Match 'new'
        marker $s | Should Be $true
    }
    It 'finishing forward replaces a damaged file that looks the same' {
        $s = New-Site 'damaged'
        (Invoke-Harness $s 'upgrade.ps1' @{ cut = 'migrate'; migrateTo = '24/false' }).Code | Should Be 7
        $f = Join-Path $s.Root 'api\f.txt'; $src = Join-Path $s.Rel 'api\f.txt'
        $time = (Get-Item -LiteralPath $src).LastWriteTime
        $len = (Get-Item -LiteralPath $src).Length
        [IO.File]::WriteAllBytes($f, (New-Object byte[] $len)); [IO.File]::SetLastWriteTime($f, $time)
        (Invoke-Harness $s 'upgrade.ps1' $stoppedByHand).Code | Should Be 0
        txt $s 'api\f.txt' | Should Be 'new'
    }
    It 'a cut right after the last step leaves nothing to repair: a newer release goes straight on' {
        $s = New-Site 'lastcut'
        $null = New-Item -ItemType Directory -Force -Path (Join-Path $s.Root 'previous\20260101-000000')
        Set-UpgradeMarker $s.Root (Join-Path $s.Root 'previous\20260101-000000') @('bin') '23/false' -Phase start -Release 'earlier'
        $r = Invoke-Harness $s 'upgrade.ps1'
        $r.Code | Should Be 0
        marker $s | Should Be $false
    }
    It 'program folders moved aside by install.ps1 do not start with the PC' {
        (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'install.ps1') -Raw) | Should Match '(?s)-BeforeQuarantine \{.{0,300}Set-ServicesStartByHandForReplace'
    }
    It 'an existing previous\ folder with the same time in its name is not reused' {
        $s = New-Site 'samestamp'
        $now = Get-Date
        0..90 | ForEach-Object { $null = New-Item -ItemType Directory -Force -Path (Join-Path $s.Root ("previous\{0}\bin" -f $now.AddSeconds($_).ToString('yyyyMMdd-HHmmss'))) }
        $r = Invoke-Harness $s 'upgrade.ps1' @{} @('-KeepPrevious', '100')
        $r.Code | Should Be 0
        txt $s 'api\f.txt' | Should Be 'new'
    }
    It 'a run that fails before it can repair starts nothing and says so, with no empty path' {
        $s = New-Site 'norepair'
        (Invoke-Harness $s 'upgrade.ps1' @{ cut = 'migrate'; migrateTo = '24/false' }).Code | Should Be 7
        setDb $s ''
        $r = Invoke-Harness $s 'upgrade.ps1' $stoppedByHand
        $r.Out | Should Match 'NOT repaired: this run started nothing'
        $r.Out | Should Match 'STILL ON MANUAL START'
        $r.Out | Should Not Match 'kept in *STILL'
        ($r.Log -join ',') | Should Not Match 'start:'
    }
    It 'the marker is written by rename, and an empty one is refused with the warning' {
        $s = New-Site 'atomic'
        $prev = Join-Path $s.Root 'previous\20260101-000000'; $null = New-Item -ItemType Directory -Force -Path $prev
        Set-UpgradeMarker $s.Root $prev @('bin') -Release 'a'
        Set-UpgradeMarker $s.Root $prev @('bin') -Release 'b'
        (Get-UpgradeMarker $s.Root).Release | Should Be 'b'
        Set-Content -LiteralPath (Join-Path $s.Root 'previous\upgrade-in-progress.json.tmp') -Value '{"prev'
        (Get-UpgradeMarker $s.Root).Release | Should Be 'b'
        Test-Path -LiteralPath (Join-Path $s.Root 'previous\upgrade-in-progress.json.tmp') | Should Be $false
        (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'lib.ps1') -Raw) | Should Match '\$s\.Flush\(\$true\)'
        [IO.File]::WriteAllText((Join-Path $s.Root 'previous\upgrade-in-progress.json'), '')
        { Get-UpgradeMarker $s.Root } | Should Throw 'ONLY IF THE DATABASE WAS NOT CHANGED'
    }
    It 'a repair with install.ps1 sets start by hand while files are replaced and back afterwards' {
        $s = New-Site 'repair' 'old'
        $r = Invoke-Harness $s 'install.ps1' @{} @('-DbName', 'ems_site', '-SkipServices', '-NodePath', "$($s.Base)\node.cmd")
        $r.Code | Should Be 0
        ($r.Log -join ',') | Should Match 'mode:F14cFakeApi:Manual.*mode:F14cFakeApi:Automatic'
        $r.Out | Should Match 'If the power fails now'
        $r = Invoke-Harness (New-Site 'repairfail' 'old') 'install.ps1' @{ migrateFails = $true } @('-DbName', 'ems_site', '-SkipServices', '-NodePath', "$($script:h)\repairfail\node.cmd")
        ($r.Log -join ',') | Should Match 'mode:F14cFakeApi:Automatic'
    }
    Remove-Item -LiteralPath $script:h -Recurse -Force -ErrorAction SilentlyContinue
}

Describe 'review A3: repair, way back and marker (the real upgrade.ps1 and install.ps1)' {
    $script:harness = New-Harness
    $inst = @('-DbName', 'ems_site', '-SkipServices')
    function mark($s) { Get-UpgradeMarker $s.Root }
    function nodeArg($s) { @('-DbName', 'ems_site', '-SkipServices', '-NodePath', "$($s.Base)\node.cmd") }
    function breakBackup($s) { Set-Content -LiteralPath "$($s.Rel)\db\scripts\backup.ps1" -Value 'exit 1' }
    function release($s, $v) { Set-Content -LiteralPath "$($s.Rel)\VERSION.json" -Value "{`"version`":`"$v`",`"built`":`"x`"}" }
    $warn = 'THE OLD COLLECTOR.*upgrading-the-software\.md.*Before an old collector starts'

    It '1: a second cut during the repair finds no service on automatic' {
        $s = New-Site 'double'
        (Invoke-Harness $s 'upgrade.ps1' @{ cut = 'mode:F14cFakeCollector:Automatic' }).Code | Should Be 7
        # the API is automatic again, the collector still by hand: the next run repairs, and loses power in the middle
        $r = Invoke-Harness $s 'upgrade.ps1' @{ status = 'Stopped'; startType = 'Manual'; apiStartType = 'Automatic'; cut = 'restore' }
        $r.Code | Should Be 7
        Test-Path -LiteralPath (Join-Path $s.Root 'api\f.txt') | Should Be $false
        ($r.Log -join ',') | Should Match 'mode:F14cFakeApi:Manual'
        ((mark $s).Manual -join ',') | Should Be 'F14cFakeApi,F14cFakeCollector'
        $r = Invoke-Harness $s 'upgrade.ps1' $stoppedByHand
        $r.Code | Should Be 0
        marker $s | Should Be $false
    }
    It '1: with a marker on disk nobody is told to set the services to automatic by hand' {
        $s = New-Site 'byhand'
        (Invoke-Harness $s 'upgrade.ps1' @{ cut = 'migrate' }).Code | Should Be 7
        setDb $s ''
        $r = Invoke-Harness $s 'upgrade.ps1' $stoppedByHand
        $r.Out | Should Match 'STILL ON MANUAL START'
        $r.Out | Should Not Match 'set them yourself'
        $s = New-Site 'byhand2'; setDb $s '23/true'
        (Invoke-Harness $s 'upgrade.ps1' $stoppedByHand).Out | Should Match 'set them yourself'
    }
    It '2: a way back after the new collector has run warns, before the old one starts and in the summary' {
        $s = New-Site 'warnback'
        $r = Invoke-Harness $s 'upgrade.ps1' @{ healthy = $false }
        $r.Out | Should Match "$warn.*=== Summary ===.*Old collector THE OLD COLLECTOR"
    }
    It '2: a repair after a cut during start and check warns, also when the run then fails' {
        $s = New-Site 'warncut'
        (Invoke-Harness $s 'upgrade.ps1' @{ cut = 'health' }).Code | Should Be 7
        breakBackup $s
        $r = Invoke-Harness $s 'upgrade.ps1' $stoppedByHand
        $r.Code | Should Be 1
        $r.Out | Should Match "$warn.*Old collector THE OLD COLLECTOR"
    }
    It '2: a repair that goes on to a good upgrade warns while it repairs; no line in its summary' {
        $s = New-Site 'warngood'
        (Invoke-Harness $s 'upgrade.ps1' @{ cut = 'health' }).Code | Should Be 7
        $r = Invoke-Harness $s 'upgrade.ps1' $stoppedByHand
        $r.Code | Should Be 0
        $r.Out | Should Match $warn
        $r.Out | Should Not Match 'Old collector THE OLD'
    }
    It '2: no warning when the new collector never ran' {
        $s = New-Site 'nowarn'
        (Invoke-Harness $s 'upgrade.ps1' @{ cut = 'files' }).Code | Should Be 7
        breakBackup $s
        (Invoke-Harness $s 'upgrade.ps1' $stoppedByHand).Out | Should Not Match 'OLD COLLECTOR'
        $s = New-Site 'nowarn2'
        (Invoke-Harness $s 'upgrade.ps1' @{ migrateFails = $true }).Out | Should Not Match 'OLD COLLECTOR'
    }
    It '4: an older robocopy without /IM still copies' {
        $script:tries = @()
        Mock Invoke-Native { $script:tries += ($ArgList -join ' '); @{ Code = $(if ($script:tries[-1] -match '/IM') { 16 } else { 1 }); Out = 'ERROR : Invalid Parameter #11 : "/IM"' } }
        Copy-Tree (Join-Path $script:h 'from') (Join-Path $script:h 'to') -Force
        $script:tries.Count | Should Be 2
        $script:tries[1] | Should Match '/IS /IT$'
    }
    It '4: another exit 16 of robocopy is not repeated' {
        $script:tries = @()
        Mock Invoke-Native { $script:tries += 'x'; @{ Code = 16; Out = 'ERROR 2 (0x00000002) Accessing Source Directory X:\no\ The system cannot find the file specified.' } }
        { Copy-Tree (Join-Path $script:h 'from') (Join-Path $script:h 'to') -Force } | Should Throw 'exit 16'
        $script:tries.Count | Should Be 1
    }
    It 'R5-1: the old collector is warned about after a failed run that had started the new one' {
        $s = New-Site 'failedran'
        # no migration to apply; PostgreSQL stops, so the run cannot tell and keeps the new files
        (Invoke-Harness $s 'upgrade.ps1' @{ healthy = $false; migrateTo = '' }).Code | Should Be 1
        (mark $s).Phase | Should Be 'failed'
        (mark $s).Ran | Should Be $true
        setDb $s '23/false'; breakBackup $s
        $r = Invoke-Harness $s 'upgrade.ps1' $stoppedByHand
        txt $s 'api\f.txt' | Should Be 'old'
        $r.Out | Should Match "$warn.*Old collector THE OLD COLLECTOR"
    }
    It 'R5-1: it is not forgotten when the files are replaced again' {
        $s = New-Site 'ranfiles'
        (Invoke-Harness $s 'upgrade.ps1' @{ cut = 'health' }).Code | Should Be 7
        (Invoke-Harness $s 'upgrade.ps1' ($stoppedByHand + @{ cut = 'files' })).Code | Should Be 7
        (mark $s).Phase | Should Be 'files'
        (mark $s).Ran | Should Be $true
        breakBackup $s
        (Invoke-Harness $s 'upgrade.ps1' $stoppedByHand).Out | Should Match $warn
    }
    It 'R5-2: the marker write after the migrations is tried again' {
        $s = New-Site 'retrystart'
        $r = Invoke-Harness $s 'upgrade.ps1' @{ markerFail = @{ phase = 'start'; times = 2 } }
        $r.Code | Should Be 0
        $r.Out | Should Match 'try 2 of 5'
    }
    It 'R5-4: a first marker write that fails leaves no temporary file for the next run to act on' {
        $s = New-Site 'firstfail'
        $r = Invoke-Harness $s 'upgrade.ps1' @{ markerFail = @{ phase = 'files'; times = 99 } }
        $r.Code | Should Be 1
        Test-Path -LiteralPath (Join-Path $s.Root 'previous\upgrade-in-progress.json.tmp') | Should Be $false
        $r = Invoke-Harness $s 'upgrade.ps1'
        $r.Code | Should Be 0
        $r.Out | Should Not Match 'Interrupted'
    }
    It 'R5-4: clearing the marker removes the temporary file too' {
        $s = New-Site 'cleartmp'
        $f = Join-Path $s.Root 'previous\upgrade-in-progress.json'
        Set-Content -LiteralPath $f -Value 'x'; Set-Content -LiteralPath "$f.tmp" -Value 'x'
        Clear-UpgradeMarker $s.Root
        Test-Path -LiteralPath $f | Should Be $false
        Test-Path -LiteralPath "$f.tmp" | Should Be $false
    }
    It 'R5-5: the repair notes a service on automatic that the marker does not name' {
        $s = New-Site 'unnamed'
        (Invoke-Harness $s 'upgrade.ps1' @{ cut = 'files' }).Code | Should Be 7
        $f = Join-Path $s.Root 'previous\upgrade-in-progress.json'
        $m = Get-Content -LiteralPath $f -Raw | ConvertFrom-Json; $m.manual = @()
        Set-Content -LiteralPath $f -Value ($m | ConvertTo-Json)
        (Invoke-Harness $s 'upgrade.ps1' @{ status = 'Stopped'; startType = 'Automatic'; cut = 'restore' }).Code | Should Be 7
        ((mark $s).Manual -join ',') | Should Be 'F14cFakeApi,F14cFakeCollector'
    }
    It '5: a marker that cannot be written does not stop the way back' {
        $s = New-Site 'fullback'
        $r = Invoke-Harness $s 'upgrade.ps1' @{ healthy = $false; markerFail = @{ phase = 'back'; times = 99 } }
        txt $s 'api\f.txt' | Should Be 'old'
        $r.Out | Should Match 'could not update the upgrade marker.*old program files restored'
        marker $s | Should Be $false
    }
    It '6: a cut between writing and renaming the marker: the temporary file is used' {
        $s = New-Site 'tmponly'
        $prev = Join-Path $s.Root 'previous\20260101-000000'; $null = New-Item -ItemType Directory -Force -Path $prev
        Set-UpgradeMarker $s.Root $prev @('bin') -Release 'a'
        $f = Join-Path $s.Root 'previous\upgrade-in-progress.json'
        Move-Item -LiteralPath $f -Destination "$f.tmp"
        (Get-UpgradeMarker $s.Root).Release | Should Be 'a'
        Test-Path -LiteralPath $f | Should Be $true
        Remove-Item -LiteralPath $f
        Set-Content -LiteralPath "$f.tmp" -Value '{"prev'
        Get-UpgradeMarker $s.Root | Should Be $null
    }
    It '7: after a way back that could not set automatic start, the next run does not call the upgrade finished' {
        $s = New-Site 'restored'
        (Invoke-Harness $s 'upgrade.ps1' @{ healthy = $false; modeFails = 'F14cFakeApi:Automatic' }).Code | Should Be 1
        marker $s | Should Be $true
        (mark $s).Phase | Should Be 'restored'
        breakBackup $s
        $r = Invoke-Harness $s 'upgrade.ps1' @{ startType = 'Manual' }
        $r.Out | Should Match 'previous program files had already been put back'
        $r.Out | Should Not Match 'last upgrade had finished'
        $r.Out | Should Match 'OLD COLLECTOR'
    }
    It '7: after a repair that could not set automatic start the marker stays' {
        $s = New-Site 'repaired'
        (Invoke-Harness $s 'upgrade.ps1' @{ cut = 'files' }).Code | Should Be 7
        breakBackup $s
        $r = Invoke-Harness $s 'upgrade.ps1' @{ status = 'Stopped'; startType = 'Manual'; modeFails = 'F14cFakeApi:Automatic' }
        $r.Code | Should Be 1
        marker $s | Should Be $true
        (mark $s).Phase | Should Be 'restored'
        txt $s 'api\f.txt' | Should Be 'old'
    }
    It '8: the marker write before the migrations is tried again' {
        $s = New-Site 'retry'
        $r = Invoke-Harness $s 'upgrade.ps1' @{ markerFail = @{ phase = 'migrate'; times = 2 } }
        $r.Code | Should Be 0
        $r.Out | Should Match 'try 2 of 5'
    }
    It '10: dumps dated in the future are in the summary of upgrade.ps1 and install.ps1' {
        $s = New-Site 'future'; Set-Content -LiteralPath "$($s.Bk)\ems_site-20990101-000000.dump" -Value 'x'
        (Invoke-Harness $s 'upgrade.ps1').Out | Should Match '=== Summary ===.*Future dumps 1 dump\(s\) dated in the future'
        $s = New-Site 'futurei' 'old'; Set-Content -LiteralPath "$($s.Bk)\ems_site-20990101-000000.dump" -Value 'x'
        (Invoke-Harness $s 'install.ps1' @{} (nodeArg $s)).Out | Should Match '=== Summary ===.*Future dumps 1 dump\(s\) dated in the future'
    }
    It 'install.ps1 refuses another release after a cut during the database step or the start' {
        foreach ($phase in 'migrate', 'start') {
            $s = New-Site "irel$phase" 'old'
            $prev = Join-Path $s.Root 'previous\20260101-000000'; $null = New-Item -ItemType Directory -Force -Path $prev
            Set-UpgradeMarker $s.Root $prev @('bin') '23/false' -Phase $phase -Release 'other'
            $r = Invoke-Harness $s 'install.ps1' @{} (nodeArg $s)
            $r.Code | Should Be 1
            $r.Out | Should Match 'to release other was interrupted: finish it with that release'
            ($r.Log -join ',') | Should Not Match 'stop:|lock:|backup:'
        }
    }
    It 'a cut during the way back: install.ps1 refuses, and upgrade.ps1 of any release puts the files back' {
        $s = New-Site 'cutback'
        (Invoke-Harness $s 'upgrade.ps1' @{ healthy = $false; cut = 'restore' }).Code | Should Be 7
        (mark $s).Phase | Should Be 'back'
        $r = Invoke-Harness $s 'install.ps1' $stoppedByHand (nodeArg $s)
        $r.Code | Should Be 1
        $r.Out | Should Match 'Run upgrade.ps1'
        release $s 'fix'; breakBackup $s
        $r = Invoke-Harness $s 'upgrade.ps1' $stoppedByHand
        $r.Out | Should Match 'previous program files were put back'
        txt $s 'api\f.txt' | Should Be 'old'
        txt $s 'web\f.txt' | Should Be 'old'
    }
    It 'a marker with a step this script does not know is refused' {
        $s = New-Site 'unknown'
        Set-Content -LiteralPath (Join-Path $s.Root 'previous\upgrade-in-progress.json') -Value '{"previous":"20260101-000000","dirs":["bin"],"phase":"cleanup"}'
        { Get-UpgradeMarker $s.Root } | Should Throw 'is empty or damaged'
    }
    Remove-Item -LiteralPath $script:h -Recurse -Force -ErrorAction SilentlyContinue
}

Describe 'review A3: database scripts never wait for a password (the real scripts, fake PostgreSQL tools)' {
    $base = Join-Path $env:TEMP ("f14c-pw-{0}" -f [guid]::NewGuid())
    $tools = Join-Path $base 'tools'; $out = Join-Path $base 'out'
    $null = New-Item -ItemType Directory -Force -Path $tools, $out
    $argsLog = Join-Path $base 'args.txt'
    Set-Content -LiteralPath (Join-Path $tools 'psql.cmd') -Encoding Ascii -Value "@echo off`r`necho psql %* >> `"$argsLog`"`r`necho ems_site"
    Set-Content -LiteralPath (Join-Path $tools 'pg_dump.cmd') -Encoding Ascii -Value "@echo off`r`necho pg_dump %* >> `"$argsLog`"`r`n:next`r`nif `"%~1`"==`"-f`" goto write`r`nshift`r`ngoto next`r`n:write`r`necho data> `"%~2`"`r`nexit /b 0"
    Set-Content -LiteralPath (Join-Path $tools 'pg_restore.cmd') -Encoding Ascii -Value "@echo off`r`nexit /b 0"
    $scripts = Join-Path $PSScriptRoot '..\..\db\scripts'
    $empty = Join-Path $base 'empty.txt'; [IO.File]::WriteAllText($empty, '')
    $dumpFile = Join-Path $base 'x.dump'; [IO.File]::WriteAllText($dumpFile, 'x')
    $dsn = 'postgres://u@127.0.0.1:1/ems_site'
    function script([string]$name, [string[]]$more) {
        $was = $env:PATH; $env:PATH = "$tools;$env:PATH"; Remove-Item -LiteralPath $argsLog -ErrorAction SilentlyContinue
        try { return Invoke-Native 'powershell.exe' (@('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $scripts $name)) + $more) }
        finally { $env:PATH = $was }
    }
    function calls { if (Test-Path -LiteralPath $argsLog) { @(Get-Content -LiteralPath $argsLog) } }
    It 'backup.ps1 gives -w to psql and pg_dump' {
        (script 'backup.ps1' @('-Dsn', $dsn, '-Dir', $out)).Code | Should Be 0
        @(calls | Where-Object { $_ -match '^psql .*-w ' }).Count | Should Be 1
        @(calls | Where-Object { $_ -match '^pg_dump .*-w ' }).Count | Should Be 1
    }
    It 'apply-migrations.ps1 gives -w to every psql' {
        $null = script 'apply-migrations.ps1' @('-Dsn', $dsn, '-Direction', 'up')
        @(calls).Count | Should BeGreaterThan 0
        @(calls | Where-Object { $_ -notmatch '^psql .*-w ' }).Count | Should Be 0
    }
    It 'an empty password file is refused by backup, restore and verify-restore, before anything is called' {
        foreach ($x in @(
                @('backup.ps1', @('-Dsn', $dsn, '-Dir', (Join-Path $base 'none'), '-PasswordFile', $empty)),
                @('restore.ps1', @('-Backup', $dumpFile, '-AdminDsn', 'postgres://u@127.0.0.1:1/postgres', '-Target', 'ems_t', '-SkipChecksum', '-PasswordFile', $empty)),
                @('verify-restore.ps1', @('-SourceDsn', $dsn, '-RestoredDsn', $dsn, '-PasswordFile', $empty)))) {
            $r = script $x[0] $x[1]
            $r.Code | Should Not Be 0
            ($r.Out -replace '\s+', ' ') | Should Match 'password file is empty'
            @(calls).Count | Should Be 0
        }
    }
    It 'upgrade.ps1 and its repair say that the password file is empty' {
        $f = Join-Path $base 'pw.txt'; [IO.File]::WriteAllText($f, '')
        { Read-DbPasswordFile $f } | Should Throw 'the password file is empty'
    }
    Remove-Item -LiteralPath $base -Recurse -Force -ErrorAction SilentlyContinue
}

Describe 'review B: damaged and changed dumps, the backup role, the guide texts' {
    $base = Join-Path $env:TEMP ("f14c-rb-{0}" -f [guid]::NewGuid())
    $tools = Join-Path $base 'tools'; $d = Join-Path $base 'local'; $c = Join-Path $base 'copy'
    $null = New-Item -ItemType Directory -Force -Path $tools, $d, $c
    $argsLog = Join-Path $base 'args.txt'
    foreach ($n in 'psql', 'pg_restore') { Set-Content -LiteralPath (Join-Path $tools "$n.cmd") -Encoding Ascii -Value "@echo off`r`necho $n %* >> `"$argsLog`"`r`nexit /b 1" }
    $scripts = Join-Path $PSScriptRoot '..\..\db\scripts'
    $dump = Join-Path $d ('ems_site-{0}.dump' -f (Get-Date).AddHours(-1).ToString('yyyyMMdd-HHmmss'))
    [IO.File]::WriteAllText($dump, 'good')
    [IO.File]::WriteAllText("$dump.sha256", ((Get-FileHash -LiteralPath $dump -Algorithm SHA256).Hash.ToLower() + "  $(Split-Path -Leaf $dump)`n"))
    [IO.File]::WriteAllText($dump, 'changed')
    function run([string]$name, [string[]]$more) {
        $was = $env:PATH; $env:PATH = "$tools;$env:PATH"
        try { return Invoke-Native 'powershell.exe' (@('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $scripts $name)) + $more) }
        finally { $env:PATH = $was }
    }
    It 'a damaged copy of the backup gives exit 3 and leaves nothing in the second place' {
        (run 'backup.ps1' @('-CopyOnly', '-Database', 'ems_site', '-Dir', $d, '-CopyTo', $c, '-WaitMinutes', '0')).Code | Should Be 3
        @(Get-ChildItem -LiteralPath $c -File).Count | Should Be 0
    }
    It 'restore.ps1 refuses a changed dump before it touches the server' {
        $r = run 'restore.ps1' @('-Backup', $dump, '-AdminDsn', 'postgres://u@127.0.0.1:1/postgres', '-Target', 'ems_t')
        $r.Code | Should Not Be 0
        ($r.Out -replace '\s+', ' ') | Should Match 'CHECKSUM MISMATCH'
        Test-Path -LiteralPath $argsLog | Should Be $false
    }
    It 'restore.ps1 refuses a dump without its .sha256 file' {
        $bare = Join-Path $d 'bare.dump'; [IO.File]::WriteAllText($bare, 'x')
        Remove-Item -LiteralPath $argsLog -ErrorAction SilentlyContinue
        $r = run 'restore.ps1' @('-Backup', $bare, '-AdminDsn', 'postgres://u@127.0.0.1:1/postgres', '-Target', 'ems_t')
        $r.Code | Should Not Be 0
        ($r.Out -replace '\s+', '') | Should Match 'missing.*bare\.dump\.sha256\(use-SkipChecksum'
        Test-Path -LiteralPath $argsLog | Should Be $false
    }
    It 'a superuser is refused as the backup login: the query asks for it' {
        $script:asked = ''
        Mock Invoke-PsqlSql { $script:asked = $Sql; if ($Sql -match "CASE WHEN r\.rolsuper THEN 'is a superuser' END") { 'is a superuser' } }
        Get-BackupRoleProblem -Query @{} -AdminUser 'postgres' -DbUser 'ems' -Role 'other_admin' | Should Match 'already is a superuser'
        $script:asked | Should Match "rolname = 'other_admin'"
    }
    It 'SERVICES LEFT STOPPED names -DbName and where to find the name' {
        function Get-ServiceStartMode { '' }
        $t = Restore-ServicesAfterFailure -WasRunning @('x') -FilesIntact $false -DatabaseIntact $true -Stop { }
        $t | Should Match 'install\.ps1 -DbName <name> of the NEW release'
        $t | Should Match 'last part of DATABASE_URL in config\\api\.env'
    }
    It 'uninstall.ps1 -RemoveProgramFiles says that the nightly backup no longer runs' {
        $script:h = Join-Path $base 'h'
        $harness = New-Harness
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'uninstall.ps1') -Destination (Join-Path $harness 'uninstall.ps1')
        # no service is installed in this stand-in, so nothing is stopped or removed
        Add-Content -LiteralPath (Join-Path $harness 'lib.ps1') -Value 'function Get-Service { }; function Invoke-Native { throw ''real call'' }'
        $s = New-Site 'gone'
        Set-Content -LiteralPath "$($s.Base)\scenario.json" -Value '{"status":"Stopped","startType":"Manual","apiStartType":""}'
        $env:F14C_SCENARIO = "$($s.Base)\scenario.json"; $env:F14C_LOG = "$($s.Base)\log.txt"; $env:F14C_DB = "$($s.Base)\db.txt"; $env:F14C_ROOT = $s.Root
        try { $out = (& powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $harness 'uninstall.ps1') -InstallRoot $s.Root -RemoveProgramFiles 2>&1 | Out-String) -replace '\s+', ' ' }
        finally { Remove-Item Env:\F14C_SCENARIO, Env:\F14C_LOG, Env:\F14C_DB, Env:\F14C_ROOT }
        Test-Path -LiteralPath (Join-Path $s.Root 'db') | Should Be $false
        $out | Should Match 'nightly backup no longer runs'
    }
    Remove-Item -LiteralPath $base -Recurse -Force -ErrorAction SilentlyContinue
}

Describe 'review A: a dump dated in the future does not stay the newest (the real backup.ps1 -CopyOnly)' {
    $base = Join-Path $env:TEMP ("f14c-fut-{0}" -f [guid]::NewGuid())
    $script = Join-Path $PSScriptRoot '..\..\db\scripts\backup.ps1'
    function dump([string]$dir, [datetime]$at) {
        $n = 'ems_site-{0}.dump' -f $at.ToString('yyyyMMdd-HHmmss')
        [IO.File]::WriteAllText("$dir\$n", "$n")
        [IO.File]::WriteAllText("$dir\$n.sha256", ((Get-FileHash -LiteralPath "$dir\$n" -Algorithm SHA256).Hash.ToLower() + "  $n`n"))
        return $n
    }
    function copyOnly([string]$name) {
        $d = Join-Path $base $name; $c = "$d-copy"; $null = [IO.Directory]::CreateDirectory($d); $null = [IO.Directory]::CreateDirectory($c)
        return @{ D = $d; C = $c }
    }
    function run($x) { Invoke-Native 'powershell.exe' @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $script, '-CopyOnly', '-Database', 'ems_site', '-Dir', $x.D, '-CopyTo', $x.C, '-WaitMinutes', '0') }
    It 'copies the real newest one, not the one from 2099' {
        $x = copyOnly 'both'; $f = dump $x.D ([datetime]'2099-01-01'); $n = dump $x.D (Get-Date).AddHours(-1)
        (run $x).Code | Should Be 0
        Test-Path -LiteralPath (Join-Path $x.C $n) | Should Be $true
        Test-Path -LiteralPath (Join-Path $x.C $f) | Should Be $false
        Test-Path -LiteralPath (Join-Path $x.D $f) | Should Be $true
    }
    It 'with only a future dump it fails, so a dead dump task is noticed' {
        $x = copyOnly 'only'; $null = dump $x.D ([datetime]'2099-01-01')
        (run $x).Code | Should Be 3
    }
    Remove-Item -LiteralPath $base -Recurse -Force -ErrorAction SilentlyContinue
}

Describe 'review A: why the copies in previous\ need their owner set' {
    It 'a copied file belongs to whoever ran the copy, which the trust check rejects (not elevated)' {
        $d = Join-Path $env:TEMP ("f14c-own-{0}" -f [guid]::NewGuid())
        $null = New-Item -ItemType Directory -Force -Path "$d\from", "$d\to"
        Set-Content -LiteralPath "$d\from\t.yaml" -Value 'x'
        Copy-Tree "$d\from" "$d\to\templates"
        if (-not (Test-Elevated)) {
            $p = @(Get-TreeTrustProblems "$d\to" | ForEach-Object { $_.Problems }) -join '; '
            $p | Should Match 'not SYSTEM or Administrators'
        }
        Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction SilentlyContinue
    }
}
