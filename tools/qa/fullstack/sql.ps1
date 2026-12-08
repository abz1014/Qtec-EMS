<#
.SYNOPSIS
  Read-only psql against the current pass DB (ems_x3q_p<N>), which it asserts. For the tester's checks/*.sql.
.DESCRIPTION
  sql.ps1 <file.sql> [-Pass <N>] [-Csv]
  sql.ps1 -Query "SELECT ..." [-Pass <N>] [-Csv]
  Connects only as the x3q_ro role (NOSUPERUSER, pg_read_all_data, read-only by default, no CREATE rights), with the
  password from ro.pw in the state folder. A session cannot write even if the SQL turns the read-only setting off.
  Files containing psql meta-commands that change connection, run shell commands, redirect output, or copy data are
  rejected. The pass defaults to the one in run.json. Any other database, including ems_demo, is refused.
#>
param(
    [Parameter(Position = 0)][string]$File,
    [string]$Query,
    [ValidateRange(0, 99)][int]$Pass = -1,
    [switch]$Csv
)
. "$PSScriptRoot\common.ps1"
Set-ToolPath
$envSaved = Save-Env
try {
    if ((-not $File) -and (-not $Query)) { throw 'give a .sql file or -Query' }
    if ($File -and $Query) { throw 'give either a file or -Query, not both' }
    $meta = '^\s*\\(c|connect|!|o|g|gx|gset|gexec|copy|i|ir|include|w|lo_import|lo_export)(\b|\s|$|;)'
    if ($Query -and $Query -match '^\s*\\') { throw 'psql meta-commands are not allowed in -Query' }
    if ($Pass -lt 0) {
        $run = Get-RunInfo
        if (-not $run) { throw "no -Pass given and no $($script:RunFile); run up.ps1 -Pass <N> first" }
        $Pass = [int]$run.pass
    }
    $db = Get-DbName $Pass
    if ($db -notmatch '^ems_x3q_p\d+$') { throw "refusing database $db" }
    $extra = @()
    if ($Csv) { $extra += '--csv' }
    if ($File) {
        if (-not (Test-Path -LiteralPath $File)) { throw "file not found: $File" }
        $bad = @(Get-Content -LiteralPath $File | Where-Object { $_ -match $meta })
        if ($bad.Count -gt 0) { throw "refusing $File : it contains a psql meta-command line ($($bad[0].Trim()))" }
        $extra += @('-f', (Resolve-Path -LiteralPath $File).Path)
    } else {
        $extra += @('-c', $Query)
    }
    $pwf = Join-Path $script:X3q 'ro.pw'
    if (-not (Test-Path -LiteralPath $pwf)) { throw "no $pwf; run up.ps1 -Pass <N> first (down.ps1 removes it)" }
    $env:PGPASSWORD = ((Get-Content -LiteralPath $pwf -TotalCount 1) -as [string]).Trim()
    $cur = ((Invoke-Psql -Db $db -User $script:RoUser -Extra @('-At', '-c', 'SELECT current_database()') | Out-String)).Trim()
    if ($cur -ne $db) { throw "connected to '$cur', expected '$db'" }
    Invoke-Psql -Db $db -User $script:RoUser -Extra $extra -ReadOnly
} finally {
    Restore-Env $envSaved
}
