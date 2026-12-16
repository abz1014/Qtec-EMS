# Pester tests for tools\install\lib.ps1 (Pester 3.x syntax, also valid in Pester 4/5 for these assertions).
# Run: Invoke-Pester tools\install   (no elevation needed; only temp folders are touched)
. (Join-Path $PSScriptRoot 'lib.ps1')
$WhatIfPreference = $false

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

Describe 'folders are created locked' {
    $base = Join-Path $env:TEMP ("d1-lock-{0}" -f [guid]::NewGuid())
    $null = New-Item -ItemType Directory -Force -Path $base
    It 'a Private folder has a protected ACL without Users or Everyone' {
        $p = Join-Path $base 'priv'
        New-LockedFolder -Path $p -Mode Private -SkipOwner
        Test-AclPrivate $p | Should Be $true
        @(Get-FolderTrustProblems $p | Where-Object { $_ -notlike 'owner*' }).Count | Should Be 0
    }
    It 'a Program folder lets Users read but not write' {
        $p = Join-Path $base 'prog'
        New-LockedFolder -Path $p -Mode Program -SkipOwner
        Test-AclPrivate $p | Should Be $false
        @(Get-FolderTrustProblems $p | Where-Object { $_ -notlike 'owner*' }).Count | Should Be 0
    }
    It 'Initialize-InstallLayout under -WhatIf creates nothing' {
        $root = Join-Path $base 'root'
        $WhatIfPreference = $true
        try { Initialize-InstallLayout $root -SkipOwner } finally { $WhatIfPreference = $false }
        Test-Path $root | Should Be $false
    }
    It 'Initialize-InstallLayout refuses an existing folder that someone else owns' {
        $root = Join-Path $base 'taken'
        $null = New-Item -ItemType Directory -Path $root
        Mock Get-FolderTrustProblems { @('owner is S-1-5-21-1-2-3-1001, not SYSTEM or Administrators') }
        { Initialize-InstallLayout $root -SkipOwner } | Should Throw 'refusing to use'
    }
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
