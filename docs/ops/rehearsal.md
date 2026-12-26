# Seven-day rehearsal on a clean PC

Plan item E-2 (part E2-a). Script: `tools\rehearsal\rehearsal.ps1`.

The rehearsal shows that an installed EMS keeps running for a week, gets over faults by itself, and keeps its numbers right. It uses **simulated meters**: a small program that behaves like 10 to 20 meters. No real meter is involved.

**Run it only on a clean PC used for this test. Never on a PC that has real meters, real data or the demo.**

## What the script does during the week

| Drill | What happens | How often |
|---|---|---|
| Collector stopped | the program that reads the meters is stopped for 10 minutes | twice, on different days |
| API stopped | the program behind the web page is stopped for 10 minutes | twice |
| Database stopped | the database is stopped for 30 minutes (every database on that PC stops with it) | twice |
| Network lost | all simulated meters stop answering for 6 minutes | twice |
| One meter off | one simulated meter stops answering for 30 minutes | twice |
| Power pulled | **you** pull the power cable | once |
| Cable unplugged | **you** unplug the network cable | once |

The simulated meters are inside the PC, so unplugging the real network cable must change nothing. That is what the drill checks.

## Before you start

1. A clean Windows PC with PostgreSQL 17 and TimescaleDB, as in [install.md](install.md). Switch off sleep and automatic Windows Update restarts for the week (a restart nobody asked for is a FAIL).
2. The release folder, the `tools\rehearsal` folder, and the simulator `emssim.exe`. A developer makes the simulator on the build PC and puts it in `tools\rehearsal`, then copies that folder into the release folder (as `rehearsal`, beside `install`):

   ```powershell
   cd edge\collector
   go build -o ..\..\tools\rehearsal\emssim.exe .\cmd\emssim
   ```

3. Open **PowerShell as Administrator** (right-click, "Run as administrator"), go to the release folder (`cd <release folder>`; all commands below are typed there) and allow scripts in this window:

   ```powershell
   Set-ExecutionPolicy -Scope Process Bypass
   ```

4. Write the meter settings file for the rehearsal. The database name must be `ems_rehearsal` (or start with `ems_rehearsal_`). Do not create the database yourself: the installer in step 5 creates it. It must not hold data already.

   ```powershell
   New-Item -ItemType Directory -Force C:\rehearsal
   .\rehearsal\rehearsal.ps1 -Database ems_rehearsal -WriteSiteConfig C:\rehearsal\site.yaml
   ```

5. Install with that file (see [install.md](install.md); `D:\Backups\ems` or a folder on another local drive), then create an administrator:

   ```powershell
   .\install\install.ps1 -DbName ems_rehearsal -CollectorConfig C:\rehearsal\site.yaml -BackupDir D:\Backups\ems
   C:\ProgramData\QtecEMS\bin\ems-cli.ps1 users add rehearsal --role admin
   ```

   Sign in once in the browser at `http://127.0.0.1:3000/` and, if it asks for a new password, set it.

## Step 1: dry run (changes nothing)

```powershell
.\rehearsal\rehearsal.ps1 -Database ems_rehearsal -ApiUser rehearsal
```

It prints the plan and the pass limits. It ends with `Checks passed`, or with a list of reasons why a real run would be refused. It starts, stops and writes nothing.

## Step 2: the real run

Start it in the morning (the power and cable drills then fall in working hours):

```powershell
.\rehearsal\rehearsal.ps1 -Database ems_rehearsal -ApiUser rehearsal -Run -ConfirmComputerName $env:COMPUTERNAME
```

It asks for the password of the user `rehearsal` (hidden). It keeps it encrypted, for your Windows user only, so that it can go on after a restart, and deletes it at the end.

Before it starts, the run prints what it stops and starts again: the collector, the API and the database service. **Stopping the database service stops every database on that PC.**

**Leave the window open** and do not use the PC for anything else. Do not start other programs from that window: they close with it. Near the start and near the end the simulated meters show zero load for a few minutes; that is intended.

The script refuses to start when the computer name is wrong, the database is not a rehearsal database (`ems_demo` is always refused), the meter settings file is not exactly the simulator one, the database already knows other meters, or something already listens on the simulator's port or its control port (also a simulator left over from an earlier run: close it). The run starts its own simulator and ends only that one.

## When a person is needed

The window shows a yellow banner `A PERSON IS NEEDED` and beeps. The other drills go on while it waits.

- **Power:** pull the power only while no other drill runs (the window says when one starts and when it is put back). Pull the power cable, wait one minute, plug it in, start the PC and **sign in as the same user**. A window opens by itself and the rehearsal goes on. You confirm nothing: the script sees that the PC restarted. It counts as a power cut only if Windows recorded an unexpected shutdown; else the drill is `NOT CHECKED`. The whole outage, until the run goes on, may last 30 minutes at most; else it is a `FAIL`.
- **Cable:** unplug the network cable, wait 5 minutes, plug it in, then in a second PowerShell window:

  ```powershell
  powershell -ExecutionPolicy Bypass -File "<release folder>\rehearsal\rehearsal.ps1" -ConfirmStep -RunFolder "<run folder>"
  ```

  The window with the banner prints this command with both folders filled in: copy it from there.

The cable drill is confirmed by a person, not measured.

A hand drill nobody does is shown as `NOT CHECKED` and the result is `INCOMPLETE`.

## If the window was closed

Open PowerShell as Administrator and run this (put in the release folder):

```powershell
powershell -ExecutionPolicy Bypass -File "<release folder>\rehearsal\rehearsal.ps1" -Resume
```

A drill that was cut off is put right and run once more.

**After a hung step, a killed script or a closed window the services may still be stopped.** Run `-Resume` (it starts them), or start them yourself in Windows "Services". A run that ended by one of its own limits is not finished: it also starts again at the next sign-in.

`-Resume` on a finished run shows its result again and ends with that result (exit code 0 only for PASS).

To give up: close the window, check in Windows "Services" that `QtechEmsCollector`, `QtechEmsApi` and `postgresql-x64-17` are running (start them if not), remove the automatic restart with `Unregister-ScheduledTask -TaskName QtecEmsRehearsalResume`, and end `emssim` in Task Manager.

## The result

At the end the window shows each check and one line `OVERALL`. The same is in `C:\ProgramData\QtecEMS-Rehearsal\<date>\result.md`. Keep that whole folder.

| Result | Meaning |
|---|---|
| PASS | every check passed |
| FAIL | at least one check failed |
| INCOMPLETE | nothing failed, but something could not be checked |

| Check | What it means |
|---|---|
| Collector answering / API healthy | they answered all the time, except while their own drill stopped them. With less than 90 % of the expected samples: NOT CHECKED |
| No restart that no drill asked for | neither the collector nor the PC restarted by itself |
| Buffer lost no rows / empty at the end | readings kept on disk while the database was away all reached the database |
| Collector memory / API memory flat | neither program slowly used more and more memory |
| Only simulated meters | no other meter appeared in the database |
| The database ran its timed jobs by itself | all 14 jobs the database is set up with (energy figures, roll-ups, compression, clean-up) are there and ran without anybody starting them, up to the end of the run. A job that runs less often than the run is long is not judged |
| No duplicates | no reading or event is stored twice. Two readings of one value less than 1 s apart count as doubled; "no data" markers are not readings |
| No gaps | no missing minutes, except where the drill switched the meters or collector off |
| No counter reset, no bad values | the readings are clean |
| Energy equals | the energy the web page reports equals what the simulated meters counted, to the watt-hour |
| Drill 1, 2, ... | the system noticed the fault where it should and recovered in time. An outage that lasted much longer than planned is a FAIL. A database drill during which the buffer held no rows is NOT CHECKED |

## Pass limits

The owner set four aims (answer 67, 24 December 2026, **provisional**): no unexplained gaps, no doubled readings, memory use grows by 10 % at most, and energy equals what the practice meters produced. The other values are not decided by the owner. "Suggestion" means: orchestrator suggestion, to be confirmed by the owner. The rest come from the 8-hour soak test ([../soak-test-2a.md](../soak-test-2a.md)) where it has one; those marked NEW do not. Change one for a run with `-Limits @{ GapLimitSeconds = 120 }`. The values used are printed in the result file.

| Setting | Value | Meaning | From |
|---|---|---|---|
| GapLimitSeconds | 90 | longest time between two readings outside a drill | soak test |
| MaxDuplicates | 0 | doubled readings or events | owner |
| MemoryGrowthPct | 10 | allowed memory growth after the first hour | owner, soak test |
| EnergyToleranceWh | 0 | allowed difference between simulator and API energy, per meter | owner |
| CommFailLimitSeconds | 30 | one silent meter is noticed within this (a healthy system needed 22.6 s) | suggestion |
| LineDownLimitSeconds | 300 | when all 12 meters are silent (the drill lasts 6 minutes), "line down" is raised within this (see below) | suggestion |
| PowerCutLimitMinutes | 30 | longest power cut, until the run goes on | suggestion |
| DrillOverrunSeconds | 180 | any other drill may last this much longer than planned | NEW |
| MinSamplesPct | 90 | with fewer of the expected samples, collector and API health are NOT CHECKED | NEW |
| BufferDrainSeconds | 600 | after the database is back, the buffer is empty within this | soak test |
| RecoverySeconds | 180 | everything else is healthy again within this | soak test (reboot) |
| MemoryWarmupMinutes | 60 | memory is compared with its value after this | soak test |
| MemoryMinLifetimeMinutes | 90 | only programs that ran this long are judged | soak test |
| MaxCounterResets | 0 | counter reset events | soak test |
| MaxBadQualityRows | 0 | bad values | soak test |
| MaxDroppedBufferRows | 0 | readings thrown away | soak test |
| SettleMinutes | 30 | waiting time before the final comparison | NEW |
| SampleSeconds | 60 | how often health and memory are recorded | NEW |
| HandStepWaitMinutes | 1440 | a hand step nobody confirms within this is skipped (NOT CHECKED) | NEW |

### How long "line down" can take

The collector reads one meter at a time. A meter counts as offline after 3 failed rounds of its main block,
and "line down" comes when every meter is offline. Each failed read takes about 3 s (1 s, tried 3 times).
If the meters go silent between the last 2-second read and the full minute, the collector first works through the once-a-minute
blocks of every meter (4 per PM5500) before it counts any failure. So the worst case is about
`meters x 12 s + meters x 9 s`: about 210 s for 10 meters, 250 s for 12 and 420 s for 20. At another moment
it is about `meters x 9 s`. Meanwhile the meters are still shown as online. A "line down" drill that fails
on the 300 s limit with 15 meters or more can therefore be this, and not a fault of the installation.
A short test whose silence is shorter than the limit and sees no "line down" says NOT CHECKED.

### The script always ends by itself

It never waits or grows without end. Besides the limits above it has three limits of its own. When one is
reached it writes why in `rehearsal.log` and ends with exit code 3; every program it started (the meter
simulator, database queries) ends with it, also when its window is closed or it is killed.

| Limit | Default | Option |
|---|---|---|
| Total time | the days of the run + 2 more days + the settle time | `-MaxRunMinutes` |
| Time of one step (a service action, a database query, working out the result) | 30 minutes | `-StepTimeoutSeconds` |
| Memory of the script itself | 1024 MB | `-MaxMemoryMB` |

A short test run (`-SimulateServices`) also ends when the program that started it is gone. The column
`scriptmb` in `samples.csv` shows the script's own memory. A row of that file damaged by a power cut is skipped, and the result says how many were. After an end by a limit, read the log, then
`-Resume` continues the run.

### How the energy is compared

The simulated meters count in whole watt-hours. Near the start and near the end, on a full hour, the script holds them at zero load for 6 minutes, so their counters stand still, writes the counters down, and later asks the API for the energy between those two hours. The two must be **equal to the watt-hour**. The result file shows, for every meter, what the simulator produced, what the API reports and the difference. Because of these two quiet moments a run is up to 2 hours longer than 7 days. The simulator writes its counters to disk every second and, after a restart, starts them a little higher (10 seconds of load), so a power cut never makes a counter go back.

The drill lengths are those in the table at the top. The run is 7 days (`-Days`), with 12 simulated meters (`-Meters`, 10 to 20).

## For developers: testing the script

Tests: `Invoke-Pester tools\rehearsal` (the Pester 3 that comes with Windows; CI does not run it).

A short run without touching any Windows service, on a throwaway database: `-Run -SimulateServices -Days 2 -MinutesPerDay 8`, with `-ServiceHook <script>` that stops and starts your own processes. Its result file says `SIMULATED RUN`. Without a hook the collector, API and database drills are `NOT CHECKED`. A simulated run ends `INCOMPLETE` at best, because the power drill needs a real power cut.
