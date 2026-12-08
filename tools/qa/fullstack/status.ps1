<#
.SYNOPSIS
  Status of the X3.Q stack plus the same smoke check that up.ps1 ends with. Exit 1 if any check fails.
.DESCRIPTION
  status.ps1 [-Pass <N>] [-SkipLogin]
  -Pass defaults to the pass in run.json. -SkipLogin skips the login-state step (no state files are rewritten).
#>
param(
    [ValidateRange(0, 99)][int]$Pass = -1,
    [switch]$SkipLogin
)
. "$PSScriptRoot\common.ps1"
Set-ToolPath
$envSaved = Save-Env
$bad = 0
try {
    if ($Pass -lt 0) {
        $run = Get-RunInfo
        if (-not $run) { throw "no pass given and no $($script:RunFile); run up.ps1 -Pass <N> first" }
        $Pass = [int]$run.pass
    }
    $db = Get-DbName $Pass
    "X3.Q pass $Pass, database $db"
    $ready = Test-PgReady
    "{0,-12} {1}" -f 'postgres5433', $(if ($ready) { 'accepting connections' } else { 'DOWN' })
    foreach ($n in @('sim', 'collector', 'api', 'proxy')) {
        $i = Get-OwnedProcessInfo $n
        "{0,-12} {1}" -f $n, $(if ($i.Proc) { "running pid $($i.Proc.Id)" } else { "NOT RUNNING ($($i.Reason))" })
    }
    $busy = Get-BusyPorts
    "{0,-12} {1}" -f 'ports', $(if ($busy.Count) { "listening: $($busy -join ', ')" } else { 'none listening in 3230-3239' })
    if ($ready) { Set-PgPassword }
    $res = Test-Smoke -Pass $Pass -SkipLogin:$SkipLogin
    $res = @($res) + @(Test-ProxyRoles -Required)
    $res | ForEach-Object { "  {0,-4} {1,-40} {2}" -f $(if ($_.Ok) { 'OK' } else { 'FAIL' }), $_.Name, $_.Detail }
    $bad = @($res | Where-Object { -not $_.Ok }).Count
    if ($bad) { "SMOKE: $bad check(s) failed" } else { 'SMOKE: green' }
} finally {
    Restore-Env $envSaved
}
if ($bad) { exit 1 }
