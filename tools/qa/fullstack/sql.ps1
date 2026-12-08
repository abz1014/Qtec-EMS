<#
.SYNOPSIS
  Read-only psql against the current pass DB (ems_x3q_p<N>), which it asserts. For the tester's checks/*.sql.
.DESCRIPTION
  sql.ps1 <file.sql> [-Pass <N>] [-Csv]
  sql.ps1 -Query "SELECT ..." [-Pass <N>] [-Csv]
  The session is read-only (default_transaction_read_only=on), so a file that writes fails. The pass defaults to the one
  in .x3q\run.json. Any other database, including ems_demo, is refused. The password is read from the TESTDB.md file
  into this process only.
#>
param(
    [Parameter(Position = 0)][string]$File,
    [string]$Query,
    [ValidateRange(0, 99)][int]$Pass = -1,
    [switch]$Csv
)
. "$PSScriptRoot\common.ps1"
Set-ToolPath
if ((-not $File) -and (-not $Query)) { throw 'give a .sql file or -Query' }
if ($File -and $Query) { throw 'give either a file or -Query, not both' }
if ($Pass -lt 0) {
    $run = Get-RunInfo
    if (-not $run) { throw "no -Pass given and no $($script:RunFile); run up.ps1 -Pass <N> first" }
    $Pass = [int]$run.pass
}
$db = Get-DbName $Pass
if ($db -notmatch '^ems_x3q_p\d+$') { throw "refusing database $db" }
Set-PgPassword
$cur = Get-PsqlScalar $db 'SELECT current_database()'
if ($cur -ne $db) { throw "connected to '$cur', expected '$db'" }
$extra = @()
if ($Csv) { $extra += '--csv' }
if ($File) {
    if (-not (Test-Path -LiteralPath $File)) { throw "file not found: $File" }
    $extra += @('-f', (Resolve-Path -LiteralPath $File).Path)
} else {
    $extra += @('-c', $Query)
}
# Aligned output is easier to read than -At; -q hides the banner.
Invoke-Psql -Db $db -Extra $extra -ReadOnly
