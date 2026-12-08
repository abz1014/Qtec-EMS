<#
.SYNOPSIS
  Stop the X3.Q stack of a pass: only the pids this tooling recorded in .x3q\*.pid (and that still look like ours).
.DESCRIPTION
  down.ps1 -Pass <N> [-DropDb]
  Also deletes the session state and the credentials file (they die with the stack). -DropDb drops ems_x3q_p<N>;
  without it the database is kept for inspection through sql.ps1. Never touches demo pids, ems_demo, ems_b111b or the soak.
#>
param(
    [Parameter(Mandatory = $true)][ValidateRange(0, 99)][int]$Pass,
    [switch]$DropDb
)
. "$PSScriptRoot\common.ps1"
Set-ToolPath
$db = Get-DbName $Pass
$x = $script:X3q

foreach ($n in @('api', 'collector', 'sim')) {
    $p = Get-OwnedProcess $n
    if ($p) {
        Stop-Process -Id $p.Id -Force
        Write-Step "stopped $n (pid $($p.Id))"
    } elseif (Test-Path -LiteralPath "$x\$n.pid") {
        Write-Step "$n pid file is stale or not ours; not killing anything"
    } else {
        Write-Step "$n not running"
    }
    Remove-Item -LiteralPath "$x\$n.pid" -Force -ErrorAction SilentlyContinue
}

Get-ChildItem -LiteralPath $x -Filter 'state-*.json' -ErrorAction SilentlyContinue | ForEach-Object { Remove-LockedFile $_.FullName }
Remove-LockedFile (Join-Path $x 'users.local.json')
Get-ChildItem -LiteralPath "$x\seed" -Filter 'ems_demo-*.dump*' -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
Get-ChildItem -LiteralPath "$x\tmp" -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath $script:RunFile -Force -ErrorAction SilentlyContinue
Write-Step 'session state and credentials removed'

if ($DropDb) {
    if ($db -notmatch '^ems_x3q_p\d+$') { throw "refusing to drop $db" }
    if (-not (Test-PgReady)) { throw 'cluster 5433 is not accepting connections; cannot drop' }
    Set-PgPassword
    $has = Get-PsqlScalar 'postgres' "SELECT 1 FROM pg_database WHERE datname = '$db'"
    if ($has) {
        $null = Invoke-Psql -Db 'postgres' -Extra @('-c', "DROP DATABASE `"$db`" WITH (FORCE)")
        Write-Step "dropped $db"
    } else {
        Write-Step "$db does not exist"
    }
} else {
    Write-Step "database $db kept (use -DropDb to drop it)"
}
$busy = Get-BusyPorts
if ($busy.Count -gt 0) { Write-Warning "ports still in use in 3230-3239: $($busy -join ', ') (not started by this tooling?)" } else { Write-Step 'ports 3230-3239 are free' }
