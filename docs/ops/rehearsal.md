# Seven-day rehearsal on a clean PC

Plan item E-2 (part E2-a). Script: `tools\rehearsal\rehearsal.ps1`.

The rehearsal shows that an installed EMS keeps running for a week, gets over faults by itself, and keeps its numbers right. It uses **simulated meters**: a small program that behaves like 10 to 20 meters. No real meter is involved.

**Run it only on a clean PC used for this test. Never on a PC that has real meters, real data or the demo.**

## What the script does during the week

| Drill | What happens | How often |
|---|---|---|
| Collector stopped | the program that reads the meters is stopped for 10 minutes | twice, on different days |
| API stopped | the program behind the web page is stopped for 10 minutes | twice |
| Database stopped | the database is stopped for 30 minutes | twice |
| Network lost | all simulated meters stop answering for 5 minutes | twice |
| One meter off | one simulated meter stops answering for 30 minutes | twice |
| Power pulled | **you** pull the power cable | once |
| Cable unplugged | **you** unplug the network cable | once |

The simulated meters are inside the PC, so unplugging the real network cable must change nothing. That is what the drill checks.

## Before you start

1. A clean Windows PC with PostgreSQL 17 and TimescaleDB, as in [install.md](install.md). Switch off sleep and automatic Windows Update restarts for the week (a restart nobody asked for is a FAIL).
2. The release folder, the `tools\rehearsal` folder, and the simulator `emssim.exe`. A developer makes the simulator on the build PC and puts it in `tools\rehearsal`:

   ```powershell
   cd edge\collector
   go build -o ..\..\tools\rehearsal\emssim.exe .\cmd\emssim
   ```

3. Open **PowerShell as Administrator** (right-click, "Run as administrator") and allow scripts in this window:

   ```powershell
   Set-ExecutionPolicy -Scope Process Bypass
   ```

4. Write the meter settings file for the rehearsal. The database name must be `ems_rehearsal` (or start with `ems_rehearsal_`) and the database must be new and empty.

   ```powershell
   .\rehearsal\rehearsal.ps1 -Database ems_rehearsal -WriteSiteConfig C:\rehearsal\site.yaml
   ```

5. Install with that file (see [install.md](install.md)), then create an administrator:

   ```powershell
   .\install\install.ps1 -DbName ems_rehearsal -CollectorConfig C:\rehearsal\site.yaml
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

**Leave the window open** and do not use the PC for anything else. From time to time the simulated meters show zero load for a few minutes at the start and the end; that is intended.

The script refuses to start when the computer name is wrong, the database is not a rehearsal database (`ems_demo` is always refused), the meter settings file is not exactly the simulator one, the database already knows other meters, or something that is not the simulator uses the simulator's port.

## When a person is needed

The window shows a yellow banner `A PERSON IS NEEDED` and beeps. The other drills go on while it waits.

- **Power:** pull the power cable, wait one minute, plug it in, start the PC and **sign in as the same user**. A window opens by itself and the rehearsal goes on. You confirm nothing: the script sees that the PC restarted.
- **Cable:** unplug the network cable, wait 5 minutes, plug it in, then in a second PowerShell window:

  ```powershell
  .\rehearsal\rehearsal.ps1 -ConfirmStep
  ```

A hand drill nobody does is shown as `NOT CHECKED` and the result is `INCOMPLETE`.

## If the window was closed

Open PowerShell as Administrator and run `.\rehearsal\rehearsal.ps1 -Resume`. A drill that was cut off is put right and run once more.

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
| Collector answering / API healthy | they answered all the time, except while their own drill stopped them |
| No restart that no drill asked for | neither the collector nor the PC restarted by itself |
| Buffer lost no rows / empty at the end | readings kept on disk while the database was away all reached the database |
| Collector memory / API memory flat | neither program slowly used more and more memory |
| Only simulated meters | no other meter appeared in the database |
| No duplicates | no reading or event is stored twice. Two readings of one value less than 1 s apart count as doubled; "no data" markers are not readings |
| No gaps | no missing minutes, except where the drill switched the meters or collector off |
| No counter reset, no bad values | the readings are clean |
| Energy equals | the energy the web page reports equals what the simulated meters counted, to the watt-hour |
| Drill 1, 2, ... | the system noticed the fault where it should and recovered in time |

## Pass limits

The owner set four aims (answer 67, 24 December 2026, **provisional**): no unexplained gaps, no doubled readings, memory use grows by 10 % at most, and energy equals what the practice meters produced. The other values are not decided by the owner: they come from the 8-hour soak test ([../soak-test-2a.md](../soak-test-2a.md)) where it has one; those marked NEW do not. Change one for a run with `-Limits @{ GapLimitSeconds = 120 }`. The values used are printed in the result file.

| Setting | Value | Meaning | From |
|---|---|---|---|
| GapLimitSeconds | 90 | longest time between two readings outside a drill | soak test |
| MaxDuplicates | 0 | doubled readings or events | owner |
| MemoryGrowthPct | 10 | allowed memory growth after the first hour | owner, soak test |
| EnergyToleranceWh | 0 | allowed difference between simulator and API energy, per meter | owner |
| CommFailLimitSeconds | 20 | one silent meter is noticed within this | soak test |
| LineDownLimitSeconds | 240 | when all meters are silent, "line down" is raised within this (see below) | NEW |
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
If the meters go silent just before a full minute, the collector first works through the once-a-minute
blocks of every meter (4 per PM5500) before it counts any failure. So the worst case is about
`meters x 12 s + meters x 9 s`: about 210 s for 10 meters, 250 s for 12 and 420 s for 20. At another moment
it is about `meters x 9 s`. Meanwhile the meters are still shown as online. A "line down" drill that fails
on the 240 s limit with 12 or more meters can therefore be this, and not a fault of the installation.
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
`scriptmb` in `samples.csv` shows the script's own memory. After an end by a limit, read the log, then
`-Resume` continues the run.

### How the energy is compared

The simulated meters count in whole watt-hours. Near the start and again near the end, on a full hour, the script holds them at zero load for 6 minutes, so their counters stand still, writes the counters down, and later asks the API for the energy between those two hours. The two must be **equal to the watt-hour**. The result file shows, for every meter, what the simulator produced, what the API reports and the difference. Because of these two quiet moments a run is up to 2 hours longer than 7 days.

The drill lengths are those in the table at the top. The run is 7 days (`-Days`), with 12 simulated meters (`-Meters`, 10 to 20).

## For developers: testing the script

Tests: `Invoke-Pester tools\rehearsal` (the Pester 3 that comes with Windows; CI does not run it).

A short run without touching any Windows service, on a throwaway database: `-Run -SimulateServices -Days 2 -MinutesPerDay 8`, with `-ServiceHook <script>` that stops and starts your own processes. Its result file says `SIMULATED RUN`. Without a hook the collector, API and database drills are `NOT CHECKED`.
