# Pester tests for tools\rehearsal (Pester 3.x syntax, the version built into Windows).
# Run: Invoke-Pester tools\rehearsal   (no elevation needed; only temp folders are touched)
. (Join-Path $PSScriptRoot 'lib.ps1')

$script:T0 = [datetime]::SpecifyKind([datetime]'2027-01-01 09:00:00', 'Utc')
function At([double]$minutes) { $script:T0.AddMinutes($minutes) }

function New-Settings([hashtable]$Change) {
    $s = @{ Database = 'ems_rehearsal'; Meters = 12; Days = 7; ApiPort = 3000; InstallFolder = 'C:\ProgramData\QtecEMS'
        DbHost = '127.0.0.1'; DbPort = 5432; DbUser = 'ems'; DbPasswordFile = 'C:\ProgramData\QtecEMS\secrets\db-password.txt'; SimPort = 5020; HealthPort = 9108 }
    if ($Change) { foreach ($k in $Change.Keys) { $s[$k] = $Change[$k] } }
    return $s
}
function Get-GoodSite($s) {
    New-SiteConfigText -InstallFolder $s.InstallFolder -Database $s.Database -DbHost $s.DbHost -DbPort $s.DbPort -DbUser $s.DbUser -DbPasswordFile $s.DbPasswordFile -Meters $s.Meters -SimPort $s.SimPort -HealthPort $s.HealthPort
}
function Get-Problems([hashtable]$Change, [hashtable]$Settings) {
    $s = New-Settings $Settings
    $a = @{ Mode = 'Real'; Settings = $s; SiteYaml = (Get-GoodSite $s)
        ApiEnv = "DATABASE_URL=postgres://ems@127.0.0.1:5432/$($s.Database)`nAPI_PORT=3000`n"
        ComputerName = 'CLEANPC'; TypedName = 'CLEANPC'; Elevated = $true; SimPortOwner = $null
        CollectorCommand = '"C:\ProgramData\QtecEMS\bin\collector.exe" run -config "C:\ProgramData\QtecEMS\config\site.yaml"' }
    if ($Change) { foreach ($k in $Change.Keys) { $a[$k] = $Change[$k] } }
    return (Get-GuardProblems @a) -join ' | '
}

Describe 'guards' {
    It 'allows a clean rehearsal PC' { Get-Problems | Should Be '' }
    It 'refuses ems_demo' { Get-Problems -Settings @{ Database = 'ems_demo' } | Should Match 'ems_demo is never used' }
    It 'refuses a database that is not on the allow list' {
        foreach ($d in 'ems', 'ems_dev', 'ems_site', 'EMS_REHEARSAL', 'ems_rehearsal;x') { Get-Problems -Settings @{ Database = $d } | Should Match 'allow list' }
        Get-Problems -Settings @{ Database = 'ems_rehearsal_t_2' } | Should Be ''
    }
    It 'needs the PC name typed for a real run, and no other name' {
        Get-Problems @{ TypedName = '' } | Should Match 'ConfirmComputerName'
        Get-Problems @{ TypedName = 'OTHERPC' } | Should Match "is not this PC's name"
        Get-Problems @{ TypedName = $null; Resuming = $true } | Should Be ''
    }
    It 'needs Administrator and the collector service of this install for a real run' {
        Get-Problems @{ Elevated = $false } | Should Match 'Administrator'
        Get-Problems @{ CollectorCommand = $null } | Should Match 'not installed'
        Get-Problems @{ CollectorCommand = 'collector.exe run -config D:\site\real.yaml' } | Should Match 'does not use'
    }
    It 'refuses a real meter address in the collector config' {
        $site = (Get-GoodSite (New-Settings)) -replace 'host: 127\.0\.0\.1, port: 5020', 'host: 192.0.2.10, port: 502'
        Get-Problems @{ SiteYaml = $site } | Should Match 'real meters may be configured'
    }
    It 'refuses an extra meter, a serial line, a missing config' {
        $good = Get-GoodSite (New-Settings)
        Get-Problems @{ SiteYaml = ($good + "  - {id: m-x, name: x, connection: sim-gw1, unit_id: 99, template: schneider_pm5500}`r`n") } | Should Match 'real meters'
        Get-Problems @{ SiteYaml = ($good -replace 'modbus_tcp', 'modbus_rtu') } | Should Match 'real meters'
        Get-Problems @{ SiteYaml = $null } | Should Match 'no real meter'
    }
    It 'ignores comments, blank lines and line ends in the collector config' {
        $site = "# my note`n`n" + ((Get-GoodSite (New-Settings)) -replace "`r`n", "`n")
        Get-Problems @{ SiteYaml = $site } | Should Be ''
    }
    It 'refuses when the API uses another database or port' {
        Get-Problems @{ ApiEnv = 'DATABASE_URL=postgres://ems@127.0.0.1:5432/ems_site' } | Should Match 'does not use database'
        Get-Problems @{ ApiEnv = "DATABASE_URL=postgres://ems@h:5432/ems_rehearsal`nAPI_PORT=3001" } | Should Match 'API port'
    }
    It 'refuses when the simulator port belongs to another program' {
        Get-Problems @{ SimPortOwner = 'ModbusSlave' } | Should Match 'not by the meter simulator'
        Get-Problems @{ SimPortOwner = 'emssim-windows-amd64' } | Should Be ''
    }
    It 'needs 10 to 20 meters and at least 2 days' {
        Get-Problems -Settings @{ Meters = 9 } | Should Match 'meters must be'
        Get-Problems -Settings @{ Meters = 21 } | Should Match 'meters must be'
        Get-Problems -Settings @{ Days = 1 } | Should Match 'days must be'
    }
    It 'finds devices in the database that are not simulated' {
        (Get-ForeignDevices -Rows @(, @('mtr-10', 'sim-gw1', '10')) -Meters 12).Count | Should Be 0
        (Get-ForeignDevices -Rows @(@('mtr-10', 'gw1', '10'), @('incomer', 'sim-gw1', '1')) -Meters 12) -join ',' | Should Be 'mtr-10,incomer'
    }
    It 'refuses an unknown limit name' { { Merge-Limits @{ GapLimit = 1 } } | Should Throw }
}

Describe 'schedule' {
    $s = New-Schedule -Days 7 -Meters 12
    It 'runs every automatic drill twice, on different days' {
        foreach ($k in 'collector', 'api', 'database', 'network', 'meter') {
            $of = @($s | Where-Object { $_.kind -eq $k })
            $of.Count | Should Be 2
            $of[0].day | Should Not Be $of[1].day
        }
    }
    It 'has both hand drills once, marked as needing a person' {
        @($s | Where-Object { $_.manual }).Count | Should Be 2
        (@($s | Where-Object { $_.manual } | ForEach-Object { $_.kind } | Sort-Object) -join ',') | Should Be 'cable,power'
    }
    It 'never overlaps two drills and stays inside the run' {
        $o = @($s | Sort-Object offsetMin)
        for ($i = 1; $i -lt $o.Count; $i++) { ($o[$i].offsetMin -ge $o[$i - 1].offsetMin + $o[$i - 1].durationMin) | Should Be $true }
        ($o[0].offsetMin -ge 60) | Should Be $true
        ($o[-1].offsetMin + $o[-1].durationMin -le 7 * 1440 - 120) | Should Be $true
    }
    It 'works for 2 days and for a compressed test' {
        $short = New-Schedule -Days 2 -MinutesPerDay 8 -Meters 10
        $short.Count | Should Be 12
        foreach ($k in 'collector', 'meter') { (@($short | Where-Object { $_.kind -eq $k } | ForEach-Object { $_.day } | Sort-Object -Unique)).Count | Should Be 2 }
        (@($short | Where-Object { $_.offsetMin + $_.durationMin -gt 16 })).Count | Should Be 0
    }
    It 'gives every drill of a short test a real length, not one rounded to 0' {
        $short = New-Schedule -Days 2 -MinutesPerDay 20 -Meters 10
        foreach ($d in $short) { ($d.durationMin -gt 1) | Should Be $true }
        foreach ($d in @($short | Where-Object { $_.kind -eq 'network' })) { ($d.durationMin -ge 2) | Should Be $true }
        @((New-Schedule -Days 7) | Where-Object { $_.kind -eq 'network' })[0].durationMin | Should Be 5
    }
    It 'takes different meters off' {
        $u = @($s | Where-Object { $_.kind -eq 'meter' } | ForEach-Object { $_.unit })
        $u[0] | Should Not Be $u[1]
    }
}

function New-State($drills) {
    [pscustomobject]@{ lastHeartbeatUtc = (Format-Utc (At 100)); unplannedRestarts = @(); drills = @($drills) }
}
function New-Drill($kind, $status, [double]$startedMin = 99) {
    $d = @((New-Schedule -Days 7) | Where-Object { $_.kind -eq $kind })[0]
    $d.status = $status
    $d.startedUtc = Format-Utc (At $startedMin)
    return $d
}

Describe 'resume after a restart' {
    It 'takes a restart as the power drill that was waiting for it' {
        $st = New-State (New-Drill 'power' 'waiting')
        $r = Resolve-Resume -State $st -NowUtc (At 110) -BootUtc (At 105)
        $st.drills[0].status | Should Be 'recovering'
        $st.drills[0].startedUtc | Should Be (Format-Utc (At 100))
        @($st.unplannedRestarts).Count | Should Be 0
        $r.Rebooted | Should Be $true
    }
    It 'keeps waiting for the power drill when the PC did not restart' {
        $st = New-State (New-Drill 'power' 'waiting')
        $null = Resolve-Resume -State $st -NowUtc (At 110) -BootUtc (At 1)
        $st.drills[0].status | Should Be 'waiting'
    }
    It 'records a restart nobody asked for' {
        $st = New-State (New-Drill 'meter' 'done')
        $null = Resolve-Resume -State $st -NowUtc (At 110) -BootUtc (At 105)
        @($st.unplannedRestarts).Count | Should Be 1
    }
    It 'restores an interrupted drill and runs it once more, not twice' {
        $st = New-State (New-Drill 'collector' 'active')
        $r = Resolve-Resume -State $st -NowUtc (At 110) -BootUtc (At 1)
        @($r.Restore).Count | Should Be 1
        $st.drills[0].status | Should Be 'pending'
        $st.drills[0].startedUtc | Should Be $null
        $st.drills[0].status = 'active'
        $null = Resolve-Resume -State $st -NowUtc (At 120) -BootUtc (At 1)
        $st.drills[0].status | Should Be 'done'
        $st.drills[0].recovered | Should Be $false
    }
    It 'leaves finished and pending drills alone, after a round trip through the state file' {
        $st = New-State @((New-Drill 'api' 'done'), (New-Drill 'database' 'pending')) | ConvertTo-Json -Depth 5 | ConvertFrom-Json
        $null = Resolve-Resume -State $st -NowUtc (At 110) -BootUtc (At 1)
        ($st.drills | ForEach-Object { $_.status }) -join ',' | Should Be 'done,pending'
    }
}

$lim = Merge-Limits @{}

Describe 'verdict: gaps' {
    $edges = @(Get-UnitIds 10 | ForEach-Object { [pscustomobject]@{ device = "mtr-$_"; first = (At 1); last = (At 599) } })
    $drill = [pscustomobject]@{ kind = 'collector'; unit = $null; status = 'done'; startedUtc = (Format-Utc (At 100)); restoredUtc = (Format-Utc (At 110)); recoveredUtc = (Format-Utc (At 111)) }
    function Run-Gaps($gaps, $per = $edges, $drills = @($drill)) { Test-Gaps -Gaps $gaps -PerDevice $per -Drills $drills -Meters 10 -StartUtc (At 0) -EndUtc (At 600) -Limits $lim }
    It 'passes with no gap, and with a gap inside a collector stop' {
        (Run-Gaps @()).verdict | Should Be 'PASS'
        (Run-Gaps @([pscustomobject]@{ device = 'mtr-10'; from = (At 99); to = (At 111) })).verdict | Should Be 'PASS'
    }
    It 'fails for a gap outside the drills' {
        (Run-Gaps @([pscustomobject]@{ device = 'mtr-10'; from = (At 300); to = (At 305) })).verdict | Should Be 'FAIL'
    }
    It 'fails when the database drill left a gap (the buffer must fill it)' {
        $db = $drill.PSObject.Copy(); $db.kind = 'database'
        (Run-Gaps @([pscustomobject]@{ device = 'mtr-10'; from = (At 100); to = (At 109) }) $edges @($db)).verdict | Should Be 'FAIL'
    }
    It 'excuses only the meter that was switched off' {
        $m = $drill.PSObject.Copy(); $m.kind = 'meter'; $m.unit = 11
        (Run-Gaps @([pscustomobject]@{ device = 'mtr-11'; from = (At 99); to = (At 111) }) $edges @($m)).verdict | Should Be 'PASS'
        (Run-Gaps @([pscustomobject]@{ device = 'mtr-12'; from = (At 99); to = (At 111) }) $edges @($m)).verdict | Should Be 'FAIL'
    }
    It 'excuses nothing for a hand drill nobody did' {
        $p = $drill.PSObject.Copy(); $p.kind = 'power'; $p.status = 'waiting'; $p.restoredUtc = $null; $p.recoveredUtc = $null
        (Run-Gaps @([pscustomobject]@{ device = 'mtr-10'; from = (At 300); to = (At 305) }) $edges @($p)).verdict | Should Be 'FAIL'
    }
    It 'fails for a meter with no readings or one that stopped' {
        (Run-Gaps @() @($edges | Select-Object -Skip 1)).verdict | Should Be 'FAIL'
        $stopped = @($edges | ForEach-Object { $_.PSObject.Copy() }); $stopped[0].last = At 300
        (Run-Gaps @() $stopped).verdict | Should Be 'FAIL'
    }
}

Describe 'sample file' {
    It 'keeps the columns in place when the collector does not answer' {
        $row = ConvertTo-SampleRow @('t', 0, $null, $null, $null, $null, $null, $null, 1, 42, 100)
        $row.Split(',').Count | Should Be 11
        $row.Split(',')[8] | Should Be '1'
    }
}

Describe 'verdict: energy' {
    $from = [pscustomobject]@{}; $to = [pscustomobject]@{}
    foreach ($u in (Get-UnitIds 10)) { $from | Add-Member -MemberType NoteProperty -Name "$u" -Value 1000000; $to | Add-Member -MemberType NoteProperty -Name "$u" -Value 1100001 }
    function New-Api($kwh) { $h = @{}; foreach ($u in (Get-UnitIds 10)) { $h["mtr-$u"] = $kwh }; $h }
    It 'passes only when the API equals the counters to the Wh, and shows each difference' {
        $e = Test-Energy -From $from -To $to -Api (New-Api 100.001) -Meters 10 -Limits $lim
        $e.Check.verdict | Should Be 'PASS'
        $e.Rows.Count | Should Be 10
        $e.Rows[0].differenceWh | Should Be 0
    }
    It 'fails for 1 Wh, and when the API has no figure' {
        $a = New-Api 100.001; $a['mtr-13'] = 100.0
        $e = Test-Energy -From $from -To $to -Api $a -Meters 10 -Limits $lim
        $e.Check.verdict | Should Be 'FAIL'
        $e.Check.detail | Should Match 'mtr-13 differs by -1 Wh'
        $a['mtr-13'] = $null
        (Test-Energy -From $from -To $to -Api $a -Meters 10 -Limits $lim).Check.verdict | Should Be 'FAIL'
    }
    It 'fails when a simulator counter went back' {
        $from = @{}; $to = @{}; $api = @{}
        foreach ($u in (Get-UnitIds 10)) { $from["$u"] = 1000; $to["$u"] = 2000; $api["mtr-$u"] = 1.0 }
        $to['12'] = 5
        $r = Test-Energy -From ([pscustomobject]$from) -To ([pscustomobject]$to) -Api $api -Meters 10 -Limits $lim
        $r.Check.verdict | Should Be 'FAIL'
        $r.Check.detail | Should Match 'mtr-12 the simulator counter went back'
    }
    It 'says NOT CHECKED, never PASS, when the counters were not written down' {
        (Test-Energy -From $null -To $to -Api (New-Api 100) -Meters 10 -Limits $lim).Check.verdict | Should Be 'NOT CHECKED'
    }
    It 'prints the table and the allowed difference in the result file' {
        $e = Test-Energy -From $from -To $to -Api (New-Api 100.0) -Meters 10 -Limits $lim
        $t = New-ResultText -Checks @($e.Check) -Info @{ Mode = 'Real' } -Limits $lim -EnergyRows $e.Rows
        $t | Should Match 'Allowed difference: 0 Wh'
        $t | Should Match '\| mtr-10 \| 100001 \| 100000 \| -1 \|'
    }
    It 'writes the counters down on a whole hour in a real run, with the meters still before and after' {
        $m = New-EnergyMark -NowUtc (At 1) -Short $false
        $m.at | Should Be (Format-Utc (At 60))
        $m.quietFrom | Should Be (Format-Utc (At 57))
        $m.until | Should Be (Format-Utc (At 63))
        (New-EnergyMark -NowUtc (At 58) -Short $false).at | Should Be (Format-Utc (At 120))
        (New-EnergyMark -NowUtc (At 1) -Short $true).at | Should Be (Format-Utc (At 4))
    }
    It 'reads the counters from the simulator status' {
        $v = ConvertFrom-SimStatus 'ok unit 10 online p_total=0.000 kW e_act_del=1234567 Wh pf_raw=0.00 gap=false ; unit 11 offline p_total=0.000 kW e_act_del=5 Wh pf_raw=0.00 gap=false'
        $v['10'] | Should Be 1234567
        $v['11'] | Should Be 5
    }
}

Describe 'verdict: memory, health, counts, drills, overall' {
    function New-Mem($to) { @(0..120 | ForEach-Object { [pscustomobject]@{ utc = (At $_); start = '1'; bytes = (100MB + ($to - 100MB) * $_ / 120) } }) }
    It 'judges memory growth after the first hour' {
        (Test-Memory -Id m -Name m -Samples (New-Mem 101MB) -Limits $lim).verdict | Should Be 'PASS'
        (Test-Memory -Id m -Name m -Samples (New-Mem 160MB) -Limits $lim).verdict | Should Be 'FAIL'
        (Test-Memory -Id m -Name m -Samples @(New-Mem 160MB | Select-Object -First 30) -Limits $lim).verdict | Should Be 'NOT CHECKED'
    }
    It 'allows a service to be down only during its own drill' {
        $d = [pscustomobject]@{ kind = 'api'; unit = $null; status = 'done'; startedUtc = (Format-Utc (At 10)); restoredUtc = (Format-Utc (At 20)); recoveredUtc = (Format-Utc (At 21)) }
        $in = @([pscustomobject]@{ utc = (At 15); ok = $false })
        $out = @([pscustomobject]@{ utc = (At 50); ok = $false })
        (Test-Health -Id a -Name a -Samples $in -Drills @($d) -Kinds @('api') -EndUtc (At 60) -Limits $lim).verdict | Should Be 'PASS'
        (Test-Health -Id a -Name a -Samples $out -Drills @($d) -Kinds @('api') -EndUtc (At 60) -Limits $lim).verdict | Should Be 'FAIL'
        (Test-Health -Id a -Name a -Samples @() -Drills @($d) -Kinds @('api') -EndUtc (At 60) -Limits $lim).verdict | Should Be 'NOT CHECKED'
    }
    It 'compares counts with the limit' {
        (Test-Count x x 0 0).verdict | Should Be 'PASS'
        (Test-Count x x 1 0).verdict | Should Be 'FAIL'
    }
    $meterDrill = [pscustomobject]@{ id = 1; day = 1; kind = 'meter'; unit = 11; status = 'done'; recovered = $true; note = ''; startedUtc = (Format-Utc (At 10)); recoveredUtc = (Format-Utc (At 40)) }
    function Ev($min, $dev, $kind) { [pscustomobject]@{ utc = (At $min); device = $dev; kind = $kind } }
    It 'passes a meter drill with comm_fail in time and comm_restored' {
        (Test-DrillResult -Drill $meterDrill -Events @((Ev 10.2 'mtr-11' 'comm_fail'), (Ev 39 'mtr-11' 'comm_restored')) -MaxBufferRows 0 -Limits $lim).verdict | Should Be 'PASS'
    }
    It 'fails a meter drill that is late, never restored, or hits other meters' {
        foreach ($ev in @(), @((Ev 12 'mtr-11' 'comm_fail')), @((Ev 10.1 'mtr-11' 'comm_fail')),
            @((Ev 10.1 'mtr-11' 'comm_fail'), (Ev 39 'mtr-11' 'comm_restored'), (Ev 11 'mtr-12' 'comm_fail'))) {
            (Test-DrillResult -Drill $meterDrill -Events $ev -MaxBufferRows 0 -Limits $lim).verdict | Should Be 'FAIL'
        }
    }
    It 'wants line_down and line_restored when every meter is silent' {
        $n = $meterDrill.PSObject.Copy(); $n.kind = 'network'; $n.unit = $null
        $good = @((Ev 12 '' 'line_down'), (Ev 39 '' 'line_restored'))
        (Test-DrillResult -Drill $n -Events $good -MaxBufferRows 0 -Limits $lim).verdict | Should Be 'PASS'
        foreach ($ev in @(), @((Ev 30 '' 'line_down'), (Ev 39 '' 'line_restored')), @((Ev 12 '' 'line_down'))) {
            (Test-DrillResult -Drill $n -Events $ev -MaxBufferRows 0 -Limits $lim).verdict | Should Be 'FAIL'
        }
    }
    It 'does not judge line_down when the silence was shorter than the limit, and fails when it was not' {
        $d = [pscustomobject]@{ id = 4; day = 1; kind = 'network'; unit = $null; status = 'done'; recovered = $true; note = ''
            startedUtc = (Format-Utc (At 0)); restoredUtc = (Format-Utc (At 2.5)); recoveredUtc = (Format-Utc (At 3)) }
        (Test-DrillResult -Drill $d -Events @() -MaxBufferRows 0 -Limits $lim).verdict | Should Be 'NOT CHECKED'
        $d.restoredUtc = Format-Utc (At 5); $d.recoveredUtc = Format-Utc (At 6)
        (Test-DrillResult -Drill $d -Events @() -MaxBufferRows 0 -Limits $lim).verdict | Should Be 'FAIL'
    }
    It 'never passes a drill that did not happen or did not recover' {
        $d = $meterDrill.PSObject.Copy(); $d.kind = 'database'
        foreach ($s in 'pending', 'waiting', 'skipped') { $d.status = $s; (Test-DrillResult -Drill $d -Events @() -MaxBufferRows 0 -Limits $lim).verdict | Should Be 'NOT CHECKED' }
        $d.status = 'done'; $d.recovered = $false
        (Test-DrillResult -Drill $d -Events @() -MaxBufferRows 0 -Limits $lim).verdict | Should Be 'FAIL'
    }
    It 'is FAIL over INCOMPLETE over PASS' {
        $p = New-Check a a 'PASS'; $n = New-Check b b 'NOT CHECKED'; $f = New-Check c c 'FAIL'
        Get-OverallVerdict @($p, $p) | Should Be 'PASS'
        Get-OverallVerdict @($p, $n) | Should Be 'INCOMPLETE'
        Get-OverallVerdict @($n, $f) | Should Be 'FAIL'
        Get-OverallVerdict @() | Should Be 'INCOMPLETE'
    }
    It 'says in the result file that a simulated run is no evidence' {
        $t = New-ResultText -Checks @(New-Check a a 'PASS') -Info @{ Mode = 'Simulated' } -Limits $lim
        $t | Should Match 'SIMULATED RUN'
        $t | Should Match '# Rehearsal result: PASS'
    }
}

Describe 'the script itself' {
    $script = Join-Path $PSScriptRoot 'rehearsal.ps1'
    function New-FakeInstall {
        $root = Join-Path $env:TEMP ('e2a-' + [guid]::NewGuid())
        $null = New-Item -ItemType Directory -Force -Path (Join-Path $root 'config'), (Join-Path $root 'secrets')
        Set-Content -LiteralPath (Join-Path $root 'config\api.env') -Value 'DATABASE_URL=postgres://ems@127.0.0.1:5432/ems_rehearsal'
        $null = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $script -Database ems_rehearsal -InstallFolder $root -SimPort 39420 -WriteSiteConfig (Join-Path $root 'config\site.yaml')
        return $root
    }
    # names of everything, and size and time of every file (NTFS updates folder times late, so those are not compared)
    function Get-Snapshot($root) { (@(Get-ChildItem -LiteralPath $root -Recurse -Force | ForEach-Object { if ($_.PSIsContainer) { $_.FullName } else { "$($_.FullName)|$($_.Length)|$($_.LastWriteTimeUtc.Ticks)" } }) | Sort-Object) -join "`n" }
    function Get-ServiceStates { (Get-Service -Name 'QtechEms*', 'postgresql*' -ErrorAction SilentlyContinue | ForEach-Object { "$($_.Name)=$($_.Status)" }) -join ';' }
    It 'dry run passes on a rehearsal install and changes nothing' {
        $root = New-FakeInstall
        $data = Join-Path $root 'programdata'; $null = New-Item -ItemType Directory -Path $data
        $old = $env:ProgramData
        try {
            $env:ProgramData = $data
            $before = Get-Snapshot $root
            $services = Get-ServiceStates
            $out = (& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $script -Database ems_rehearsal -InstallFolder $root -SimPort 39420) -join "`n"
            $code = $LASTEXITCODE
            $code | Should Be 0
            $out | Should Match 'DRY RUN'
            (Get-Snapshot $root) | Should Be $before
            (Get-ServiceStates) | Should Be $services
            @(Get-NetTCPConnection -LocalPort 39420 -ErrorAction SilentlyContinue).Count | Should Be 0
        } finally { $env:ProgramData = $old; Remove-Item -LiteralPath $root -Recurse -Force }
    }
    It 'refuses ems_demo, and a run without the PC name, writing nothing' {
        $root = New-FakeInstall
        $data = Join-Path $root 'programdata'; $null = New-Item -ItemType Directory -Path $data
        $old = $env:ProgramData
        try {
            $env:ProgramData = $data
            $before = Get-Snapshot $root
            $out = (& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $script -Database ems_demo -InstallFolder $root -SimPort 39420) -join "`n"
            $LASTEXITCODE | Should Be 2
            $out | Should Match 'ems_demo'
            $out = (& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $script -Database ems_rehearsal -InstallFolder $root -SimPort 39420 -Run) -join "`n"
            $LASTEXITCODE | Should Be 2
            $out | Should Match 'ConfirmComputerName'
            (Get-Snapshot $root) | Should Be $before
        } finally { $env:ProgramData = $old; Remove-Item -LiteralPath $root -Recurse -Force }
    }
}

Describe 'the script ends by itself' {
    $lib = Join-Path $PSScriptRoot 'lib.ps1'
    $script = Join-Path $PSScriptRoot 'rehearsal.ps1'
    # a child PowerShell that runs the given lines after loading lib.ps1; it never outlives the test
    function Start-TestShell([string]$dir, [string]$name, [string]$body) {
        $f = Join-Path $dir "$name.ps1"
        Set-Content -LiteralPath $f -Value ". '$lib'`r`nAdd-RehearsalGuardType`r`n$body" -Encoding UTF8
        $p = Start-Process powershell.exe -ArgumentList '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', "`"$f`"" -PassThru -WindowStyle Hidden `
            -RedirectStandardOutput (Join-Path $dir "$name.out") -RedirectStandardError (Join-Path $dir "$name.err")
        $null = $p.Handle
        return $p
    }
    function Wait-Exit($p, [int]$seconds = 60) {
        if (-not $p.WaitForExit($seconds * 1000)) { $p.Kill(); return 'still running' }
        $p.WaitForExit(); return $p.ExitCode
    }
    function Wait-Gone([int]$id, [int]$seconds = 20) {
        for ($i = 0; $i -lt $seconds * 5; $i++) { if (-not (Get-Process -Id $id -ErrorAction SilentlyContinue)) { return $true }; Start-Sleep -Milliseconds 200 }
        Stop-Process -Id $id -Force -ErrorAction SilentlyContinue
        return $false
    }
    function New-Temp { $d = Join-Path $env:TEMP ('e2a-' + [guid]::NewGuid()); $null = New-Item -ItemType Directory -Path $d; return $d }
    $hang = 'Start-Sleep -Seconds 120; exit 0'
    $start = '[RehearsalGuard]::Start({0}, {1}, {2}, ''{3}'', 200, 0)'

    It 'ends a hung run at the total time limit, with exit code 3 and a message' {
        $d = New-Temp; $log = Join-Path $d 'log.txt'
        $p = Start-TestShell $d 'total' (($start -f '([datetime]::UtcNow.AddSeconds(2))', '2GB', 0, $log) + "`r`n$hang")
        Wait-Exit $p | Should Be 3
        Get-Content -LiteralPath $log -Raw | Should Match 'ENDED BY THE GUARD: total time limit'
        Remove-Item -LiteralPath $d -Recurse -Force
    }
    It 'ends a step that hangs' {
        $d = New-Temp; $log = Join-Path $d 'log.txt'
        $p = Start-TestShell $d 'step' (($start -f '([datetime]::UtcNow.AddMinutes(5))', '2GB', 0, $log) + "`r`n[RehearsalGuard]::Step('a hung query', 2)`r`n$hang")
        Wait-Exit $p | Should Be 3
        Get-Content -LiteralPath $log -Raw | Should Match "step time limit: 'a hung query'"
        Remove-Item -LiteralPath $d -Recurse -Force
    }
    It 'ends itself when its memory goes over the limit' {
        $d = New-Temp; $log = Join-Path $d 'log.txt'
        $grow = '$keep = New-Object Collections.ArrayList; for ($i = 0; $i -lt 100; $i++) { $b = New-Object byte[] 20MB; $null = $keep.Add($b); Start-Sleep -Milliseconds 100 }; Start-Sleep 30; exit 0'
        $p = Start-TestShell $d 'mem' (($start -f '([datetime]::UtcNow.AddMinutes(5))', '300MB', 0, $log) + "`r`n$grow")
        Wait-Exit $p | Should Be 3
        Get-Content -LiteralPath $log -Raw | Should Match 'memory limit'
        Remove-Item -LiteralPath $d -Recurse -Force
    }
    It 'ends a test run when the program that started it is killed' {
        $d = New-Temp; $log = Join-Path $d 'log.txt'
        $parent = Start-Process powershell.exe -ArgumentList '-NoProfile', '-NonInteractive', '-Command', 'Start-Sleep 120' -PassThru -WindowStyle Hidden
        $p = Start-TestShell $d 'orphan' (($start -f '([datetime]::UtcNow.AddMinutes(5))', '2GB', $parent.Id, $log) + "`r`nSet-Content '$d\ready' 1`r`n$hang")
        for ($i = 0; $i -lt 100 -and -not (Test-Path "$d\ready"); $i++) { Start-Sleep -Milliseconds 200 }
        Stop-Process -Id $parent.Id -Force
        Wait-Exit $p | Should Be 3
        Get-Content -LiteralPath $log -Raw | Should Match 'is gone'
        Remove-Item -LiteralPath $d -Recurse -Force
    }
    It 'takes every program it started with it, also when it is killed' {
        $d = New-Temp
        $p = Start-TestShell $d 'job' ("`$null = [RehearsalGuard]::KillChildrenWithMe()`r`n`$c = Start-Process ping.exe -ArgumentList '-n', '600', '127.0.0.1' -PassThru -WindowStyle Hidden`r`nSet-Content '$d\child' `$c.Id`r`n$hang")
        for ($i = 0; $i -lt 100 -and -not (Test-Path "$d\child"); $i++) { Start-Sleep -Milliseconds 200 }
        Start-Sleep -Milliseconds 500
        $child = [int](Get-Content -LiteralPath "$d\child")
        Stop-Process -Id $p.Id -Force
        Wait-Gone $child | Should Be $true
        Start-Sleep -Milliseconds 500
        Remove-Item -LiteralPath $d -Recurse -Force
    }

    # The run that was found using 62 GB: a hand step nobody confirms, another hand drill behind it, no end.
    function Start-BadRun([double]$maxRunMinutes) {
        $d = New-Temp
        # stands in for the meter simulator on both its ports; notes the commands it got
        $sim = Start-TestShell $d 'sim' @"
`$b = New-Object Net.Sockets.TcpListener([Net.IPAddress]::Loopback, 39431); `$b.Start()
Set-Content '$d\ready' 1
`$until = (Get-Date).AddSeconds(90)
while ((Get-Date) -lt `$until) {
    if (-not `$b.Pending()) { Start-Sleep -Milliseconds 50; continue }
    `$c = `$b.AcceptTcpClient(); `$s = `$c.GetStream()
    `$line = (New-Object IO.StreamReader(`$s)).ReadLine(); Add-Content '$d\sim-commands' `$line
    `$w = New-Object IO.StreamWriter(`$s); `$w.WriteLine('ok'); `$w.Flush(); `$c.Close()
}
"@
        for ($i = 0; $i -lt 100 -and -not (Test-Path "$d\ready"); $i++) { Start-Sleep -Milliseconds 200 }
        $null = New-Item -ItemType Directory -Path "$d\install\config"
        Set-Content -LiteralPath "$d\install\config\site.yaml" -Value (New-SiteConfigText -InstallFolder "$d\install" -Database ems_rehearsal -DbHost 127.0.0.1 -DbPort 39434 -DbUser ems -DbPasswordFile "$d\db-password.txt" -Meters 10 -SimPort 39430 -HealthPort 39433) -Encoding UTF8
        Set-Content -LiteralPath "$d\install\config\api.env" -Value "DATABASE_URL=postgres://ems@127.0.0.1:39434/ems_rehearsal`nAPI_PORT=39432"
        $now = [datetime]::UtcNow
        $drill = { param($id, $status, $started) [ordered]@{ id = $id; kind = 'cable'; day = 1; offsetMin = 0; durationMin = 1; manual = $true; status = $status; startedUtc = $started; restoredUtc = $null; recoveredUtc = $null; recovered = $false; note = ''; unit = $null } }
        $state = [ordered]@{ mode = 'Simulated'; computerName = $env:COMPUTERNAME; startUtc = (Format-Utc $now.AddHours(-1)); endUtc = $null; finished = $false
            lastHeartbeatUtc = (Format-Utc $now); markA = [ordered]@{ done = $true }; markB = $null; unplannedRestarts = @()
            settings = [ordered]@{ Database = 'ems_rehearsal'; InstallFolder = "$d\install"; Days = 2; Meters = 10; ApiPort = 39432; HealthPort = 39433; SimPort = 39430; ControlPort = 39431
                SimExe = "$env:windir\System32\PING.EXE"; DbHost = '127.0.0.1'; DbUser = 'ems'; DbPasswordFile = "$d\db-password.txt"; MinutesPerDay = 0.1; MaxRunMinutes = $maxRunMinutes; MaxMemoryMB = 1024; StepTimeoutSeconds = 60; DbPort = 39434 }
            limits = [ordered]@{ SettleMinutes = 0; SampleSeconds = 2 }
            drills = @((& $drill 1 'waiting' (Format-Utc $now.AddHours(-1))), (& $drill 2 'pending' $null)) }
        Set-Content -LiteralPath (Join-Path $d 'state.json') -Value ($state | ConvertTo-Json -Depth 6) -Encoding UTF8
        $run = Start-TestShell $d 'run' "& '$script' -Resume -RunFolder '$d'; exit `$LASTEXITCODE"
        return @{ Dir = $d; Sim = $sim; Run = $run }
    }
    It 'the run with a hand step nobody confirms skips it and ends at the total time limit' {
        $b = Start-BadRun -maxRunMinutes 60.25
        try {
            Wait-Exit $b.Run 90 | Should Be 3
            $log = Get-Content -LiteralPath (Join-Path $b.Dir 'rehearsal.log') -Raw
            $log | Should Match 'drill 1: skipped, nobody confirmed'
            $log | Should Match 'total time limit'
            @(Get-Content -LiteralPath (Join-Path $b.Dir 'sim-commands')) -contains 'q' | Should Be $true
        } finally {
            if (-not $b.Sim.HasExited) { $b.Sim.Kill(); $b.Sim.WaitForExit() }
            Start-Sleep -Milliseconds 500; Remove-Item -LiteralPath $b.Dir -Recurse -Force
        }
    }
}
