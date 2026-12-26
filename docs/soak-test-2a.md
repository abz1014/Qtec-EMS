# Phase 2a soak test: 8-hour procedure and sign-off

Task T15 (procedure) and T22 (execution). Result of the run goes into `docs/soak-results-2a-<date>.md` (template in section 10).

What the soak proves: the collector, running as a Windows service against four simulated PM5500 meters on one gateway connection, survives a Modbus outage, a 30-minute database outage, a service restart and a PC reboot without crashing, without leaking memory, without losing or duplicating counter readings, and with every tag decoded correctly.

Conventions used below:

- All commands are PowerShell. "Admin PowerShell" means "Run as administrator". Commands that change services need it.
- Times are wall-clock time of this PC with its UTC offset, for example `2026-12-02 09:30:00 +05:00`. Capture them with `Get-Date -Format "yyyy-MM-dd HH:mm:ss zzz"`. The SQL accepts this format directly.
- `T+h:mm` is the time since the start of the run (T+0).
- Paths: repo `D:\Qtec-EMS`, collector module `D:\Qtec-EMS\edge\collector`, soak working folder `C:\ems-soak` (CSV and notes, outside the repo).
- The service is `QtechEmsCollector`, the database service is `postgresql-x64-17`, the health server is `http://127.0.0.1:9108`.
- Never print the database password. Where a command needs it, it reads an environment variable.

## 1. Preconditions

Do all of section 1 before T+0. Tick each box in the results file.

### 1.1 Gate checks (these cover exit items F1 to F3, F7)

Run in `D:\Qtec-EMS\edge\collector`. Needs TimescaleDB installed on the dev PostgreSQL (task T0). If it is not, stop: the soak cannot run either, because the schema needs the extension.

```powershell
cd D:\Qtec-EMS\edge\collector
gofmt -l .                      # expect: no output
go vet ./...                    # expect: no output
go test -race -count=1 ./...    # expect: all ok (DB tests skip without EMS_TEST_DSN)

# Integration suite with a real database, five consecutive runs (F3).
# Use a superuser DSN for the test cluster; set it in this shell only, do not save it anywhere.
$env:EMS_TEST_DSN = "postgres://postgres:<password>@localhost:5432/postgres?sslmode=disable"
1..5 | ForEach-Object { go test -race -count=1 ./test/integration/... ; if ($LASTEXITCODE -ne 0) { "RUN $_ FAILED"; break } }
Remove-Item Env:\EMS_TEST_DSN

# Cross builds (F7)
.\scripts\build.ps1
Get-ChildItem dist | Select-Object Name, Length, LastWriteTime
# expect: collector-windows-amd64.exe, collector-linux-amd64, collector-linux-arm64
```

Replace `<password>` interactively; do not put it in a file or in this document. Save the output (or at least the final `ok` lines) for the results file.

### 1.2 Read-only enforcement (F2)

```powershell
cd D:\Qtec-EMS\edge\collector
go test -race -count=1 -v ./internal/driver/... ./test/simserver/... 2>&1 | Select-String -Pattern "^(--- |ok|FAIL|PASS)"
```

The driver tests cover: reader method set is exactly {ReadRegisters, Close}, function-code parser rejects everything but 3 and 4, a forged function code is refused before any I/O, and the AST scan finds no `Write*` calls. Integration scenario 11 asserts `simserver.WriteAttempts() == 0`. During the soak itself, section 6.4 adds a live spot check.

### 1.3 Services and database

```powershell
Get-Service postgresql-x64-17 | Format-Table Name, Status, StartType
& "C:\Program Files\PostgreSQL\17\bin\psql.exe" -h localhost -U ems -d ems_dev -X -c "SELECT version();" -c "SELECT extversion FROM pg_extension WHERE extname='timescaledb';" -c "SELECT hypertable_name FROM timescaledb_information.hypertables ORDER BY 1;"
```

Expect: PostgreSQL service Running and StartType Automatic, TimescaleDB version returned, hypertables `counter_reading`, `event`, `sample`. `psql` asks for the `ems` password (or use `$env:PGPASSWORD` set from your own secret store for this shell only, then `Remove-Item Env:\PGPASSWORD`).

Start clean. The run window in the SQL checks hides old data, but old counter values higher than the simulator's values cause a `counter_reset` event at T+0. Choose one:

- Preferred: a freshly migrated database (`db\scripts\apply-migrations.ps1` down then up against `ems_dev`). This destroys all data in `ems_dev`; only do it with the owner's approval.
- Otherwise leave the data and accept one `counter_reset` per counter tag per device at T+0 (16 events). Record this in the results file as expected.

### 1.4 Simulator: Modbus Slave (primary) or emssim (fallback)

Primary: Modbus Slave set up exactly as in `docs/modbus-slave-setup.md` (TCP port 502, units 10 to 13, 12 windows, workspace file saved). Check:

- Display > PLC Addresses (Base 1) is on, frequency cell labelled 3110 shows `4248` / `0000` in hex.
- The sample values from the guide's sample values table are loaded for all four units.
- The evaluation or licence time limit of your Modbus Slave version is at least 9 hours. Many evaluation builds disconnect after a few minutes or require a re-connect. If yours does, use emssim for the soak and record that fact (then the block-split step 6.3 uses integration scenario 5 as evidence, see the F-mapping note).
- Set the workspace so Modbus Slave starts connected after the reboot (put a shortcut to the saved workspace `.msw` file in `shell:startup`, and enable Windows auto-logon or be at the PC for T+2:30 to log in). Note the time Modbus Slave is back up after the reboot; comm_fail between boot and that moment is expected.
- Static values: counter registers never change in Modbus Slave. To make the delta query (SQL 7) show movement, increase each kWh counter cell by 100 Wh (low word of 3204 and the other counter registers, big-endian INT64) at each memory sampling, or accept delta = 0 and rely on emssim/integration scenarios for counter behaviour. Record which you did.

Fallback: emssim.

```powershell
cd D:\Qtec-EMS\edge\collector
.\dist\emssim-windows-amd64.exe -listen 127.0.0.1:5020 -units 10,11,12,13
```

(If the build output is named differently, use `go run ./cmd/emssim -listen 127.0.0.1:5020 -units 10,11,12,13`.) Leave this console open: it reads commands on stdin: `o <unit>` toggles that unit offline/online, `r <unit>` resets its counters, `s` prints status. Run it as the same Windows user all day. After the reboot it has to be started again by hand (or by a scheduled task at logon); counters then restart from their initial values, so expect a `counter_reset` per counter tag per device at that point and mark them explained in the results. For emssim copy the config and change the port:

```powershell
Copy-Item D:\Qtec-EMS\edge\collector\config\site.dev.yaml C:\ems-soak\site.soak.yaml
# edit C:\ems-soak\site.soak.yaml: connections[0].port: 5020 ; set templates_dir to an absolute path:
#   templates_dir: D:\Qtec-EMS\edge\collector\templates
```

### 1.5 Collector service

Config: `D:\Qtec-EMS\edge\collector\config\site.dev.yaml` (one connection `sim-gw1` at 127.0.0.1:502, devices `mtr-10` to `mtr-13`, units 10 to 13), or the emssim copy above. Relative paths in the config (buffer, log file, templates) resolve against the config file's folder. Confirm the effective values:

| Setting | Expected for the soak |
|---|---|
| polling.fast / slow / sample_interval | 2 s / 60 s / 60 s (defaults) |
| connection timeout / retries / inter_request_delay | 1000 ms / 2 / defaults |
| database.password_env | `EMS_DB_PASSWORD`, set at Machine scope (a service does not see a user variable) |
| health.listen | `127.0.0.1:9108` |
| buffer.max_size_mb | default or larger; it must not be so small that eviction happens in a 30-minute outage (about 110 rows per minute) |

```powershell
cd D:\Qtec-EMS\edge\collector
[Environment]::GetEnvironmentVariable("EMS_DB_PASSWORD","Machine") -ne $null   # expect True; do not print the value
.\dist\collector-windows-amd64.exe validate -config config\site.dev.yaml        # expect exit 0, 4 devices, 3 blocks each
```

Install as an Automatic service (admin PowerShell). Subcommands per `edge/collector/README.md` (check it if the flag position differs):

```powershell
cd D:\Qtec-EMS\edge\collector
.\dist\collector-windows-amd64.exe install -config D:\Qtec-EMS\edge\collector\config\site.dev.yaml
sc.exe qc QtechEmsCollector            # START_TYPE : 2 AUTO_START
sc.exe qfailure QtechEmsCollector      # FAILURE_ACTIONS should show RESTART
```

Do not start it yet. If `sc.exe qfailure` shows no restart action, fix it before the soak (`sc.exe failure QtechEmsCollector reset= 86400 actions= restart/5000/restart/5000/restart/5000`) and record that you did.

### 1.6 Time sync

```powershell
w32tm /query /status
w32tm /query /source
w32tm /stripchart /computer:pool.ntp.org /samples:3 /dataonly
```

Expect: source is an NTP server (not `Local CMOS Clock`), last successful sync recent, offset under 1 second. Record the output before and after the run. A large step during the run shows up as a `clock_jump` event (SQL 4e); none is expected.

### 1.7 Record versions

```powershell
go version
git -C D:\Qtec-EMS rev-parse HEAD
D:\Qtec-EMS\edge\collector\dist\collector-windows-amd64.exe version
[System.Environment]::OSVersion.VersionString
Get-Service postgresql-x64-17 | Select Name
& "C:\Program Files\PostgreSQL\17\bin\psql.exe" --version
```

Plus: TimescaleDB version (from 1.3), Modbus Slave version (Help > About) or the emssim commit, and the template file revision (all tags `verify: true`, see section 9, F10).

### 1.8 Sampling script and start-up task

Create `C:\ems-soak\soak-sample.ps1` with the content in section 4. Then create the folder and the headers, and dry-run it once with the collector stopped (it must write a row with `up=0` and not throw):

```powershell
New-Item -ItemType Directory -Force C:\ems-soak | Out-Null
# (save the script from section 4 as C:\ems-soak\soak-sample.ps1)
powershell -NoProfile -File C:\ems-soak\soak-sample.ps1 -Once -Label dryrun
Get-Content C:\ems-soak\soak-mem.csv
```

Delete the `dryrun` line from the CSV before T+0 (or just note it).

## 2. Timeline and disruption log

Expected volume, to sanity check the numbers later: 4 meters x 4 counters = 16 `counter_reading` rows per minute (7,680 in 8 h); 4 meters x 24 analog tags (23 register tags + `pf_total_lead`) = 96 `sample` rows per minute (about 46,000 in 8 h); about 110 rows per minute buffered during the database outage, so about 3,300 to 3,500 rows after 30 minutes (`ems_buffer_rows` sum).

| Planned | Step | Action | Section |
|---|---|---|---|
| T-0:10 | Pre-run | all of section 1; start the memory loop | 1, 4 |
| T+0:00 | Start | start the simulator, then start the collector service | 6.1 |
| T+0:30 | Modbus outage | stop Modbus Slave (or emssim `o 10..13`) for 5 min, then restore | 6.2 |
| T+1:00 | PG outage | `Stop-Service postgresql-x64-17` for 30 min, then `Start-Service` | 6.3 |
| T+2:00 | Service restart | `Restart-Service QtechEmsCollector` | 6.4 |
| T+2:30 | Reboot | reboot the PC, resume simulator, check service | 6.5 |
| T+3:00 | PF lead test | flip pf_total to the leading encoding on mtr-11 for 10 min | 6.6 |
| T+3:30 | Block-split test | gap windows in Modbus Slave for 15 min | 6.7 |
| T+4:30 | Failure restart | kill the collector process, service must restart itself | 6.8 |
| T+4:45 to T+8:00 | Idle | only memory sampling; no touching | 6.9 |
| T+8:00 | Stop | final capture, stop, run SQL | 7 |

Steps 6.6 to 6.8 are additions to the plan's timeline. They run in the idle period and exist because exit items F cover them (PF lead and lag, block split, restart on failure). They do not overlap the planned disruptions.

### Disruption log (fill in during the run)

Write each time at the moment it happens. The SQL variable names in the last column are what you pass to `soak_check.sql`.

| # | Event | Planned | Actual start | Actual end | SQL variables | Notes |
|---|---|---|---|---|---|---|
| 0 | Run start (collector started) | T+0:00 | | | `run_start` | set `run_start` 1 minute before this |
| 1 | Modbus outage | T+0:30 / 5 min | | | `modbus_out_start` / `modbus_out_end` | Disconnect to Connect, or `o` toggles |
| 2 | PG outage | T+1:00 / 30 min | | | `pg_out_start` / `pg_out_end` | Stop-Service to Start-Service returned |
| 3 | Service restart | T+2:00 | | | `restart_start` / `restart_end` | command issued to service running again |
| 4 | PC reboot | T+2:30 | | | `reboot_start` / `reboot_end` | Restart-Computer issued to collector `service_start` (query in 7.2) |
| 5 | Simulator back after reboot | | | | note only | time Modbus Slave or emssim answers again |
| 6 | PF lead test | T+3:00 / 10 min | | | note only | |
| 7 | Block-split test | T+3:30 / 15 min | | | `extra_excl_start` / `extra_excl_end` | excluded in case reconfiguring breaks a poll |
| 8 | Process kill | T+4:30 | | | note only | restart time from SCM |
| 9 | Run end (final capture) | T+8:00 | | | `run_end` | set `run_end` 1 minute after |

The gap check excludes windows 1, 3, 4 and 7. The PG outage (2) is deliberately not excluded: counters are timestamped when read, so backfill must fill the whole outage. The process kill (8) is not excluded either: a restart takes seconds, well under the 90 s gap limit. If the collector takes longer than 90 s to come back after the kill, record it and add it as `extra_excl_*` (use the variables only once; pick the longer interruption and justify the other in the results).

## 3. Preparing the capture helper (used at every disruption)

Counters in `/metrics` reset when a process restarts, so just before every stop of the collector you take a snapshot. The script in section 4 does this with `-Once -Label <name>`. Timing rule: the collector enqueues counter rows only at the wall-clock minute tick (about 16 rows within a second or two). If you capture between second 10 and second 50 of a minute and the process stops within a few seconds of the capture, no row is enqueued after your capture and the comparison in section 8 is exact. Combine the capture and the stop in one command line so there is almost no delay (examples in 6.4, 6.5, 6.8).

## 4. Memory and counter sampling script

One-liner for a quick look (prints one CSV line):

```powershell
$m=(Invoke-WebRequest http://127.0.0.1:9108/metrics -UseBasicParsing -TimeoutSec 5).Content; $f={param($n) [double]::Parse(([regex]::Match($m,"(?m)^$n\s+(\S+)").Groups[1].Value),[Globalization.CultureInfo]::InvariantCulture)}; "{0},{1:F0},{2:F0}" -f (Get-Date -Format o),(& $f 'process_resident_memory_bytes'),(& $f 'go_memstats_heap_inuse_bytes')
```

Append that to a file for a single-line logger: `... | Add-Content C:\ems-soak\mem-quick.csv`. The full script below is what the soak uses; it also records the counters needed in section 8. Save as `C:\ems-soak\soak-sample.ps1`:

```powershell
# soak-sample.ps1 : append one CSV row of collector health/memory/counter metrics.
#   -Once -Label x   take one sample now (use before every planned stop)
#   -Loop            sample every 30 minutes on :00 and :30 of the wall clock, forever (Ctrl+C or unregister the task to stop)
param([switch]$Once, [switch]$Loop, [string]$Label = "scheduled", [string]$Csv = "C:\ems-soak\soak-mem.csv")
$ErrorActionPreference = "Stop"
$ci = [Globalization.CultureInfo]::InvariantCulture
function Get-M($text, $re) {      # first matching sample value, or $null
  $mm = [regex]::Match($text, "(?m)^$re\s+(\S+)")
  if ($mm.Success) { [double]::Parse($mm.Groups[1].Value, $ci) } else { $null }
}
function Sum-M($text, $re) {      # sum over all label combinations
  $s = 0.0; $found = $false
  foreach ($mm in [regex]::Matches($text, "(?m)^$re\s+(\S+)")) { $s += [double]::Parse($mm.Groups[1].Value, $ci); $found = $true }
  if ($found) { $s } else { $null }
}
function Fmt($v) { if ($null -eq $v) { "" } else { ([double]$v).ToString("0.###", $ci) } }
function Take-Sample([string]$label) {
  $cols = "ts_local,ts_utc,label,up,process_start_unix,rss_bytes,heap_inuse_bytes,goroutines,enq_counter,enq_sample,enq_event,written_live_counter,written_backfill_counter,buffer_rows,buffer_dropped,db_up,db_write_errors,devices_online"
  if (-not (Test-Path $Csv)) { Set-Content -Path $Csv -Value $cols -Encoding ascii }
  $now = Get-Date
  $head = "{0},{1},{2}" -f $now.ToString("yyyy-MM-dd HH:mm:ss zzz"), $now.ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ"), $label
  try {
    $t = (Invoke-WebRequest "http://127.0.0.1:9108/metrics" -UseBasicParsing -TimeoutSec 5).Content
    if ($t -is [byte[]]) { $t = [Text.Encoding]::UTF8.GetString($t) }
    $row = @(
      1,
      (Get-M $t 'process_start_time_seconds'),
      (Get-M $t 'process_resident_memory_bytes'),
      (Get-M $t 'go_memstats_heap_inuse_bytes'),
      (Get-M $t 'go_goroutines'),
      (Get-M $t 'ems_rows_enqueued_total\{table="counter_reading"\}'),
      (Get-M $t 'ems_rows_enqueued_total\{table="sample"\}'),
      (Get-M $t 'ems_rows_enqueued_total\{table="event"\}'),
      (Get-M $t 'ems_rows_written_total\{path="live",table="counter_reading"\}'),
      (Get-M $t 'ems_rows_written_total\{path="backfill",table="counter_reading"\}'),
      (Sum-M $t 'ems_buffer_rows\{[^}]*\}'),
      (Sum-M $t 'ems_buffer_dropped_rows_total\{[^}]*\}'),
      (Get-M $t 'ems_db_up'),
      (Get-M $t 'ems_db_write_errors_total'),
      (Sum-M $t 'ems_device_online\{[^}]*\}')
    ) | ForEach-Object { Fmt $_ }
    $line = $head + "," + ($row -join ",")
  } catch {
    $line = $head + ",0" + ("," * 14)      # collector unreachable: up=0, 14 empty columns
  }
  Add-Content -Path $Csv -Value $line -Encoding ascii
  $line
}
if ($Once) { Take-Sample $Label; return }
if ($Loop) {
  while ($true) {
    $now = Get-Date
    $next = $now.Date.AddHours($now.Hour).AddMinutes([math]::Floor($now.Minute / 30) * 30 + 30)
    Start-Sleep -Seconds ([math]::Max(1, [int](($next - $now).TotalSeconds)))
    Take-Sample "scheduled" | Out-Null
  }
}
```

Notes:

- Metric label order in the Prometheus text format is alphabetical, so the written-rows series is `{path="live",table="counter_reading"}`. If a series does not exist yet (nothing written on that path), the column is blank, read it as 0.
- `up=0` rows are expected while the collector is stopped or the PC is off. They document the outage.
- Columns `enq_counter` and `enq_sample` are counters per process. `process_start_unix` changes at every restart; that is how you tell the lifetimes apart.

Make the loop survive the reboot with a start-up task (admin PowerShell), and remove it afterwards:

```powershell
$a = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -ExecutionPolicy Bypass -File C:\ems-soak\soak-sample.ps1 -Loop"
$t = New-ScheduledTaskTrigger -AtStartup
Register-ScheduledTask -TaskName "QtechSoakSample" -Action $a -Trigger $t -User "SYSTEM" -RunLevel Highest -Force
Start-ScheduledTask -TaskName "QtechSoakSample"      # start now, no reboot needed
# ... after the run:
Unregister-ScheduledTask -TaskName "QtechSoakSample" -Confirm:$false
```

(If a scheduled task is not an option, run the loop in a normal PowerShell window and restart it after the reboot.)

## 5. Live checks you can do at any time

```powershell
Invoke-RestMethod http://127.0.0.1:9108/healthz                 # 200 "ok"-style body while healthy
Invoke-RestMethod http://127.0.0.1:9108/live | ConvertTo-Json -Depth 6 | Select-String "quality"
(Invoke-WebRequest http://127.0.0.1:9108/metrics -UseBasicParsing).Content -split "`n" | Select-String "^ems_(db_up|buffer_rows|device_online|rows_enqueued_total)"
Get-Content D:\Qtec-EMS\edge\collector\config\logs\collector.log -Tail 20
```

The log path follows the config file's folder (`logging.file: ./logs/collector.log`). Adjust if you changed it.

## 6. Step by step

### 6.1 T+0:00 start

1. Start the simulator (Modbus Slave connected, or emssim). Confirm one unit answers: Modbus Slave shows traffic, emssim `s` prints status.
2. Take the baseline: `powershell -NoProfile -File C:\ems-soak\soak-sample.ps1 -Once -Label pre-start` (collector not running yet gives an `up=0` row; fine). Start the loop (section 4).
3. Record time A: `Get-Date -Format "yyyy-MM-dd HH:mm:ss zzz"`. Put it in the log as run start; `run_start` is one minute earlier.
4. `Start-Service QtechEmsCollector`; `Get-Service QtechEmsCollector` shows Running.
5. Within 2 minutes check: `/healthz` returns 200; `/live` shows quality 0 for all tags of mtr-10 to mtr-13; `ems_db_up` is 1; psql: `SELECT kind, device_id, time FROM event ORDER BY time DESC LIMIT 5;` shows `service_start`.
6. Write down the first 27 + 1 tag values per device from the Modbus Slave cells for section 8 evidence (a screenshot of each unit window is enough).

### 6.2 T+0:30 Modbus outage (5 minutes)

Aim: `comm_fail` on all four devices within one fast cycle plus the retry budget, `comm_restored` without intervention.

1. Wait until second 10 to 50 of a minute (the event time precision does not matter, but keep the log table accurate).
2. Record start. Modbus Slave: Connection > Disconnect (leave the window open) or close the application. emssim: type `o 10`, `o 11`, `o 12`, `o 13`.
3. Within 30 seconds check `/live`: all four devices `comm_fail`. Check events (section 7 query 4c does this at the end).
4. After 5 minutes record end and reconnect (Connection > Connect, or `o 10` ... `o 13` again). Do not touch the collector.
5. Within 1 minute `/live` shows quality 0 again and `ems_device_online` is 4 in the next CSV row.

Budget you should expect: one fast cycle (2 s) plus a device's read with 2 retries at 1 s timeout (up to 3 s), and the devices queue on one connection (one request in flight), so the last device can take about 2 + 4 x 3 = 14 s. A pass is within 20 s per device; anything slower than that is a finding. When Modbus Slave is stopped the connection is refused, which is faster than a timeout.

### 6.3 T+1:00 PostgreSQL outage (30 minutes)

Aim: buffer grows, no loss, backfill drains to zero.

```powershell
# admin PowerShell
powershell -NoProfile -File C:\ems-soak\soak-sample.ps1 -Once -Label pre-pg-stop
Get-Date -Format "yyyy-MM-dd HH:mm:ss zzz"      # pg_out_start
Stop-Service postgresql-x64-17
Get-Service postgresql-x64-17                    # Stopped
```

During the outage take an extra sample every 10 minutes (`-Once -Label pg-down-10`, `pg-down-20`). Expect `db_up=0`, `buffer_rows` rising by about 110 per minute, `/healthz` still 200 (buffer writable), `/live` still fresh, `devices_online=4`.

At T+1:30:

```powershell
Start-Service postgresql-x64-17
Get-Date -Format "yyyy-MM-dd HH:mm:ss zzz"      # pg_out_end
```

Then every minute for 5 minutes: `powershell -NoProfile -File C:\ems-soak\soak-sample.ps1 -Once -Label pg-recovery`. Expect `db_up=1` within `retry_interval` (10 s) plus the config sync, then `buffer_rows` falling to 0 within a few minutes (backfill is 1000 rows per batch). Record the time the buffer reached 0. If it has not reached 0 after 10 minutes, that is a failure.

### 6.4 T+2:00 service restart

```powershell
# admin PowerShell; run at second 10..40 of a minute. The capture and the restart are one command line.
$t0 = Get-Date; powershell -NoProfile -File C:\ems-soak\soak-sample.ps1 -Once -Label pre-restart; Restart-Service QtechEmsCollector; $t1 = Get-Date
$t0.ToString("yyyy-MM-dd HH:mm:ss zzz"); $t1.ToString("yyyy-MM-dd HH:mm:ss zzz")      # restart_start, restart_end
Get-Service QtechEmsCollector
```

Within 2 minutes: `/healthz` 200, `/live` all good. SQL later should show `service_stop` then `service_start` events at this time. As a spot check of the read-only guarantee (F2) while this is running: in Modbus Slave open Display > Communication and watch two minutes of traffic: only function code 03 requests (reads), no 06/16, and no register value changed (compare to the baseline from 6.1 step 6). With emssim, the integration `WriteAttempts` assertion is the evidence.

### 6.5 T+2:30 PC reboot

Pre-checks: `sc.exe qc QtechEmsCollector` shows AUTO_START; `EMS_DB_PASSWORD` is Machine scope; PostgreSQL is Automatic; Modbus Slave workspace set to start (1.4).

```powershell
# admin PowerShell; at second 10..40 of a minute
$t = Get-Date; powershell -NoProfile -File C:\ems-soak\soak-sample.ps1 -Once -Label pre-reboot; $t.ToString("yyyy-MM-dd HH:mm:ss zzz") | Add-Content C:\ems-soak\reboot-start.txt; Restart-Computer -Force
```

After the PC is back and you are logged in:

1. Note the time of each: Windows up, `QtechEmsCollector` Running (`Get-Service`), Modbus Slave / emssim answering (6.1 step 6 style).
2. Do **not** start the collector by hand. It must already be Running (F6). If it is not, that is a failure; start it and record.
3. Check the sampler task wrote a row after boot (`Get-Content C:\ems-soak\soak-mem.csv -Tail 3`; the first rows may be `up=0`, later rows `up=1` with a new `process_start_unix`).
4. Within 3 minutes: `/healthz` 200 and all devices good once the simulator is up.

`reboot_start` is the time in `reboot-start.txt`; `reboot_end` is the first `service_start` event after it (query in 7.2). If the simulator needed manual start, `comm_fail` rows sit between boot and its start: note the interval.

### 6.6 T+3:00 PF lead / lag test (10 minutes)

Aim: `pf_total` and `pf_total_lead` are correct for both encodings.

Baseline (set in section 5 of the Modbus Slave guide): PF register 3084 `3F6B 851F` (raw 0.92) gives `pf_total` 0.92, `pf_total_lead` 0. Lead encoding: raw 1.05 `3F86 6666` gives `pf_total` 0.95, `pf_total_lead` 1.

1. Record start. In Modbus Slave, unit 11 only, write `3F86 6666` into registers 3084 / 3085. (emssim: not supported in 2a; use the integration test, and note in the results that the soak part was not run.)
2. Keep it 10 minutes (10 samples are written).
3. Restore `3F6B 851F`. Record end.

Evidence: SQL 8c shows for `mtr-11` both value pairs with their time ranges, and for the other units only the lag pair.

### 6.7 T+3:30 block-split test (15 minutes)

Aim: `block_split` event, all tags still good. Follow `docs/modbus-slave-setup.md`, section 8.2 (gap variant): in unit 10's windows leave 3034 to 3035 and 3094 to 3109 unmapped while keeping every tag register mapped. Apply on one unit (mtr-10) so the others keep reading normally.

1. Record start. Edit the Modbus Slave windows as described and reconnect if needed.
2. Within 2 minutes `block_split` appears for `mtr-10` (SQL 4b/8d) and `/live` still shows quality 0 for all its tags.
3. After 15 minutes restore the original windows, record end. A re-plan to the unsplit block is not required (the plan is cached per process lifetime).
4. A restart of Modbus Slave while editing can produce `comm_fail` rows; that is why this window is excluded from the gap check.

If your Modbus Slave answers spanning requests with zeros and never exception 02, the split cannot be triggered here. Then record "not reproducible with Modbus Slave version X" and cite integration scenario 5 (T21) as the evidence for this F item.

### 6.8 T+4:30 restart on failure

```powershell
# admin PowerShell; at second 10..40 of a minute. Capture and kill in one line.
powershell -NoProfile -File C:\ems-soak\soak-sample.ps1 -Once -Label pre-kill; $k = Get-Date; Stop-Process -Name "collector-windows-amd64" -Force
$k.ToString("yyyy-MM-dd HH:mm:ss zzz")
Start-Sleep 30; Get-Service QtechEmsCollector     # expect Running again (SCM restart action, 5 s delay in 1.5)
```

Record the time the service was Running again. There is no `service_stop` event for a killed process (no graceful shutdown); a new `service_start` follows. The process name is the executable's name without `.exe`, adjust if different. This step covers "restarts on failure" (F6).

### 6.9 T+4:45 to T+8:00 idle

Do nothing except remember to leave the PC on and not sleeping (`powercfg /change standby-timeout-ac 0` before the run if needed). The sampler loop writes every 30 minutes. Optionally glance at `/healthz` once an hour. Do not touch the simulator, the database or the service; any manual action must go in the disruption log.

## 7. After the run (T+8:00)

### 7.1 Final capture and stop

```powershell
# admin PowerShell; at second 10..40 of a minute
powershell -NoProfile -File C:\ems-soak\soak-sample.ps1 -Once -Label final; $e = Get-Date; $e.ToString("yyyy-MM-dd HH:mm:ss zzz")
```

`run_end` is one minute after `$e`. Leave the collector running until the SQL has been executed (the buffer must be empty: last CSV row `buffer_rows` = 0 and `db_up` = 1). Then stop it if desired: `Stop-Service QtechEmsCollector`, unregister the sampler task (section 4), and capture time-sync status again (1.6).

### 7.2 Find `reboot_end`

```powershell
& "C:\Program Files\PostgreSQL\17\bin\psql.exe" -h localhost -U ems -d ems_dev -X -c "SELECT time, kind FROM event WHERE kind IN ('service_stop','service_start') ORDER BY time;"
```

`reboot_end` = the first `service_start` after the content of `reboot-start.txt`.

### 7.3 Run the checks

```powershell
cd D:\Qtec-EMS
& "C:\Program Files\PostgreSQL\17\bin\psql.exe" -h localhost -U ems -d ems_dev -X -v ON_ERROR_STOP=1 `
  -v run_start="<T+0 minus 1 min>"   -v run_end="<T+8h plus 1 min>" `
  -v slow_interval_s=60 `
  -v modbus_out_start="<row 1 start>" -v modbus_out_end="<row 1 end>" `
  -v pg_out_start="<row 2 start>"     -v pg_out_end="<row 2 end>" `
  -v restart_start="<row 3 start>"    -v restart_end="<row 3 end>" `
  -v reboot_start="<row 4 start>"     -v reboot_end="<row 4 end>" `
  -v extra_excl_start="<row 7 start>" -v extra_excl_end="<row 7 end>" `
  -f db\scripts\soak_check.sql | Tee-Object C:\ems-soak\soak_check_output.txt
```

Time values in the form `2026-12-02 09:30:00+05` (quote them). The script is read-only. Output is in UTC. Every variable is optional; an omitted window excludes nothing.

What each block answers:

| Block | Question | Pass condition |
|---|---|---|
| 0, 0b | Parameters in effect; tags per device | 44 tags per device, 7 counter tags each |
| 1 | Gap > 1.5 x slow interval between consecutive counter rows, outside excluded windows | 0 rows |
| 1a | Gaps that were excused, with the window excusing them | each matches a logged disruption, length about equal to it |
| 1b | First/last counter row per tag vs run window | lags at most 90 s |
| 2, 2b, 2c | Duplicate times, rows within 1 ms, duplicate events | 0 rows |
| 3, 3b, 3c | Quality per device/tag; comm_fail rows outside the Modbus outage | no `bad_value`/`config_error`; 3c: 0 rows (reboot-to-simulator interval explained in notes) |
| 4, 4b | All events; counts by kind | see F mapping |
| 4c | Per device: first `comm_fail`, `comm_restored`, delays | fail_delay_s <= 20, `n_comm_fail_in_window` = 1, restore_delay_s small |
| 4d, 4e | comm_fail vs comm_restored per device; service start/stop events | equal counts; stop/start pairs at restart and reboot |
| 5 | Counter decreases not explained by a `counter_reset` event | no row with `explained = f` |
| 6, 6b, 6c, 6d | Totals; rows per process lifetime; rows inside the PG outage; rows per hour | see section 8 |
| 7 | Counter delta over the run | non-negative; > 0 if counters were moved |
| 8, 8b, 8c, 8d | Latest decoded values; tags never good; PF values; block-split follow-up | see F mapping |

## 8. Database rows versus `ems_rows_enqueued_total`

Rule: every row the collector enqueues must be in the database exactly once (or counted in `ems_buffer_dropped_rows_total`). Prometheus counters restart from zero when the process restarts, and the process restarts at the service restart (T+2:00), at the reboot (T+2:30) and at the kill (T+4:30). So the comparison is made **per process lifetime** and the lifetimes are then added.

The soak has four lifetimes: A (T+0 to restart), B (restart to reboot), C (boot to kill), D (kill to end). The CSV rows give, per lifetime, the last `enq_counter` captured before it ended (the `pre-restart`, `pre-reboot`, `pre-kill` rows, and the `final` row for the last one). Within one lifetime `enq_counter` only grows, so the value at the end of the lifetime is the last capture before the stop.

1. In the CSV, group by `process_start_unix`; for each group take the row with the highest `enq_counter` (the capture that was made immediately before the stop). That is `enq_counter(lifetime)`.
2. SQL block 6b lists the same lifetimes (a segment starts at each `service_start` event and ends at the next one) with `counter_reading_rows`. The DB figure for segment n must equal `enq_counter(lifetime n)`. Rows carry the read time as `time`, so a row backfilled hours later still belongs to the segment where it was read.
3. Sum of all segments: `sum(counter_reading_rows)` from 6b equals the sum of the four captured values, and equals the whole-window count of block 6 (`counter_reading` row).

```powershell
# Per-lifetime maxima from the CSV
Import-Csv C:\ems-soak\soak-mem.csv | Where-Object { $_.up -eq "1" -and $_.enq_counter -ne "" } |
  Group-Object process_start_unix | ForEach-Object {
    $last = $_.Group | Sort-Object { [double]$_.enq_counter } | Select-Object -Last 1
    [pscustomobject]@{ process_start_unix = $_.Name; last_ts = $last.ts_local; label = $last.label; enq_counter = $last.enq_counter; enq_sample = $last.enq_sample }
  } | Sort-Object process_start_unix | Format-Table -AutoSize
```

Tolerances and caveats:

- Timing: if you captured within one minute and stopped before the next minute tick (the combined command lines in 6.4, 6.5, 6.8), the numbers match exactly. Otherwise the DB can be higher than the capture by at most the rows enqueued between capture and stop: 16 counter rows per minute tick. A DB count lower than the captured value is never acceptable unless `buffer_dropped` or `db_write_errors` explain it.
- Duplicates are impossible (PK), so any excess over enqueued would mean a replay with changed timestamps (block 2b catches that).
- Samples: the same comparison for `sample` works the same way with `enq_sample` against `sample_rows` of block 6b (96 rows per tick).
- Events do not compare exactly: the events `service_stop`, `comm_fail` etc. are enqueued after the capture. Only check that `event` rows >= captured `enq_event`.
- For the last lifetime use the `final` capture; the buffer must be empty at that time (`buffer_rows` = 0, `db_up` = 1), otherwise some rows are still queued and the DB will be short.
- Segment boundaries come from `service_start` events, so `run_start` must be before the first start and `run_end` after the last.

## 9. Pass/fail table for Phase 2a exit checklist (F)

One row per item in `docs/phase2a-plan.md` section F. "Where" gives the step in this document and the evidence to attach to the results file.

| # | F item | Evidence / procedure | Pass criterion |
|---|---|---|---|
| F1 | `go vet`, gofmt, `go test -race ./...` green; CI file present | 1.1 command output; `Test-Path D:\Qtec-EMS\.github\workflows\collector-ci.yml` | no gofmt/vet output, all tests ok, file exists |
| F2 | Read-only enforcement tests pass; `WriteAttempts()==0` | 1.2 test output; integration scenario 11; 6.4 Modbus Slave traffic spot check (FC03 only, cells unchanged) | all pass; no FC other than 03/04 seen |
| F3 | Integration scenarios 1 to 11 pass 5 consecutive runs | 1.1 loop (five runs) | five consecutive ok |
| F4 | Health server only on 127.0.0.1; non-loopback config rejected | `Get-NetTCPConnection -LocalPort 9108 -State Listen \| Select LocalAddress,LocalPort` shows only `127.0.0.1`; `netstat -ano \| findstr :9108` agrees. Copy the config to `C:\ems-soak\bad-listen.yaml` with `health.listen: 0.0.0.0:9108` and run `collector validate -config C:\ems-soak\bad-listen.yaml` | listener is 127.0.0.1 only; validate exits non-zero with a loopback error |
| F5 | No password in YAML, logs or `%v` output | `Select-String -Path D:\Qtec-EMS\edge\collector\config\*.yaml -Pattern "^\s*password\s*:"` returns nothing. Log scan without printing the secret: `if (Select-String -Path D:\Qtec-EMS\edge\collector\config\logs\collector*.log -SimpleMatch -Pattern $env:EMS_DB_PASSWORD -Quiet) {"FAIL"} else {"PASS"}` (run in a shell where the Machine variable is loaded: `$env:EMS_DB_PASSWORD=[Environment]::GetEnvironmentVariable("EMS_DB_PASSWORD","Machine")`, then `Remove-Item Env:\EMS_DB_PASSWORD`). Unit test: config redaction test from 1.1 | PASS for log scan; no match in YAML |
| F6 | Runs as a Windows service, auto-starts after reboot, restarts on failure | 1.5 `sc.exe qc` (AUTO_START) and `qfailure` (RESTART); 6.5 service Running after reboot with no manual start, SQL 4e shows `service_start` after the reboot; 6.8 killed process, service Running again, new `service_start` | all three observed |
| F7 | Cross-builds for windows/amd64, linux/amd64, linux/arm64 | 1.1 `build.ps1` and `Get-ChildItem dist` | three artifacts exist |
| F8 | Soak at least 8 h, 4 units, one gateway connection | CSV rows from T+0 to T+8:00 (`process_start_unix` per lifetime); SQL 1b first/last rows span the run; block 0b shows 4 devices on connection `sim-gw1` | duration >= 8 h |
| F8a | No crash; resident memory flat (<= 10% growth after the first hour) | CSV `rss_bytes` per process lifetime (analysis below); `Get-WinEvent` for application faults is empty; the only unplanned restart is the kill in 6.8 | for each lifetime longer than 90 min: RSS at end <= 1.10 x RSS at 60 min uptime (ignore samples taken during PG outage + 10 min); no crash other than the deliberate kill |
| F8b | Modbus stop: `comm_fail` on all 4 devices within one fast cycle + retry budget; `comm_restored` on restart without intervention | SQL 4c (per device delay columns), 4d (pairing), 4b; `/live` observation from 6.2 | 4 devices each with exactly one comm_fail in the window and a comm_restored after it; fail delay <= 20 s |
| F8c | 30-min PG outage: buffer grows, backfill drains to 0, no gaps and no duplicates (`soak_check.sql`), DB counts equal `ems_rows_enqueued_total` | CSV `buffer_rows` rising during 6.3 and 0 after; `db_up` 0 then 1; SQL 1 (0 rows), 2/2b (0 rows), 6c (about 30 rows per tag in the window), section 8 comparison | buffer 0 within 10 min of restart; blocks 1, 2, 2b empty; DB = enqueued per section 8 |
| F8d | Service restart and PC reboot: no duplicates; `service_stop`/`service_start` events present; buffered rows (if any) replayed | SQL 2, 2b (0 rows), 4e (stop and start at restart; stop and start at reboot), 6b (segments); CSV `buffer_rows` after reboot returns to 0 | no duplicates; events present; buffer empty at the end |
| F8e | All 27 register tags plus `pf_total_lead` decode to the configured values, PF lead and lag both correct | 6.1 step 6 baseline values vs SQL 8 (44 tags x 4 devices, 176 rows); 8b returns 0 rows; 3b no bad_value/config_error; 6.6 PF test with SQL 8c | values equal Modbus Slave cells (for floats within 1e-4 relative, counters exact); lag pair (0.92, 0) and lead pair (0.95, 1) present for mtr-11 |
| F8f | Manual block-split test: `block_split` event, all tags good | 6.7; SQL 4b (`block_split` for mtr-10), 8d (second result 0 rows), `/live` | event present; no non-good rows after the split. If the simulator cannot reject ranges, integration scenario 5 is the evidence and the gap is recorded |
| F9 | Docs complete: dev setup (versions), Modbus Slave guide, soak results, collector design notes (PF convention, buffer policy) | `Test-Path` for `docs\dev-setup-windows.md`, `docs\modbus-slave-setup.md`, `docs\collector-design.md`, `docs\soak-results-2a-<date>.md`; `Select-String -Path docs\collector-design.md -Pattern "PF","pf_total_lead","buffer" -List`; dev-setup lists Go, PostgreSQL, TimescaleDB versions and NTP status | all four exist; design doc mentions PF convention and buffer policy |
| F10 | Open items E1, E2, E3 recorded with status; all template entries still `verify: true` | results file section "Open items" lists E1 (tag count, decided 27+1), E2 (migration tool, open), E3 (TimescaleDB on Windows, resolved or fallback used). `(Select-String -Path D:\Qtec-EMS\edge\collector\templates\schneider_pm5500.yaml -Pattern "verify:\s*true" -AllMatches).Matches.Count` equals the tag count and `verify:\s*false` returns nothing | statuses written; no `verify: false` |

### Memory analysis snippet (F8a)

```powershell
$rows = Import-Csv C:\ems-soak\soak-mem.csv | Where-Object { $_.up -eq "1" }
$rows | Group-Object process_start_unix | ForEach-Object {
  $g = $_.Group | Sort-Object { [datetime]$_.ts_utc }
  $startUnix = [double]$_.Name
  $upMin = { param($r) ([DateTimeOffset]::Parse($r.ts_utc).ToUnixTimeSeconds() - $startUnix) / 60 }
  $base = $g | Where-Object { (& $upMin $_) -ge 60 -and $_.db_up -eq "1" -and $_.label -notlike "pg-*" } | Select-Object -First 1
  $end = $g | Select-Object -Last 1
  [pscustomobject]@{
    lifetime_start_unix = $_.Name; samples = $g.Count; minutes = [math]::Round((& $upMin $end))
    rss_60min_MB = if ($base) { [math]::Round([double]$base.rss_bytes / 1MB, 1) }
    rss_end_MB   = [math]::Round([double]$end.rss_bytes / 1MB, 1)
    rss_max_MB   = [math]::Round(($g | ForEach-Object { [double]$_.rss_bytes } | Measure-Object -Maximum).Maximum / 1MB, 1)
    growth_pct   = if ($base) { [math]::Round(([double]$end.rss_bytes / [double]$base.rss_bytes - 1) * 100, 1) }
    heap_end_MB  = [math]::Round([double]$end.heap_inuse_bytes / 1MB, 1)
    goroutines_end = $end.goroutines
  }
} | Format-Table -AutoSize
```

Judge each lifetime that lasted more than 90 minutes (A, C, and D probably). Lifetime B (restart to reboot, 30 minutes) is too short to judge; report only. Also look at `goroutines_end` against the first sample: it must not grow without bound. Heap in use should move with the buffer backlog during the PG outage and settle afterwards.

If a lifetime fails the 10 percent rule, keep the CSV and capture a goroutine/heap profile if possible before restarting anything; do not "fix" and re-run the same day without recording the failure.

## 10. Results template

Copy this into `docs/soak-results-2a-<date>.md` and fill it in. Attach (or paste) the evidence named in section 9.

```markdown
# Phase 2a soak results <date>

Run: start <wall clock +offset> ; end <wall clock +offset> ; duration <h:mm>
Operator: <name>   Simulator: Modbus Slave <version> / emssim <commit>   Config: <file>

## Versions
| Item | Value |
|---|---|
| Windows | |
| Go | |
| Repo commit | |
| Collector (`version`) | |
| PostgreSQL | |
| TimescaleDB | |
| Modbus Slave / emssim | |
| Time sync before / after (source, offset) | |

## Preconditions checked
- [ ] Gate checks (gofmt, vet, test -race, 5x integration, cross-build) : <evidence>
- [ ] Service install: AUTO_START, failure action RESTART : <evidence>
- [ ] Database clean or old data noted : <what>
- [ ] Sampler loop + start-up task running : <evidence>

## Disruption log
| # | Event | Planned | Actual start | Actual end | Notes |
|---|---|---|---|---|---|
| 1 | Modbus outage | T+0:30 / 5 min | | | |
| 2 | PG outage | T+1:00 / 30 min | | | buffer peak rows: ; empty at: |
| 3 | Service restart | T+2:00 | | | |
| 4 | PC reboot | T+2:30 | | | collector Running at: ; simulator back at: |
| 5 | PF lead test | T+3:00 / 10 min | | | |
| 6 | Block-split test | T+3:30 / 15 min | | | |
| 7 | Process kill | T+4:30 | | | service back at: |

## Query parameters used
run_start= run_end= modbus_out= pg_out= restart= reboot= extra_excl=

## Exit checklist
| # | Item | Result (PASS/FAIL/N-A) | Evidence (file, query block, number) |
|---|---|---|---|
| F1 | vet / gofmt / test -race / CI file | | |
| F2 | Read-only enforcement | | |
| F3 | Integration 1 to 11, 5 consecutive runs | | |
| F4 | Health on 127.0.0.1 only | | |
| F5 | No password in YAML/logs/%v | | |
| F6 | Service: auto start, reboot, restart on failure | | |
| F7 | Cross-builds | | |
| F8 | Soak >= 8 h, 4 units on one connection | | |
| F8a | No crash, memory flat | | |
| F8b | Modbus stop/start: comm_fail, comm_restored | | |
| F8c | PG outage: buffer, backfill, no gaps/dups, counts equal | | |
| F8d | Restart and reboot: no dups, events, replay | | |
| F8e | 27 tags + pf_total_lead decode, PF lead/lag | | |
| F8f | Block-split test | | |
| F9 | Docs complete | | |
| F10 | E1, E2, E3 recorded; verify: true | | |

## Memory (per process lifetime)
<paste output of the analysis snippet>

## Counters: DB vs ems_rows_enqueued_total
| Lifetime | process_start_unix | enq_counter (last capture) | DB counter_reading rows (6b) | Difference | Explanation |
|---|---|---|---|---|---|
| A | | | | | |
| B | | | | | |
| C | | | | | |
| D | | | | | |
| Total | | | | | |

## soak_check.sql results (key numbers)
- Gaps (block 1): <rows>   Excused gaps (1a): <list>
- Duplicates (2, 2b, 2c): <rows>
- Quality (3, 3b, 3c): <summary>
- Counter decreases (5): <rows; explained?>
- Rows per table (6): counter_reading <n> / sample <n> / event <n>
- comm_fail response per device (4c): <delays>

## Events observed
<paste block 4b>

## Findings and deviations
<anything that failed, was skipped, or differs from the procedure, with the reason>

## Open items
- E1 tag count: <status>
- E2 migration tool: <status>
- E3 TimescaleDB on Windows: <status>
- Template entries still verify: true: <yes/no>

## Sign-off
Phase 2a exit: <PASS / PASS with deviations / FAIL>   Date:   Signed:
```

## 11. Automated run (soak-run.ps1)

The whole disruption timeline can run unattended after ONE elevated launch. The manual sections above remain the reference for what is checked; the driver does 6.1 to 6.9 and section 7 for you, except the reboot. emssim must be the build with the control port (`-control 127.0.0.1:5021`) and persistent counters (`-state <file>`); the driver starts it that way when it is not running, and replaces an older instance that has no control port.

```powershell
# admin PowerShell, after tools\dev-admin-setup.ps1 succeeded and the collector service is healthy
Set-ExecutionPolicy -Scope Process Bypass
& D:\Qtec-EMS\tools\soak-run.ps1 -DryRun        # print the plan with computed timestamps, changes nothing
& D:\Qtec-EMS\tools\soak-run.ps1                # the real 8 h run; leave the PC on, do not touch anything
```

If you launch it through RunAs as another account, add `-SecretsPath <your profile>\.qtech-ems\dev-db-secrets.txt` (the postgres password is read from there, never printed).

What it does, with offsets from its start (`-Compressed` scales offsets and durations by 1/60, 8 h becomes 8 min, for a test):

| Offset | Action | Evidence |
|---|---|---|
| preflight | service Running, healthz 200 with `db=true`, emssim on 5020 (started detached if missing), `w32tm` status, collector/PostgreSQL/TimescaleDB versions, git HEAD | `preflight.txt`; a failed check aborts before anything is changed (exit 2) |
| T+0:30, 5 min | `alloff` on the emssim control port (every unit stops answering, a cable pull; meter counters are not reset), then `allon` | `disruptions.csv` row 1; `metrics\*pre-modbus-stop*` |
| T+1:00, 30 min | `Stop-Service postgresql-x64-17`, then `Start-Service`; samples every 10 min and at 1, 2, 3, 4, 5, 7, 10 min after the restart | row 2; buffer peak and drain time in `results.md` |
| T+2:00 | `Restart-Service QtechEmsCollector` (capture at second 10 to 40 of a minute, per section 3) | row 3 |
| T+2:30 | reboot: NOT done. Recorded as deferred. After the run, reboot yourself and run `tools\soak-post-reboot-check.ps1` | row 4 |
| T+3:00, 5 min | `pf 11 lead` (raw PF 1.05), then `pf 11 lag` (0.92); F8e checks the sample rows of mtr-11 (pf_total 0.95 and pf_total_lead 1 inside the window, lag pair after it, no lead on other devices) | row 6 |
| T+3:30 | `gap 10 on` (registers 3034-3035 and 3094-3109 of unit 10 answer exception 02), left on until the final capture; F8f needs a `block_split` event for mtr-10 and no non-good mtr-10 rows after the split settled (first 2 min are passed as `extra_excl`, and 2 min after each `service_start`) | row 7 |
| T+4:30 | kill the collector service process by PID, SCM must bring it back within 30 s | row 8 |
| every 30 min | sample to `soak-mem.csv` (same columns as section 4) | `soak-mem.csv` |
| T+8:00 | wait for buffer 0, final capture, run `soak_check.sql` with all window variables, evaluate, write `results.md` | `soak_check.txt`, `checks.csv`, `results.md` |

Everything is written to `C:\ProgramData\QtecEMS\soak\<yyyyMMdd-HHmm>\` (`-OutDir` to change). `transcript.log` is the full log. Stopped services and emssim are always restarted, even if a step fails. Exit code 0 means no FAIL among the evaluated items, 1 means at least one FAIL (or an evaluation error), 2 means preflight failed.

Pass/fail the driver evaluates itself: no gaps outside the excluded windows (blocks 1), no duplicates (2, 2b, 2c), no unexplained counter decrease (5), `comm_fail` and `comm_restored` within 20 s of the emssim stop/start on every device with exactly one `comm_fail` in the window (4c), buffer rows 0 and `db_up` 1 at the end, DB rows equal to `ems_rows_enqueued_total` per process lifetime (section 8, tolerance one minute tick), RSS growth at most 10 percent after 60 min uptime for lifetimes over 90 min plus no application fault events (section 9 F8a), service restart recovery, kill recovery within 30 s, health listener on 127.0.0.1, no password in the service config or logs. F items that need your hands (F1 to F3, F7, F9, F10) show `MANUAL`; F6 and F8d show `PENDING` until the post-reboot check has run. F8e/F8f are evaluated (compare the block 8 values with the simulator by hand).

Because the Modbus outage is a control-port `alloff`/`allon` and emssim persists its counters in `<soak root>\emssim-state.json` (every second and on exit), no `counter_reset` events are expected. `-KillSimAt <minutes>` (default off) adds an optional test that stops the emssim process for 2 min and restarts it with the saved state.

emssim control port (loopback only, one line per command, one reply line `ok ...` or `err ...`): `o|on|off <unit>`, `r <unit>`, `pf <unit> lead|lag`, `gap <unit> on|off`, `alloff`, `allon`, `s`, `q`. Example: `$c=New-Object Net.Sockets.TcpClient('127.0.0.1',5021); ...`, or any TCP client.

After the run: reboot the PC (issue it at second 10 to 40 of a minute if you want an exact comparison), log in, start emssim by hand (the check script prints the command, with `-control` and `-state` so the counters continue), then

```powershell
& D:\Qtec-EMS\tools\soak-post-reboot-check.ps1      # no elevation needed
```

It verifies the service auto-started (Automatic start mode, System event 7036 entries since boot), healthz 200, new `counter_reading` rows arriving, finds `reboot_start` (event 1074 or `-RebootStart`) and `reboot_end` (first `service_start` after it), re-runs `soak_check.sql` over the whole window with the reboot excluded, and appends a "Post-reboot check" section with F6 / F8d verdicts to the latest `results.md` (the run folder is read from `C:\ProgramData\QtecEMS\soak\latest.txt`, or pass `-RunDir`).

Test modes (no admin needed): `-Compressed -NoServiceControl -SkipPreflight` runs the whole schedule in 8 minutes, drives emssim for real through its control port, and only logs the PostgreSQL and collector actions as SIMULATED.
