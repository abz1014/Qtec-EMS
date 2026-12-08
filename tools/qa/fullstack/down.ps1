<#
.SYNOPSIS
  Stop the X3.Q stack of a pass: only processes recorded in the state folder that still prove to be ours.
.DESCRIPTION
  down.ps1 -Pass <N> [-DropDb]
  A recorded pid is stopped only if its start time matches the pid file, its image is the expected X3.Q image, and it
  owns the listener on its X3.Q port (proxy 3235, api 3231, collector 3232, sim 3234). Otherwise nothing is killed and the reason
  is printed. Also deletes the session state, the credentials and the read-only role password, and sets the x3q_ro
  role to NOLOGIN. -DropDb drops ems_x3q_p<N>; without it the database is kept for inspection (use psql with the
  TESTDB.md credentials, or run up.ps1 again after dropping). Never touches demo pids, ems_demo, ems_b111b or the soak.
#>
param(
    [Parameter(Mandatory = $true)][ValidateRange(0, 99)][int]$Pass,
    [switch]$DropDb
)
. "$PSScriptRoot\common.ps1"
Set-ToolPath
$envSaved = Save-Env
try {
    $db = Get-DbName $Pass
    $x = $script:X3q

    foreach ($n in @('proxy', 'api', 'collector', 'sim')) {
        $info = Get-OwnedProcessInfo $n
        if ($info.Proc) {
            Stop-Process -Id $info.Proc.Id -Force
            Write-Step "stopped $n (pid $($info.Proc.Id))"
        } elseif ($info.Reason -eq 'no pid file') {
            Write-Step "$n not running"
        } else {
            Write-Step "$n NOT stopped: $($info.Reason). Nothing was killed; check it by hand."
        }
        Remove-Item -LiteralPath "$x\$n.pid" -Force -ErrorAction SilentlyContinue
    }

    if (Test-Path -LiteralPath $x) {
        Get-ChildItem -LiteralPath $x -Filter 'state-*.json' -ErrorAction SilentlyContinue | ForEach-Object { Remove-LockedFile $_.FullName }
        Remove-LockedFile (Join-Path $x 'users.local.json')
        Remove-LockedFile (Join-Path $x 'ro.pw')
        Get-ChildItem -LiteralPath "$x\seed" -Filter 'ems_demo-*.dump*' -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
        Get-ChildItem -LiteralPath "$x\tmp" -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
        Remove-Item -LiteralPath $script:RunFile -Force -ErrorAction SilentlyContinue
    }
    Write-Step 'session state, credentials and read-only role password removed'

    if (Test-PgReady) {
        Set-PgPassword
        if (Get-PsqlScalar 'postgres' "SELECT 1 FROM pg_roles WHERE rolname = '$($script:RoUser)'") {
            $null = Invoke-Psql -Db 'postgres' -Extra @('-c', "ALTER ROLE $($script:RoUser) NOLOGIN")
        }
        if ($DropDb) {
            if ($db -notmatch '^ems_x3q_p\d+$') { throw "refusing to drop $db" }
            if (Get-PsqlScalar 'postgres' "SELECT 1 FROM pg_database WHERE datname = '$db'") {
                $null = Invoke-Psql -Db 'postgres' -Extra @('-c', "DROP DATABASE `"$db`" WITH (FORCE)")
                Write-Step "dropped $db"
            } else {
                Write-Step "$db does not exist"
            }
        } else {
            Write-Step "database $db kept (use -DropDb to drop it)"
        }
    } elseif ($DropDb) {
        throw 'cluster 5433 is not accepting connections; cannot drop'
    }
    $busy = Get-BusyPorts
    if ($busy.Count -gt 0) { Write-Warning "ports still in use in 3230-3239: $($busy -join ', ') (not started by this tooling?)" } else { Write-Step 'ports 3230-3239 are free' }
} finally {
    Restore-Env $envSaved
}
