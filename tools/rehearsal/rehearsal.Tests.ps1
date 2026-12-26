# Pester tests for tools\rehearsal (Pester 3.x syntax, the version built into Windows).
# Run: Invoke-Pester tools\rehearsal   (no elevation needed; only temp folders are touched)
. (Join-Path $PSScriptRoot 'lib.ps1')

$script:T0 = [datetime]::SpecifyKind([datetime]'2027-01-01 09:00:00', 'Utc')
function At([double]$minutes) { $script:T0.AddMinutes($minutes) }

function New-Settings([hashtable]$Change) {
    $s = @{ Database = 'ems_rehearsal'; Meters = 12; Days = 7; ApiPort = 3000; InstallFolder = 'C:\ProgramData\QtecEMS'
        DbHost = '127.0.0.1'; DbPort = 5432; DbUser = 'ems'; DbPasswordFile = 'C:\ProgramData\QtecEMS\secrets\db-password.txt'; SimPort = 5020; ControlPort = 5021; HealthPort = 9108 }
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
        ComputerName = 'CLEANPC'; TypedName = 'CLEANPC'; Elevated = $true; SimPortOwner = $null; ControlPortOwner = $null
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
    It 'refuses when the simulator port or the control port is in use, also by a simulator' {
        foreach ($owner in 'ModbusSlave', 'emssim') {
            Get-Problems @{ SimPortOwner = $owner } | Should Match "port 5020 is already used by '$owner'"
            Get-Problems @{ ControlPortOwner = $owner } | Should Match "port 5021 is already used by '$owner'"
        }
    }
    It 'says which services it stops, and that every database on the PC stops' {
        $t = Get-StopListText 'postgresql-x64-17'
        $t | Should Match 'QtechEmsCollector'
        $t | Should Match 'QtechEmsApi'
        $t | Should Match 'postgresql-x64-17 \(every database on this PC stops with it\)'
    }
    It 'does not say that a simulated run stops Windows services' {
        $t = Get-StopListText 'postgresql-x64-17' -Simulated
        $t | Should Match 'no Windows service is stopped'
        $t | Should Not Match 'QtechEms'
    }
    It 'gives the full command to confirm a hand step, for any PowerShell window' {
        Get-ConfirmCommand 'D:\a b\rehearsal\rehearsal.ps1' 'C:\runs\1' | Should Be 'powershell -ExecutionPolicy Bypass -File "D:\a b\rehearsal\rehearsal.ps1" -ConfirmStep -RunFolder "C:\runs\1"'
    }
    It 'leaves the no data markers out of the duplicate readings' {
        foreach ($q in (Get-DuplicateQuery "time >= 'a'"), (Get-ClosePairQuery "time >= 'a'" 5)) {
            $q | Should Match "FROM counter_reading WHERE time >= 'a' AND quality <> 2"
            $q | Should Match "FROM sample WHERE time >= 'a' AND quality <> 2"
        }
    }
    It 'counts as doubled only two readings of one meter and value name with the same time' {
        $q = Get-DuplicateQuery "time >= 'a'"
        $q | Should Match 'GROUP BY t.device_id, t.key, r.time HAVING count\(\*\) > 1'
        $q | Should Not Match 'interval'
        $q | Should Match 'FROM event WHERE time >= ''a'' GROUP BY device_id, kind, time'
    }
    It 'names readings less than 5 s apart as a note, never as a FAIL' {
        $lim = Get-DefaultLimits
        $lim.ClosePairSeconds | Should Be 5
        Get-ClosePairQuery "time >= 'a'" $lim.ClosePairSeconds | Should Match "time > p AND time - p < interval '5 seconds'"
        $pairs = @(, @('mtr-10', 'e_act_del', '1798261239.557', '0.771', '22'))
        $c = New-DuplicateCheck -Doubled 0 -Pairs $pairs -Drills @() -EndUtc (At 60) -Limits $lim
        $c.verdict | Should Be 'PASS'
        $c.detail | Should Match 'found 0, allowed 0'
        $c.detail | Should Match 'Note, not a fail: 22 pair\(s\) of readings less than 5 s apart'
        $c.detail | Should Match 'mtr-10 e_act_del at 2026-12-26T05:00:39.557Z \(0.771 s\)'
        (New-DuplicateCheck -Doubled 0 -Pairs @() -Drills @() -EndUtc (At 60) -Limits $lim).detail | Should Be 'found 0, allowed 0'
        (New-DuplicateCheck -Doubled 1 -Pairs @() -Drills @() -EndUtc (At 60) -Limits $lim).verdict | Should Be 'FAIL'
        Get-ClosePairQuery "time >= 'a'" 5 | Should Not Match 'LIMIT 5;'
    }
    It 'says in the note how many close pairs are far from any drill' {
        $lim = Get-DefaultLimits
        $epoch = { param($m) [string]([long]((At $m) - [datetime]::new(1970, 1, 1, 0, 0, 0, [DateTimeKind]::Utc)).TotalSeconds) }
        $d = [pscustomobject]@{ kind = 'meter'; unit = 11; status = 'done'; startedUtc = (Format-Utc (At 10)); restoredUtc = (Format-Utc (At 40)); recoveredUtc = (Format-Utc (At 41)) }
        # in the drill, just after it, far from it, and another meter while mtr-11's drill ran
        $pairs = @(@('mtr-11', 'e', (& $epoch 40), '0.7', '4'), @('mtr-11', 'e', (& $epoch 42), '0.7', '4'), @('mtr-11', 'e', (& $epoch 50), '0.7', '4'), @('mtr-12', 'e', (& $epoch 20), '0.7', '4'))
        $c = New-DuplicateCheck -Doubled 0 -Pairs $pairs -Drills @($d) -EndUtc (At 60) -Limits $lim
        $c.verdict | Should Be 'PASS'
        $c.detail | Should Match '4 pair\(s\) of readings less than 5 s apart'
        $c.detail | Should Match '2 of them far from any drill'
        # those far from a drill are named first
        $c.detail | Should Match 'for example mtr-11 e at 2027-01-01T09:50:00.000Z \(0.7 s\), mtr-12 e'
    }
    It 'says in words when the only FAIL is that no timed job ran' {
        $lim = Get-DefaultLimits
        $jobs = New-Check 'jobs' 'j' 'FAIL' 'a on x (job 1) never ran during the run; b (job 2) never ran during the run'
        $words = 'The only FAIL is the timed jobs: the jobs named below never ran during the run'
        $t = New-ResultText -Checks @((New-Check a a 'PASS'), $jobs, (New-Check p p 'NOT CHECKED')) -Info @{ Mode = 'Simulated' } -Limits $lim
        $t | Should Match '# Rehearsal result: FAIL'
        $t | Should Match $words
        $t | Should Match 'no free background workers'
        $t | Should Not Match 'real fault'
        New-ResultText -Checks @($jobs, (New-Check a a 'FAIL')) -Info @{ Mode = 'Real' } -Limits $lim | Should Not Match $words
        $real = New-ResultText -Checks @($jobs) -Info @{ Mode = 'Real' } -Limits $lim
        $real | Should Match 'On the rehearsal PC this is a real fault\.'
        $real | Should Not Match 'free background workers'
        $jobs.detail = 'a (job 1) is switched off; b (job 2) never ran during the run'
        New-ResultText -Checks @($jobs) -Info @{ Mode = 'Real' } -Limits $lim | Should Not Match $words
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
        @((New-Schedule -Days 7) | Where-Object { $_.kind -eq 'network' })[0].durationMin | Should Be 6
    }
    It 'puts a hand drill two hours into its day, before the other drills of that day' {
        $hand = @($s | Where-Object { $_.manual })
        ($hand | ForEach-Object { $_.offsetMin - ($_.day - 1) * 1440 }) -join ',' | Should Be '120,120'
        foreach ($h in $hand) {
            @($s | Where-Object { -not $_.manual -and $_.day -eq $h.day -and $_.offsetMin -le $h.offsetMin }).Count | Should Be 0
        }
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
    It 'notes whether Windows saw an unexpected shutdown, so a plain restart is no power cut' {
        foreach ($seen in $true, $false) {
            $st = New-State (New-Drill 'power' 'waiting')
            $null = Resolve-Resume -State $st -NowUtc (At 110) -BootUtc (At 105) -UnexpectedShutdown $seen
            $st.drills[0].powerCut | Should Be $seen
        }
    }
    It 'notes every continuation with its time and how long the script was away' {
        $st = New-State (New-Drill 'meter' 'done')
        $null = Resolve-Resume -State $st -NowUtc (At 110) -BootUtc (At 1)
        $null = Resolve-Resume -State $st -NowUtc (At 112) -BootUtc (At 1)
        (@($st.resumes) | ForEach-Object { "$($_.utc)=$($_.awaySeconds)" }) -join ',' | Should Be "$(Format-Utc (At 110))=600,$(Format-Utc (At 112))=120"
    }
    It 'does not count a restart after the end of the run' {
        $st = New-State (New-Drill 'meter' 'done')
        $st | Add-Member -NotePropertyName endUtc -NotePropertyValue (Format-Utc (At 99))
        $null = Resolve-Resume -State $st -NowUtc (At 110) -BootUtc (At 105)
        @($st.unplannedRestarts | Where-Object { $_ }).Count | Should Be 0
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

Describe 'state file' {
    It 'keeps letters like u with two dots' {
        $u = [string][char]0x00FC
        $d = Join-Path $env:TEMP ("e2a-$u-" + [guid]::NewGuid()); $null = New-Item -ItemType Directory -Path $d
        $f = Join-Path $d 'state.json'
        Save-RunState ([pscustomobject]@{ finished = $false; folder = "C:\M$($u)ller" }) $f
        (Read-RunState $f).folder | Should Be "C:\M$($u)ller"
        Remove-Item -LiteralPath $d -Recurse -Force
    }
    It 'falls back to the copy before when the last one is lost or cut short' {
        $d = Join-Path $env:TEMP ('e2a-' + [guid]::NewGuid()); $null = New-Item -ItemType Directory -Path $d
        $f = Join-Path $d 'state.json'
        Save-RunState ([pscustomobject]@{ finished = $false; n = 1 }) $f
        (Read-RunState $f).n | Should Be 1
        Save-RunState ([pscustomobject]@{ finished = $false; n = 2 }) $f
        (Read-RunState $f).n | Should Be 2
        foreach ($broken in '', '{"finished": fal', ([string][char]0 * 40)) {
            [IO.File]::WriteAllText($f, $broken)
            (Read-RunState $f).n | Should Be 1
        }
        Remove-Item -LiteralPath $f
        (Read-RunState $f).n | Should Be 1
        Remove-Item -LiteralPath $d -Recurse -Force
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
    It 'excuses a gap that runs through two drills that follow each other, and only for the meter both cover' {
        $two = @([pscustomobject]@{ kind = 'network'; unit = $null; status = 'done'; startedUtc = (Format-Utc (At 100)); restoredUtc = (Format-Utc (At 102)); recoveredUtc = (Format-Utc (At 102)) }
            [pscustomobject]@{ kind = 'meter'; unit = 11; status = 'done'; startedUtc = (Format-Utc (At 102.1)); restoredUtc = (Format-Utc (At 103)); recoveredUtc = (Format-Utc (At 103)) })
        $g = [pscustomobject]@{ device = 'mtr-11'; from = (At 99); to = (At 104) }
        (Run-Gaps @($g) $edges $two).verdict | Should Be 'PASS'
        $g.device = 'mtr-12'
        (Run-Gaps @($g) $edges $two).verdict | Should Be 'FAIL'
        # with time between them that no drill covers, it is still a gap
        $two[1].startedUtc = (Format-Utc (At 110)); $two[1].restoredUtc = $two[1].recoveredUtc = (Format-Utc (At 111))
        $g.device = 'mtr-11'; $g.to = At 111
        (Run-Gaps @($g) $edges $two).verdict | Should Be 'FAIL'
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
    function Read-Damaged([string]$text) {
        $f = Join-Path $env:TEMP ('e2a-' + [guid]::NewGuid() + '.csv')
        [IO.File]::WriteAllText($f, $text)
        try { return Read-Samples $f } finally { Remove-Item -LiteralPath $f -Force }
    }
    $header = 'utc,up,start,rss,dbup,buffer,dropped,online,api,apipid,apirss,scriptmb'
    $good = '2027-01-01T09:00:00.000Z,1,1798794000,1000,1,0,0,10,1,42,2000,100'
    $next = '2027-01-01T09:02:00.000Z,1,1798794000,1000,1,3,0,10,0,,,100'
    It 'skips a block of zeros left by a power cut and counts it' {
        $r = Read-Damaged "$header`r`n$good`r`n$([string][char]0 * 200)`r`n$next`r`n"
        $r.Skipped | Should Be 1
        @($r.Samples).Count | Should Be 2
        $r.Samples[1].buffer | Should Be '3'
        $r.Samples[1].api | Should Be $false
    }
    It 'skips half a row, also one that would still read as a time and a number' {
        foreach ($half in '2027-01-0', '2027-01-01T09:01:00.000Z,1,17', "2027-01-01T09:01:00.000Z,1,17$good") {
            $r = Read-Damaged "$header`r`n$good`r`n$half`r`n`r`n$next`r`n"
            $r.Skipped | Should Be 1
            @($r.Samples).Count | Should Be 2
        }
    }
    It 'reads a row with the free disk space, and says how fast the disk fills' {
        $r = Read-Damaged "$header,diskfree`r`n$good,50000`r`n2027-01-03T09:00:00.000Z,1,1798794000,1000,1,0,0,10,1,42,2000,100,48000`r`n"
        $r.Skipped | Should Be 0
        $r.Samples[0].diskfree | Should Be '50000'
        Get-DiskText $r.Samples | Should Match '1000 MB per day'
        Get-DiskText @() | Should Match 'not recorded'
    }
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
    It 'allows 30 s for one meter: a healthy system needed 22.6 s' {
        $ev = @((Ev (10 + 22.6 / 60) 'mtr-11' 'comm_fail'), (Ev 39 'mtr-11' 'comm_restored'))
        (Test-DrillResult -Drill $meterDrill -Events $ev -MaxBufferRows 0 -Limits $lim).verdict | Should Be 'PASS'
    }
    It 'has the provisional limits for line down, one meter and a power cut' {
        $lim.LineDownLimitSeconds | Should Be 300
        $lim.CommFailLimitSeconds | Should Be 30
        $lim.PowerCutLimitMinutes | Should Be 30
    }
    function New-Outage($kind, $planned, $lasted, $powerCut) {
        $d = [pscustomobject]@{ id = 1; day = 1; kind = $kind; unit = $null; status = 'done'; recovered = $true; note = ''; durationMin = $planned
            startedUtc = (Format-Utc (At 10)); restoredUtc = (Format-Utc (At (10 + $lasted))); recoveredUtc = (Format-Utc (At (11 + $lasted))) }
        if ($null -ne $powerCut) { $d | Add-Member -NotePropertyName powerCut -NotePropertyValue $powerCut }
        return $d
    }
    It 'fails an outage that lasted much longer than planned' {
        (Test-DrillResult -Drill (New-Outage 'collector' 10 11 $null) -Events @() -MaxBufferRows 0 -Limits $lim).verdict | Should Be 'PASS'
        $r = Test-DrillResult -Drill (New-Outage 'collector' 10 540 $null) -Events @() -MaxBufferRows 0 -Limits $lim
        $r.verdict | Should Be 'FAIL'
        $r.detail | Should Match 'lasted 540 min'
    }
    It 'allows a power cut of 30 minutes, not one of 3 days' {
        (Test-DrillResult -Drill (New-Outage 'power' 5 29 $true) -Events @() -MaxBufferRows 0 -Limits $lim).verdict | Should Be 'PASS'
        (Test-DrillResult -Drill (New-Outage 'power' 5 4320 $true) -Events @() -MaxBufferRows 0 -Limits $lim).verdict | Should Be 'FAIL'
    }
    It 'does not take a restart without an unexpected shutdown for a power cut' {
        foreach ($cut in $false, $null) {
            $r = Test-DrillResult -Drill (New-Outage 'power' 5 8 $cut) -Events @() -MaxBufferRows 0 -Limits $lim
            $r.verdict | Should Be 'NOT CHECKED'
            $r.detail | Should Match 'unexpected shutdown'
        }
    }
    It 'says that the cable drill is confirmed by a person, not measured' {
        $d = New-Outage 'cable' 5 0 $null; $d.note = 'confirmed by a person'
        (Test-DrillResult -Drill $d -Events @() -MaxBufferRows 0 -Limits $lim).detail | Should Be 'confirmed by a person, not measured'
    }
    It 'judges the buffer only by the rows of the database drill itself' {
        $d = New-Outage 'database' 30 30 $null
        $samples = @([pscustomobject]@{ utc = (At 5); buffer = '900' }, [pscustomobject]@{ utc = (At 20); buffer = '0' }, [pscustomobject]@{ utc = (At 25); buffer = '35' }, [pscustomobject]@{ utc = (At 50); buffer = '700' })
        Get-DrillBufferRows $d $samples | Should Be 35
        Get-DrillBufferRows $d @($samples[0], $samples[1]) | Should Be 0
        (Test-DrillResult -Drill $d -Events @() -MaxBufferRows 35 -Limits $lim).verdict | Should Be 'PASS'
        (Test-DrillResult -Drill $d -Events @() -MaxBufferRows 0 -Limits $lim).verdict | Should Be 'NOT CHECKED'
    }
    It 'does not pass the API health when most samples are missing' {
        $some = { param($n) @(1..$n | ForEach-Object { [pscustomobject]@{ utc = (At $_); ok = $true } }) }
        $a = @{ Id = 'a'; Name = 'a'; Drills = @(); Kinds = @('api'); StartUtc = (At 0); EndUtc = (At 100); Limits = $lim }
        (Test-Health @a -Samples (& $some 98)).verdict | Should Be 'PASS'
        $r = Test-Health @a -Samples (& $some 50)
        $r.verdict | Should Be 'NOT CHECKED'
        $r.detail | Should Match '50 of 100'
    }
    # the timed jobs the migrations of this version create, as "job" or "job on table"
    function Get-MigrationJobs {
        $dir = Join-Path $PSScriptRoot '..\..\db\migrations'
        $kind = @{ continuous_aggregate = 'policy_refresh_continuous_aggregate'; columnstore = 'policy_compression'; compression = 'policy_compression'; retention = 'policy_retention' }
        foreach ($f in Get-ChildItem -LiteralPath $dir -Filter '*.up.sql') {
            $sql = (Get-Content -LiteralPath $f.FullName) -replace '--.*$', '' -join "`n"
            # a migration that takes a job away again needs this reading of the files to be extended
            if ($sql -match '\b(remove_\w+_policy|delete_job)\s*\(') { throw "$($f.Name) removes a timed job" }
            foreach ($m in [regex]::Matches($sql, "\badd_job\s*\(\s*'(\w+)'")) { $m.Groups[1].Value }
            foreach ($m in [regex]::Matches($sql, "\badd_(\w+)_policy\s*\(\s*'(\w+)'")) {
                if (-not $kind.ContainsKey($m.Groups[1].Value)) { throw "$($f.Name): unknown kind of policy $($m.Groups[1].Value)" }
                "$($kind[$m.Groups[1].Value]) on $($m.Groups[2].Value)"
            }
        }
    }
    function New-Job($key, $interval, $ranMinutesAgo, $status = 'Success', $scheduled = $true) {
        $last = $null; if ($null -ne $ranMinutesAgo) { $last = At (10080 - $ranMinutesAgo) }
        $name, $table = $key -split ' on ', 2
        [pscustomobject]@{ id = 1000; name = $name; table = "$table"; intervalSeconds = $interval; scheduled = $scheduled; status = $status; lastSuccessUtc = $last }
    }
    function New-Jobs { @(Get-MigrationJobs | ForEach-Object { New-Job $_ 900 3 }) }
    function Get-JobResult($jobs, $minutes = 10080) { Test-Jobs -Jobs @($jobs) -StartUtc (At (10080 - $minutes)) -NowUtc (At 10080) }
    It 'requires every timed job the migrations create' {
        (@(Get-ExpectedJobs) | Sort-Object) -join ', ' | Should Be ((@(Get-MigrationJobs) | Sort-Object) -join ', ')
        @(Get-ExpectedJobs).Count | Should Be 14
    }
    It 'passes when the database ran its timed jobs by itself, and names each with its table' {
        $r = Get-JobResult (New-Jobs)
        $r.verdict | Should Be 'PASS'
        $r.detail | Should Match 'ems_energy_recent_job last ran 2027-01-08T08:57:00.000Z \(Success\)'
        $r.detail | Should Match 'policy_refresh_continuous_aggregate on energy_1h last ran'
    }
    It 'fails when a roll-up or the clean-up of one table is gone' {
        foreach ($gone in 'policy_refresh_continuous_aggregate on energy_1h', 'policy_retention on sample', 'policy_compression on sample') {
            $r = Get-JobResult @(New-Jobs | Where-Object { "$($_.name) on $($_.table)" -ne $gone })
            $r.verdict | Should Be 'FAIL'
            $r.detail | Should Be "$gone is missing"
        }
    }
    It 'fails when a timed job never ran, stopped running, failed or is switched off' {
        foreach ($bad in @((New-Job 'x' 300 $null '')), @((New-Job 'x' 300 20000)), @((New-Job 'x' 300 500)), @((New-Job 'x' 300 3 'Failed')), @((New-Job 'x' 300 3 'Success' $false))) {
            (Get-JobResult (@(New-Jobs) + $bad)).verdict | Should Be 'FAIL'
        }
    }
    It 'lists every failing job' {
        $r = Get-JobResult @()
        $r.verdict | Should Be 'FAIL'
        foreach ($j in Get-ExpectedJobs) { $r.detail | Should Match ([regex]::Escape("$j is missing")) }
    }
    It 'says of a rarer job that it was not due, and does not judge it' {
        $jobs = @(New-Jobs)
        $jobs[0].intervalSeconds = 86400; $jobs[0].lastSuccessUtc = $null; $jobs[0].status = ''
        $r = Get-JobResult $jobs 60
        $r.verdict | Should Be 'PASS'
        $r.detail | Should Match ([regex]::Escape("$($jobs[0].name) on $($jobs[0].table) not due in this run"))
        $r.detail | Should Not Match 'never'
        $none = @(New-Jobs | ForEach-Object { $_.intervalSeconds = 86400; $_.lastSuccessUtc = $null; $_.status = ''; $_ })
        (Get-JobResult $none 60).verdict | Should Be 'NOT CHECKED'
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
    It 'knows the ids of the two built-in alarm rules it looks for' {
        Get-SystemRuleUuid 'sys.comm_lost' | Should Be '8bac8370-cad7-5df1-b5e0-a9d21f6886df'
        Get-SystemRuleUuid 'sys.line_down' | Should Be '873d5ff1-3a78-5ecb-a801-770efd725597'
    }
    function New-Alarm($rule, $device, $start, $clear) {
        $c = $null; if ($null -ne $clear) { $c = At $clear }
        [pscustomobject]@{ ruleId = (Get-SystemRuleUuid $rule); kind = $(if ($rule -eq 'sys.comm_lost') { 'comm_loss' } else { 'system' }); device = $device; startedUtc = (At $start); clearedUtc = $c }
    }
    $off = [pscustomobject]@{ id = 5; day = 1; kind = 'meter'; unit = 11; status = 'done'; recovered = $true; note = ''
        startedUtc = (Format-Utc (At 10)); restoredUtc = (Format-Utc (At 40)); recoveredUtc = (Format-Utc (At 41)) }
    It 'wants one alarm for a meter that was off, raised in the drill and cleared after it' {
        $good = New-Alarm 'sys.comm_lost' 'mtr-11' 10.5 40.2
        (Test-DrillAlarm -Drill $off -Alarms @($good) -Limits $lim).verdict | Should Be 'PASS'
        foreach ($rows in @(), @((New-Alarm 'sys.comm_lost' 'mtr-12' 10.5 40.2)), @((New-Alarm 'sys.comm_lost' 'mtr-11' 60 61)), @((New-Alarm 'sys.comm_lost' 'mtr-11' 10.5 $null)),
            @((New-Alarm 'sys.comm_lost' 'mtr-11' 10.5 20)), @((New-Alarm 'sys.comm_lost' 'mtr-11' 10.5 300)), @($good, (New-Alarm 'sys.comm_lost' 'mtr-11' 20 40.3))) {
            (Test-DrillAlarm -Drill $off -Alarms @($rows) -Limits $lim).verdict | Should Be 'FAIL'
        }
        (Test-DrillAlarm -Drill $off -Alarms $null -Limits $lim).verdict | Should Be 'NOT CHECKED'
    }
    It 'takes the alarm of the "Communication loss" rule an installed EMS carries, not only the built-in one' {
        # With such a rule in the database the alarm engine leaves the built-in comm_lost rule out.
        $a = New-Alarm 'sys.comm_lost' 'mtr-11' 10.5 40.2; $a.ruleId = '96c5fee5-e916-4320-a1d5-48bedfdb89dd'
        (Test-DrillAlarm -Drill $off -Alarms @($a) -Limits $lim).verdict | Should Be 'PASS'
        $a.kind = 'stale'
        (Test-DrillAlarm -Drill $off -Alarms @($a) -Limits $lim).verdict | Should Be 'FAIL'
    }
    It 'fails an alarm raised too late: after the notice limit and the slack, or after the meter answered' {
        $s = { param($raised) (Test-DrillAlarm -Drill $off -Alarms @(New-Alarm 'sys.comm_lost' 'mtr-11' $raised 41.5) -Limits $lim) }
        # 30 s to notice and 120 s slack after the meter went silent at minute 10; it answers again at minute 40
        (& $s (10 + 149 / 60)).verdict | Should Be 'PASS'
        (& $s (10 + 151 / 60)).verdict | Should Be 'FAIL'
        $late = & $s 39
        $late.verdict | Should Be 'FAIL'
        $late.detail | Should Match 'more than 150 s after'
        $short = $off.PSObject.Copy(); $short.restoredUtc = Format-Utc (At 11); $short.recoveredUtc = Format-Utc (At 12)
        $after = Test-DrillAlarm -Drill $short -Alarms @(New-Alarm 'sys.comm_lost' 'mtr-11' 11.5 12.5) -Limits $lim
        $after.verdict | Should Be 'FAIL'
        $after.detail | Should Match 'after the meters were answering again'
    }
    It 'fails a line down alarm raised too late' {
        $n = $off.PSObject.Copy(); $n.kind = 'network'; $n.unit = $null
        $s = { param($raised) (Test-DrillAlarm -Drill $n -Alarms @(New-Alarm 'sys.line_down' '' $raised 41.5) -Limits $lim) }
        (& $s (10 + 419 / 60)).verdict | Should Be 'PASS'
        (& $s (10 + 421 / 60)).verdict | Should Be 'FAIL'
        $n.restoredUtc = Format-Utc (At 16); $n.recoveredUtc = Format-Utc (At 17)
        (Test-DrillAlarm -Drill $n -Alarms @(New-Alarm 'sys.line_down' '' 16.5 17.5) -Limits $lim).verdict | Should Be 'FAIL'
    }
    It 'wants the line down alarm in the network drill' {
        $n = $off.PSObject.Copy(); $n.kind = 'network'; $n.unit = $null
        (Test-DrillAlarm -Drill $n -Alarms @((New-Alarm 'sys.line_down' '' 14 40.2)) -Limits $lim).verdict | Should Be 'PASS'
        (Test-DrillAlarm -Drill $n -Alarms @() -Limits $lim).verdict | Should Be 'FAIL'
        $n.restoredUtc = Format-Utc (At 12); $n.recoveredUtc = Format-Utc (At 13)
        (Test-DrillAlarm -Drill $n -Alarms @() -Limits $lim).verdict | Should Be 'NOT CHECKED'
    }
    It 'asks for no alarm in the other drills, and judges none that did not run' {
        $d = $off.PSObject.Copy(); $d.kind = 'api'
        Test-DrillAlarm -Drill $d -Alarms @() -Limits $lim | Should Be $null
        $d.kind = 'meter'; $d.status = 'skipped'
        (Test-DrillAlarm -Drill $d -Alarms @() -Limits $lim).verdict | Should Be 'NOT CHECKED'
    }
    function New-ApiSamples([string[]]$pids) { $i = 0; @($pids | ForEach-Object { $i++; [pscustomobject]@{ utc = (At $i); apipid = $_ } }) }
    It 'fails when the API restarted more often than the drills asked' {
        $d = @([pscustomobject]@{ kind = 'api'; startedUtc = (Format-Utc (At 1)); restarts = 0 })
        (Test-ApiRestarts -Samples (New-ApiSamples '10', '10', '', '22') -Drills $d).verdict | Should Be 'PASS'
        (Test-ApiRestarts -Samples (New-ApiSamples '10', '22', '31') -Drills $d).verdict | Should Be 'FAIL'
        (Test-ApiRestarts -Samples @() -Drills $d).verdict | Should Be 'NOT CHECKED'
    }
    It 'says NOT CHECKED for a hole of over 5 minutes in the samples, except in the power drill' {
        $some = @(0..10 + 30..60 | ForEach-Object { [pscustomobject]@{ utc = (At $_) } })
        $a = @{ Samples = $some; StartUtc = (At 0); EndUtc = (At 60); Limits = $lim }
        $r = Test-SampleHoles @a -Drills @()
        $r.verdict | Should Be 'NOT CHECKED'
        $r.detail | Should Match '20 min'
        $p = [pscustomobject]@{ kind = 'power'; status = 'done'; startedUtc = (Format-Utc (At 10)); restoredUtc = (Format-Utc (At 30)); recoveredUtc = (Format-Utc (At 30)) }
        (Test-SampleHoles @a -Drills @($p)).verdict | Should Be 'PASS'
        (Test-SampleHoles -Samples $some -StartUtc (At 0) -EndUtc (At 75) -Limits $lim -Drills @($p)).verdict | Should Be 'NOT CHECKED'
    }
    It 'tries a question up to 5 times, then gives up' {
        $script:calls = 0
        Invoke-Retry -Tries 5 -WaitSeconds 0 -Action { $script:calls++; if ($script:calls -lt 3) { throw 'slow' }; 'answer' } | Should Be 'answer'
        $script:calls | Should Be 3
        $script:calls = 0
        { Invoke-Retry -Tries 5 -WaitSeconds 0 -Action { $script:calls++; throw 'slow' } } | Should Throw
        $script:calls | Should Be 5
    }
    It 'names every difference between the timed jobs of the database and this version' {
        @(Get-JobDifference @(Get-ExpectedJobs)).Count | Should Be 0
        $d = @(Get-JobDifference (@(Get-ExpectedJobs | Select-Object -Skip 1) + 'new_job')) -join '; '
        $d | Should Be 'ems_energy_recent_job is missing; new_job is not expected'
    }
    It 'refuses a server that holds another database' {
        @(Get-OtherDatabaseProblem @('postgres', 'ems_rehearsal') 'ems_rehearsal').Count | Should Be 0
        Get-OtherDatabaseProblem @('postgres', 'ems_rehearsal', 'ems_site') 'ems_rehearsal' | Should Match 'ems_site'
    }
    It 'says in the result what to do next, the version, when each drill ran and each continuation' {
        $drills = @([pscustomobject]@{ id = 1; day = 1; kind = 'cable'; unit = $null; startedUtc = (Format-Utc (At 1)); restoredUtc = (Format-Utc (At 2)); recoveredUtc = (Format-Utc (At 3)); note = 'confirmed by a person' })
        $info = @{ Mode = 'Real'; Version = 'v9.9.9'; Drills = $drills; Resumes = @([pscustomobject]@{ utc = (Format-Utc (At 5)); awaySeconds = 600 }); Disk = 'disk text' }
        $t = New-ResultText -Checks @(New-Check a a 'FAIL') -Info $info -Limits $lim
        $t | Should Match 'Do not start the pilot. Send this folder to the developer.'
        $t | Should Match 'EMS version: v9.9.9'
        $t | Should Match 'All times are UTC'
        $t | Should Match '\| 1 \| network cable unplugged \(by a person\) \| 2027-01-01T09:01:00.000Z \| 2027-01-01T09:02:00.000Z \| 2027-01-01T09:03:00.000Z \| confirmed by a person \|'
        $t | Should Match '2027-01-01T09:05:00.000Z: continued after 10 min away'
        $t | Should Match 'disk text'
        New-ResultText -Checks @(New-Check a a 'NOT CHECKED') -Info @{ Mode = 'Real' } -Limits $lim | Should Match 'Do not start the pilot until'
        New-ResultText -Checks @(New-Check a a 'PASS') -Info @{ Mode = 'Real' } -Limits $lim | Should Not Match 'Do not start'
    }
    It 'asks for the power readings too, not only the energy counters' {
        $q = Get-ReadingsQuery -Table 'sample' -Key 'p_total' -InRun "time >= 'a'"
        $q | Should Match 'FROM sample c JOIN tag t'
        $q | Should Match "t.key = 'p_total' AND c.quality = 0 AND c.time >= 'a'"
        (Test-Gaps -Id 'gaps-power' -Name 'x' -Gaps @() -PerDevice @() -Drills @() -Meters 10 -StartUtc (At 0) -EndUtc (At 60) -Limits $lim).id | Should Be 'gaps-power'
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
            $out | Should Match 'Not checked in a dry run: the database service, that the database is on this PC, other databases on the server'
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

Describe 'the words of the guide' {
    It 'asks for the words that the result file uses' {
        $g = Get-Content -LiteralPath (Join-Path $PSScriptRoot '..\..\docs\ops\rehearsal.md') -Raw -Encoding UTF8
        $g | Should Match 'Rehearsal result: PASS'
        $g | Should Not Match '`OVERALL` is `PASS`'
        $g | Should Match 'or to work out the result again after the end of the run'
    }
}

Describe 'the examples' {
    It 'never fill in the PC name for the person, in the script or in the guide' {
        foreach ($f in 'rehearsal.ps1', '..\..\docs\ops\rehearsal.md') {
            Get-Content -LiteralPath (Join-Path $PSScriptRoot $f) -Raw -Encoding UTF8 | Should Not Match '-ConfirmComputerName\s+\$'
        }
    }
}

Describe 'continuing a run' {
    It 'marks a continuation after the end of the run apart from one during it' {
        $lim = Get-DefaultLimits
        foreach ($case in @(@($null, $false), @((Format-Utc (At 50)), $true))) {
            $state = [pscustomobject]@{ lastHeartbeatUtc = (Format-Utc (At 55)); drills = @(); unplannedRestarts = @(); endUtc = $case[0] }
            $null = Resolve-Resume -State $state -NowUtc (At 60) -BootUtc (At 0)
            $state.resumes[0].afterEnd | Should Be $case[1]
        }
        $r = @([pscustomobject]@{ utc = (Format-Utc (At 20)); awaySeconds = 120; afterEnd = $false }, [pscustomobject]@{ utc = (Format-Utc (At 90)); awaySeconds = 600; afterEnd = $true })
        $t = New-ResultText -Checks @(New-Check a a 'PASS') -Info @{ Mode = 'Real'; Resumes = $r } -Limits $lim
        $t | Should Match 'continued after 2 min away, during the run'
        $t | Should Match 'continued after 10 min away, after the end of the run, to work out the result again'
    }
    It 'asks for another database once the database answers, before any service is stopped' {
        $script:asked = 0
        $names = { $script:asked++; if ($script:asked -lt 3) { throw 'starting up' }; 'postgres'; 'ems_rehearsal'; 'shop' }
        $a = @{ Mode = 'Real'; Ended = $false; Database = 'ems_rehearsal'; Names = $names; ServiceProblem = { $null }; Tries = 5; WaitSeconds = 0 }
        Get-ResumeServerProblem @a | Should Match 'also holds shop'
        $script:asked | Should Be 3
        $a.Names = { 'postgres'; 'ems_rehearsal' }
        Get-ResumeServerProblem @a | Should Be $null
        $a.ServiceProblem = { 'wrong service' }
        Get-ResumeServerProblem @a | Should Be 'wrong service'
        $a.Names = { throw 'down' }
        { Get-ResumeServerProblem @a } | Should Throw 'down'
    }
    It 'says that it waits for the database, before the first ask and after each failed one' {
        $script:asked = 0; $script:waits = @()
        $null = Get-ResumeServerProblem -Mode Real -Ended $false -Database ems_rehearsal -ServiceProblem { $null } -Tries 5 -WaitSeconds 0 `
            -Names { $script:asked++; if ($script:asked -lt 3) { throw 'starting up' }; 'ems_rehearsal' } -OnWait { param($try) $script:waits += $try }
        ($script:waits -join ',') | Should Be '0,1,2'
        Get-Content -LiteralPath (Join-Path $PSScriptRoot 'rehearsal.ps1') -Raw | Should Match 'waiting for the database. Do not close this window'
    }
    It 'does not ask in a simulated run, or once no service will be stopped any more' {
        $a = @{ Mode = 'Simulated'; Ended = $false; Database = 'ems_rehearsal'; Names = { throw 'asked' }; ServiceProblem = { 'asked' }; Tries = 1; WaitSeconds = 0 }
        Get-ResumeServerProblem @a | Should Be $null
        $a.Mode = 'Real'; $a.Ended = $true
        Get-ResumeServerProblem @a | Should Be $null
    }
    It 'makes that check in the script after the services are put back and before the first drill' {
        $s = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'rehearsal.ps1') -Raw
        $put = $s.IndexOf('Restore-All $r.Restore')
        $ask = $s.IndexOf('Get-ResumeServerProblem -Mode')
        # the only place that stops a service is in the drill steps, which the loop calls
        $stop = $s.IndexOf('while ($true)')
        $put | Should BeGreaterThan 0
        $ask | Should BeGreaterThan $put
        $stop | Should BeGreaterThan $ask
        $s | Should Match 'if \(\$problem\) \{ throw \$problem \}'
    }
}

# The next tests run pieces of the script itself, taken out of it, with stand-ins for everything they would read.
# Nothing is started, stopped or asked on this PC.
Describe 'the script makes its checks and obeys them' {
    $ast = [Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot 'rehearsal.ps1'), [ref]$null, [ref]$null)
    function Find-InScript([scriptblock]$Where) { @($ast.FindAll($Where, $true)) }

    function Invoke-GuardList([string]$Mode, [bool]$Resume, [string]$StartedOn) {
        $f = @(Find-InScript { param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Get-GuardList' })[0]
        . ([scriptblock]::Create($f.Extent.Text))
        function Get-CimInstance { }
        function Get-PortUser { }
        function Read-IfPresent { }
        function Get-ThisServiceProblem { 'the stand-in service problem' }
        $mode = $Mode; $state = [pscustomobject]@{ computerName = $StartedOn }
        $siteArgs = New-Settings; $Days = 7; $ConfirmComputerName = $env:COMPUTERNAME; $ApiPort = 3000; $ControlPort = 5021; $SimPort = 5020; $InstallFolder = 'C:\no\such\folder'
        (Get-GuardList) -join ' | '
    }
    It 'asks for the service check on the first start of a real run, and takes its answer' {
        Invoke-GuardList Real $false $env:COMPUTERNAME | Should Match 'the stand-in service problem'
    }
    It 'refuses -Resume on another PC than the one the run started on' {
        Invoke-GuardList Real $true 'ANOTHER-PC' | Should Match 'this run was started on another PC'
        Invoke-GuardList Real $true $env:COMPUTERNAME | Should Not Match 'another PC'
    }

    function Invoke-FirstStartCheck([string[]]$Databases) {
        $if = @(Find-InScript { param($n) $n -is [Management.Automation.Language.IfStatementAst] -and
                $n.Clauses[0].Item1.Extent.Text -eq '$mode -eq ''Real''' -and $n.Extent.Text -match 'Get-OtherDatabaseProblem' })
        $if.Count | Should Be 1
        function Invoke-Sql { $rows = @(); foreach ($d in $Databases) { $rows += , @($d) }; return , $rows }
        $mode = 'Real'; $Database = 'ems_rehearsal'
        . ([scriptblock]::Create($if[0].Extent.Text))
    }
    It 'refuses to start when the server holds another database, before the simulator is started' {
        { Invoke-FirstStartCheck 'postgres', 'ems_rehearsal', 'shop' } | Should Throw 'also holds shop'
        { Invoke-FirstStartCheck 'postgres', 'ems_rehearsal' } | Should Not Throw
        $s = $ast.Extent.Text
        $ask = $s.IndexOf('Get-OtherDatabaseProblem $names')
        $ask | Should BeGreaterThan 0
        $s.IndexOf('        Start-Sim', $ask) | Should BeGreaterThan $ask
    }

    function Invoke-ResumeCheck([string]$ServiceAnswer, [string[]]$Databases, $EndUtc) {
        $set = @(Find-InScript { param($n) $n -is [Management.Automation.Language.AssignmentStatementAst] -and $n.Right.Extent.Text -match '^Get-ResumeServerProblem' })
        $set.Count | Should Be 1
        $use = @(Find-InScript { param($n) $n -is [Management.Automation.Language.IfStatementAst] -and $n.Clauses[0].Item1.Extent.Text -eq '$problem' })
        $use.Count | Should Be 1
        function Invoke-Sql { $rows = @(); foreach ($d in $Databases) { $rows += , @($d) }; return , $rows }
        function Get-ThisServiceProblem { $ServiceAnswer }
        function Log { }
        $mode = 'Real'; $Database = 'ems_rehearsal'; $state = [pscustomobject]@{ startUtc = '2027-01-01T09:00:00.000Z'; endUtc = $EndUtc }
        . ([scriptblock]::Create($set[0].Extent.Text + "`n" + $use[0].Extent.Text))
    }
    It 'asks for the service and the other databases again on -Resume, and stops on either answer' {
        { Invoke-ResumeCheck 'the stand-in service problem' 'ems_rehearsal' $null } | Should Throw 'the stand-in service problem'
        { Invoke-ResumeCheck '' @('ems_rehearsal', 'shop') $null } | Should Throw 'also holds shop'
        { Invoke-ResumeCheck '' 'ems_rehearsal' $null } | Should Not Throw
    }

    # the script's own function for one query, with a stand-in psql that writes down what it was given
    function Invoke-ScriptSql([string]$Dir) {
        $f = @(Find-InScript { param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Invoke-Sql' })[0]
        . ([scriptblock]::Create($f.Extent.Text))
        Set-Content -LiteralPath "$Dir\psql.ps1" -Value "Set-Content -LiteralPath '$Dir\seen' -Value `"hostaddr=`$env:PGHOSTADDR`"; exit 0"
        Set-Content -LiteralPath "$Dir\pw" -Value 'x'
        $RunFolder = $Dir; $DbPasswordFile = "$Dir\pw"; $PsqlPath = "$Dir\psql.ps1"; $DbHost = '127.0.0.1'; $DbPort = 5432; $DbUser = 'ems'; $Database = 'ems_rehearsal'
        $null = Invoke-Sql 'SELECT 1;'
        Get-Content -LiteralPath "$Dir\seen"
    }
    It 'does not let PGHOSTADDR send a query to another server, and puts it back' {
        $d = Join-Path $env:TEMP ('e2a-' + [guid]::NewGuid()); $null = New-Item -ItemType Directory -Path $d
        $old = $env:PGHOSTADDR
        try {
            $env:PGHOSTADDR = '192.0.2.1'
            Invoke-ScriptSql $d | Should Be 'hostaddr='
            $env:PGHOSTADDR | Should Be '192.0.2.1'
            Remove-Item Env:\PGHOSTADDR
            Invoke-ScriptSql $d | Should Be 'hostaddr='
            (Test-Path Env:\PGHOSTADDR) | Should Be $false
        } finally {
            if ($null -eq $old) { Remove-Item Env:\PGHOSTADDR -ErrorAction SilentlyContinue } else { $env:PGHOSTADDR = $old }
            Remove-Item -LiteralPath $d -Recurse -Force
        }
    }
}

Describe 'the database service and the database port' {
    $parents = @{ 7152 = 5008; 23 = 16; 16 = 5008; 5008 = 1372; 900 = 1; 1 = 900 }
    $of = { param($id) $parents[[int]$id] }
    $a = @{ Name = 'pg'; Port = 5432; ServiceProcessId = 5008; ParentOf = $of }
    It 'accepts the service whose process started the listener, also through a command shell' {
        Get-DbServiceProblem @a -ListenerIds 7152 | Should Be $null
        Get-DbServiceProblem @a -ListenerIds 23 | Should Be $null
    }
    It 'refuses another server, a service that is not running and a port nobody listens on' {
        Get-DbServiceProblem @a -ListenerIds 900 | Should Match "'pg' is not the database server on port 5432"
        Get-DbServiceProblem @a -ListenerIds @() | Should Match 'nothing listens on port 5432'
        Get-DbServiceProblem -Name pg -Port 5432 -ServiceProcessId 0 -ListenerIds 7152 -ParentOf $of | Should Match "no running Windows service 'pg'"
    }
    It 'refuses when any listener on the port is another server' {
        Get-DbServiceProblem @a -ListenerIds 7152, 900 | Should Match 'is not the database server'
        Get-DbServiceProblem @a -ListenerIds 7152, 23 | Should Be $null
    }
    # the script's own function, taken out of the script, under strict mode; it only reads services, ports and processes
    function Invoke-ThisServiceCheck([string]$DbService, [int]$DbPort) {
        $ast = [Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot 'rehearsal.ps1'), [ref]$null, [ref]$null)
        $f = @($ast.FindAll({ param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Get-ThisServiceProblem' }, $true))[0]
        . ([scriptblock]::Create($f.Extent.Text))
        Set-StrictMode -Version Latest
        $ErrorActionPreference = 'Stop'
        Get-ThisServiceProblem
    }
    It 'says in plain words that a service which does not exist is not there' {
        Invoke-ThisServiceCheck 'no-such-service-e2a' 5432 | Should Match "no running Windows service 'no-such-service-e2a'"
    }
    It 'refuses a port that another server listens on' {
        $l = New-Object Net.Sockets.TcpListener([Net.IPAddress]::Loopback, 0)
        $l.Start()
        try { Invoke-ThisServiceCheck 'RpcSs' $l.LocalEndpoint.Port | Should Match "'RpcSs' is not the database server on port" }
        finally { $l.Stop() }
    }
    It 'refuses a real run against a database on another computer' {
        foreach ($h in '127.0.0.1', 'localhost') { Get-Problems -Settings @{ DbHost = $h } | Should Not Match 'this PC' }
        Get-Problems -Settings @{ DbHost = 'dbserver.example.invalid' } | Should Match "the database must be on this PC \(-DbHost 127.0.0.1 or localhost\), not 'dbserver.example.invalid'"
    }
    It 'refuses a real run for it' {
        Get-Problems -Change @{ DbServiceProblem = 'the service is another one' } | Should Match 'the service is another one'
    }
}

Describe 'the script reads database rows' {
    # these return their rows as one array: piped straight on, the next step would get all rows as one
    It 'never pipes a database answer on before putting it in a variable or brackets' {
        $ast = [Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot 'rehearsal.ps1'), [ref]$null, [ref]$null)
        $bad = @($ast.FindAll({ param($n) $n -is [Management.Automation.Language.PipelineAst] -and $n.PipelineElements.Count -gt 1 -and
                    $n.PipelineElements[0] -is [Management.Automation.Language.CommandAst] -and
                    'Invoke-Sql', 'Get-TimedJobs', 'Get-ForeignList' -contains $n.PipelineElements[0].GetCommandName() }, $true))
        (@($bad | ForEach-Object { $_.Extent.StartLineNumber }) -join ', ') | Should Be ''
    }
}

Describe 'the script and ports in use' {
    $script = Join-Path $PSScriptRoot 'rehearsal.ps1'
    It 'refuses and sends nothing when something already listens on the control port' {
        $d = Join-Path $env:TEMP ('e2a-' + [guid]::NewGuid()); $null = New-Item -ItemType Directory -Path "$d\config"
        Set-Content -LiteralPath "$d\config\api.env" -Value 'DATABASE_URL=postgres://ems@127.0.0.1:5432/ems_rehearsal'
        $other = New-Object Net.Sockets.TcpListener([Net.IPAddress]::Loopback, 39421)
        $other.Start()
        try {
            $out = (& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $script -Database ems_rehearsal -InstallFolder $d -SimPort 39420 -ControlPort 39421) -join "`n"
            $LASTEXITCODE | Should Be 2
            $out | Should Match 'port 39421 is already used'
            $other.Pending() | Should Be $false
        } finally { $other.Stop(); Remove-Item -LiteralPath $d -Recurse -Force }
    }
    It 'says the same, clearly, for an empty and a damaged latest.txt' {
        $data = Join-Path $env:TEMP ('e2a-' + [guid]::NewGuid()); $null = New-Item -ItemType Directory -Path "$data\QtecEMS-Rehearsal"
        $old = $env:ProgramData
        try {
            $env:ProgramData = $data
            $said = @()
            foreach ($text in '', ([string][char]0 * 60), 'C:\no\such\folder') {
                [IO.File]::WriteAllText("$data\QtecEMS-Rehearsal\latest.txt", $text)
                $out = (& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $script -Resume) -join ''
                $LASTEXITCODE | Should Be 2
                $said += $out
            }
            $said[0] | Should Match 'latest\.txt names no run folder.*-RunFolder'
            $said[1] | Should Be $said[0]
            $said[2] | Should Be $said[0]
        } finally { $env:ProgramData = $old; Remove-Item -LiteralPath $data -Recurse -Force }
    }
    It 'finds a run in a folder with letters like u with two dots' {
        $u = [string][char]0x00FC
        $data = Join-Path $env:TEMP ("e2a-$u-" + [guid]::NewGuid()); $run = "$data\QtecEMS-Rehearsal\run"
        $null = New-Item -ItemType Directory -Path $run
        Set-Content -LiteralPath "$run\state.json" -Value '{"finished": true}'
        Set-Content -LiteralPath "$run\result.json" -Value '{"overall": "PASS"}'
        $old = $env:ProgramData
        try {
            $env:ProgramData = $data
            Write-Flushed "$data\QtecEMS-Rehearsal\latest.txt" "$run`r`n"
            $null = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $script -Resume
            $LASTEXITCODE | Should Be 0
        } finally { $env:ProgramData = $old; Remove-Item -LiteralPath $data -Recurse -Force }
    }
    It 'returns the saved result of a finished run, not 0' {
        $d = Join-Path $env:TEMP ('e2a-' + [guid]::NewGuid()); $null = New-Item -ItemType Directory -Path $d
        Set-Content -LiteralPath "$d\state.json" -Value '{"finished": true}'
        try {
            foreach ($case in @(@('FAIL', 1), @('INCOMPLETE', 1), @('PASS', 0))) {
                Set-Content -LiteralPath "$d\result.json" -Value "{`"overall`": `"$($case[0])`"}"
                $out = (& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $script -Resume -RunFolder $d) -join "`n"
                $LASTEXITCODE | Should Be $case[1]
                $out | Should Match $case[0]
            }
            foreach ($broken in ([string][char]0 * 80), '', $null) {
                if ($null -eq $broken) { Remove-Item -LiteralPath "$d\result.json" } else { [IO.File]::WriteAllText("$d\result.json", $broken) }
                $out = (& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $script -Resume -RunFolder $d) -join ' '
                $LASTEXITCODE | Should Be 1
                $out | Should Match 'result\.json is missing or damaged'
            }
        } finally { Remove-Item -LiteralPath $d -Recurse -Force }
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

    # Stand-ins for the meter simulator (notes the commands it got) and for psql, so a run can be continued
    # with no database, API or collector. All of it is on ports of 127.0.0.1 that nothing else uses.
    $tools = New-Temp
    Add-Type -OutputType ConsoleApplication -OutputAssembly "$tools\fakesim.exe" -TypeDefinition @'
using System; using System.IO; using System.Net; using System.Net.Sockets; using System.Threading;
class Program {
    static void Main(string[] a) {
        string control = "", state = "";
        for (int i = 0; i + 1 < a.Length; i++) { if (a[i] == "-control") control = a[i + 1]; if (a[i] == "-state") state = a[i + 1]; }
        string log = Path.Combine(Path.GetDirectoryName(state), "sim-commands");
        TcpListener l = new TcpListener(IPAddress.Loopback, int.Parse(control.Split(':')[1])); l.Start();
        DateTime until = DateTime.UtcNow.AddSeconds(90);
        while (DateTime.UtcNow < until) {
            if (!l.Pending()) { Thread.Sleep(50); continue; }
            using (TcpClient c = l.AcceptTcpClient()) {
                string line = new StreamReader(c.GetStream()).ReadLine();
                File.AppendAllText(log, line + Environment.NewLine);
                StreamWriter w = new StreamWriter(c.GetStream()); w.Write("ok\n"); w.Flush();
                if (line == "q") return;
            }
        }
    }
}
'@
    Add-Type -OutputType ConsoleApplication -OutputAssembly "$tools\fakepsql.exe" -TypeDefinition @'
using System; using System.IO;
class Program {
    static void Main(string[] a) {
        var q = File.ReadAllText(a[Array.IndexOf(a, "-f") + 1]);
        if (q.Contains("count(") && !q.Contains("OVER ()")) Console.WriteLine("0"); // a list of rows is empty
    }
}
'@

    function New-CaseDrill($id, $kind, $status, $started) {
        [ordered]@{ id = $id; kind = $kind; day = 1; offsetMin = 0; durationMin = 60; manual = ($kind -eq 'cable'); status = $status; startedUtc = $started; restoredUtc = $null; recoveredUtc = $null; recovered = $false; note = ''; unit = $null; powerCut = $null }
    }
    # writes a run that is under way into a new folder and continues it with -Resume
    function Start-Case([object[]]$Drills, [double]$MaxRunMinutes, [double]$MinutesPerDay = 0.1, $EndUtc, [string]$ServiceHook) {
        $d = New-Temp
        $null = New-Item -ItemType Directory -Path "$d\install\config"
        Set-Content -LiteralPath "$d\install\config\site.yaml" -Value (New-SiteConfigText -InstallFolder "$d\install" -Database ems_rehearsal -DbHost 127.0.0.1 -DbPort 39434 -DbUser ems -DbPasswordFile "$d\db-password.txt" -Meters 10 -SimPort 39430 -HealthPort 39433) -Encoding UTF8
        Set-Content -LiteralPath "$d\install\config\api.env" -Value "DATABASE_URL=postgres://ems@127.0.0.1:39434/ems_rehearsal`nAPI_PORT=39432"
        Set-Content -LiteralPath "$d\db-password.txt" -Value 'not-a-password'
        $now = [datetime]::UtcNow
        $hook = ''
        if ($ServiceHook) { $hook = "$d\hook.ps1"; Set-Content -LiteralPath $hook -Value $ServiceHook.Replace('LOG', "$d\hook.log") }
        $state = [ordered]@{ mode = 'Simulated'; computerName = $env:COMPUTERNAME; startUtc = (Format-Utc $now.AddHours(-1)); endUtc = $EndUtc; finished = $false
            lastHeartbeatUtc = (Format-Utc $now); markA = [ordered]@{ done = $true; wh = $null }; markB = [ordered]@{ done = $true; wh = $null }; unplannedRestarts = @()
            settings = [ordered]@{ Database = 'ems_rehearsal'; InstallFolder = "$d\install"; Days = 2; Meters = 10; ApiPort = 39432; HealthPort = 39433; SimPort = 39430; ControlPort = 39431
                SimExe = "$tools\fakesim.exe"; PsqlPath = "$tools\fakepsql.exe"; DbHost = '127.0.0.1'; DbUser = 'ems'; DbPasswordFile = "$d\db-password.txt"; ServiceHook = $hook
                MinutesPerDay = $MinutesPerDay; MaxRunMinutes = $MaxRunMinutes; MaxMemoryMB = 1024; StepTimeoutSeconds = 60; DbPort = 39434 }
            limits = [ordered]@{ SettleMinutes = 0; SampleSeconds = 2; EnergyRetrySeconds = 0 }
            drills = @($Drills) }
        if (-not $EndUtc) { $state.markB = $null }
        Set-Content -LiteralPath (Join-Path $d 'state.json') -Value ($state | ConvertTo-Json -Depth 6) -Encoding UTF8
        Set-Content -LiteralPath (Join-Path $d 'api-login.dat') -Value 'stands-for-the-saved-login'
        return @{ Dir = $d; Run = (Start-TestShell $d 'run' "& '$script' -Resume -RunFolder '$d'; exit `$LASTEXITCODE") }
    }
    function Remove-Case($c) {
        if (-not $c.Run.HasExited) { $c.Run.Kill(); $c.Run.WaitForExit() }
        Start-Sleep -Milliseconds 500; Remove-Item -LiteralPath $c.Dir -Recurse -Force
    }
    # The run that was found using 62 GB: a hand step nobody confirms, another hand drill behind it, no end.
    It 'the run with a hand step nobody confirms skips it and ends at the total time limit' {
        $c = Start-Case -Drills @((New-CaseDrill 1 'cable' 'waiting' (Format-Utc ([datetime]::UtcNow.AddHours(-1)))), (New-CaseDrill 2 'cable' 'pending' $null)) -MaxRunMinutes 60.25
        try {
            Wait-Exit $c.Run 90 | Should Be 3
            $log = Get-Content -LiteralPath (Join-Path $c.Dir 'rehearsal.log') -Raw
            $log | Should Match 'drill 1: skipped, nobody confirmed'
            $log | Should Match ([regex]::Escape((Get-ConfirmCommand $script $c.Dir)))
            $log | Should Match 'total time limit'
            @(Get-Content -LiteralPath (Join-Path $c.Dir 'sim-commands')) -contains 'q' | Should Be $true
        } finally { Remove-Case $c }
    }
    It 'starts a stopped service again when the run ends early, and said first what it stops' {
        $c = Start-Case -Drills @((New-CaseDrill 1 'collector' 'pending' $null)) -MaxRunMinutes 0.001 -MinutesPerDay 0.25 `
            -ServiceHook 'param($what, $kind) Add-Content -LiteralPath ''LOG'' -Value "$what $kind"; $true'
        try {
            Wait-Exit $c.Run 90 | Should Be 3
            (@(Get-Content -LiteralPath (Join-Path $c.Dir 'hook.log')) -join ', ') | Should Be 'stop collector, start collector'
            $log = Get-Content -LiteralPath (Join-Path $c.Dir 'rehearsal.log') -Raw
            $log | Should Match 'no Windows service is stopped'
            $log | Should Not Match 'every database on this PC'
        } finally { Remove-Case $c }
    }
    It 'deletes the saved login when the run is finished' {
        # stands in for the API: every question gets an empty answer
        $apiDir = New-Temp
        $api = Start-TestShell $apiDir 'api' @"
`$l = New-Object Net.Sockets.TcpListener([Net.IPAddress]::Loopback, 39432); `$l.Start()
Set-Content '$apiDir\ready' 1
`$until = (Get-Date).AddSeconds(90)
while ((Get-Date) -lt `$until) {
    if (-not `$l.Pending()) { Start-Sleep -Milliseconds 50; continue }
    `$c = `$l.AcceptTcpClient(); `$s = `$c.GetStream(); `$r = New-Object IO.StreamReader(`$s)
    while (`$r.ReadLine()) { }
    `$body = '{"devices":[]}'
    `$b = [Text.Encoding]::ASCII.GetBytes("HTTP/1.1 200 OK``r``nContent-Type: application/json``r``nContent-Length: `$(`$body.Length)``r``nConnection: close``r``n``r``n`$body")
    `$s.Write(`$b, 0, `$b.Length); `$s.Flush(); `$c.Close()
}
"@
        for ($i = 0; $i -lt 100 -and -not (Test-Path "$apiDir\ready"); $i++) { Start-Sleep -Milliseconds 200 }
        $c = Start-Case -Drills @() -MaxRunMinutes 120 -EndUtc (Format-Utc ([datetime]::UtcNow))
        # what a power cut can leave at the end of samples.csv: zeros with no line end
        [IO.File]::WriteAllText((Join-Path $c.Dir 'samples.csv'), "utc,up,start,rss,dbup,buffer,dropped,online,api,apipid,apirss,scriptmb`r`n" + ([string][char]0 * 60))
        try {
            Wait-Exit $c.Run 90 | Should Be 1
            $text = Get-Content -LiteralPath (Join-Path $c.Dir 'result.md') -Raw
            $text | Should Match 'Unreadable samples skipped: 1'
            $text | Should Match 'continued after \d+ min away'
            Test-Path -LiteralPath (Join-Path $c.Dir 'api-login.dat') | Should Be $false
        } finally { Remove-Case $c; if (-not $api.HasExited) { $api.Kill(); $api.WaitForExit() }; Remove-Item -LiteralPath $apiDir -Recurse -Force }
    }
    It 'stops without finishing when the energy figures never answer, so -Resume can work it out' {
        $c = Start-Case -Drills @() -MaxRunMinutes 120 -EndUtc (Format-Utc ([datetime]::UtcNow))
        try {
            Wait-Exit $c.Run 90 | Should Be 2
            (Read-RunState (Join-Path $c.Dir 'state.json')).finished | Should Be $false
            Test-Path -LiteralPath (Join-Path $c.Dir 'result.md') | Should Be $false
            Test-Path -LiteralPath (Join-Path $c.Dir 'api-login.dat') | Should Be $true
            Get-Content -LiteralPath (Join-Path $c.Dir 'rehearsal.log') -Raw | Should Match 'Run -Resume'
        } finally { Remove-Case $c }
    }
    Remove-Item -LiteralPath $tools -Recurse -Force
}
