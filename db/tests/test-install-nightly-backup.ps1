<#
.SYNOPSIS
  CI/local check (no database, no task registered): install-nightly-backup.ps1 -WhatIf must build task arguments
  that Windows parses back to the exact paths, including paths that end in a backslash, and must reject a DSN with a password.
#>
$ErrorActionPreference = 'Stop'
Add-Type -Namespace Win32 -Name Cmd -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("shell32.dll", SetLastError = true)]
public static extern System.IntPtr CommandLineToArgvW([System.Runtime.InteropServices.MarshalAs(System.Runtime.InteropServices.UnmanagedType.LPWStr)] string cmd, out int argc);
'@
function Split-Args([string]$cmd) {
    $n = 0; $p = [Win32.Cmd]::CommandLineToArgvW("prog $cmd", [ref]$n)
    1..($n - 1) | ForEach-Object { [System.Runtime.InteropServices.Marshal]::PtrToStringUni([System.Runtime.InteropServices.Marshal]::ReadIntPtr($p, $_ * [IntPtr]::Size)) }
}
$install = Join-Path $PSScriptRoot '..\scripts\install-nightly-backup.ps1'
$pw = Join-Path ([IO.Path]::GetTempPath()) ('pw-' + [guid]::NewGuid().ToString('N') + '.txt'); Set-Content $pw 'x'
$fail = $false
try {
    $cases = @(
        @{ Dir = 'D:\'; CopyTo = '\\nas\ems-backup\'; },
        @{ Dir = 'D:\Backups\ems'; CopyTo = 'E:\'; },
        @{ Dir = 'D:\Back ups\ems\'; CopyTo = '' })
    foreach ($c in $cases) {
        $splat = @{ Dsn = 'postgres://postgres@127.0.0.1:5432/ems_dev'; Dir = $c.Dir; PasswordFile = $pw; WhatIf = $true }
        if ($c.CopyTo) { $splat.CopyTo = $c.CopyTo }
        $out = (& $install @splat *>&1 | ForEach-Object { "$_" }) -join "`n"
        $line = ($out -split "`n") | Where-Object { $_ -like 'Command   : powershell.exe *' } | Select-Object -First 1
        if (-not $line) { Write-Host "FAIL: no Command line for $($c.Dir)"; $fail = $true; continue }
        $args = @(Split-Args ($line -replace '^Command   : powershell.exe ', ''))
        $dir = $args[[array]::IndexOf($args, '-Dir') + 1]
        $okDir = $dir -ceq $c.Dir
        $okCopy = (-not $c.CopyTo) -or (($args[[array]::IndexOf($args, '-CopyTo') + 1]) -ceq $c.CopyTo)
        $okPw = ($args[[array]::IndexOf($args, '-PasswordFile') + 1]) -ceq $pw
        if ($okDir -and $okCopy -and $okPw) { Write-Host "PASS: arguments round-trip for Dir='$($c.Dir)' CopyTo='$($c.CopyTo)'" } else { Write-Host "FAIL: Dir='$($c.Dir)' parsed as '$dir'"; $fail = $true }
    }
    foreach ($bad in @('postgres://u:p@h/db', 'postgres://u@h/db?sslmode=disable&Password=abc', 'postgres://u@h/db?password=abc')) {
        $threw = $false
        try { & $install -Dsn $bad -Dir D:\x -PasswordFile $pw -WhatIf *>&1 | Out-Null } catch { $threw = $true }
        if ($threw) { Write-Host "PASS: rejected DSN with a password ($($bad -replace 'abc|:p@', '***'))" } else { Write-Host "FAIL: accepted $bad"; $fail = $true }
    }
} finally { Remove-Item -Force $pw -ErrorAction SilentlyContinue }
if ($fail) { throw 'install-nightly-backup checks failed' }
Write-Host 'all checks passed'
