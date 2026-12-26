# Seven-day rehearsal on a clean PC

Plan item E-2 (part E2-a). Script: `tools\rehearsal\rehearsal.ps1`.

The rehearsal shows that an installed EMS keeps running for a week, gets over faults by itself, and keeps its numbers right. It uses **simulated meters**: a small program that behaves like 10 to 20 meters. No real meter is involved.

**Run it only on a clean PC used for this test. Never on a PC that has real meters, real data or the demo.**

## What the script does during the week

| Drill             | What happens                                                                     | How often                |
| ----------------- | -------------------------------------------------------------------------------- | ------------------------ |
| Collector stopped | the program that reads the meters is stopped for 10 minutes                      | twice, on different days |
| API stopped       | the program behind the web page is stopped for 10 minutes                        | twice                    |
| Database stopped  | the database is stopped for 30 minutes (every database on that PC stops with it) | twice                    |
| Network lost      | all simulated meters stop answering for 6 minutes                                | twice                    |
| One meter off     | one simulated meter stops answering for 30 minutes                               | twice                    |
| Power pulled      | **you** pull the power cable                                                     | once                     |
| Cable unplugged   | **you** unplug the network cable                                                 | once                     |

The hand drills come 2 hours into their day, before that day's other drills, so a run started in the morning asks for them in working hours.

The simulated meters are inside the PC, so unplugging the real network cable must change nothing. That is what the drill checks.

## Before you start

You need a **spare Windows PC** for this test, and you must be **signed in to Windows as an administrator** (the account that will stay signed in all week).

1. **A developer prepares the PC**: PostgreSQL 17 with TimescaleDB, as in [install.md](install.md). This is not part of the release. Ask the developer for the password of the PostgreSQL administrator (`postgres`): the installer asks for it. The server must hold no other database.
2. **A developer prepares the release folder** (on the build PC) and copies it to the spare PC. The release build does **not** include the rehearsal files, so copy these three into a new folder `rehearsal` inside the release folder, beside `install`: `tools\rehearsal\rehearsal.ps1`, `tools\rehearsal\lib.ps1` and the simulator `emssim.exe`, made like this:

   ```powershell
   cd edge\collector
   go build -o ..\..\tools\rehearsal\emssim.exe .\cmd\emssim
   ```

3. Open **PowerShell as Administrator** (right-click, "Run as administrator"), go to the release folder (`cd <release folder>`; all commands below are typed there) and allow scripts in this window:

   ```powershell
   Set-ExecutionPolicy -Scope Process Bypass
   ```

4. Stop the PC from sleeping or restarting by itself (a restart nobody asked for is a FAIL):

   ```powershell
   powercfg /change standby-timeout-ac 0
   powercfg /change hibernate-timeout-ac 0
   reg add HKLM\SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate\AU /v NoAutoRebootWithLoggedOnUsers /t REG_DWORD /d 1 /f
   ```

   Then in Windows **Settings > Windows Update**, choose **Pause updates** for at least two weeks.

5. Write the meter settings file for the rehearsal. The database name must be `ems_rehearsal` (or start with `ems_rehearsal_`). Do not create the database yourself: the installer in the next step creates it. It must not hold data already.

   ```powershell
   New-Item -ItemType Directory -Force C:\rehearsal
   .\rehearsal\rehearsal.ps1 -Database ems_rehearsal -WriteSiteConfig C:\rehearsal\site.yaml
   ```

6. Install with that file (see [install.md](install.md)), then create an administrator. The installer asks for the `postgres` password. The backup folder below is on drive C:, so no second drive is needed:

   ```powershell
   .\install\install.ps1 -DbName ems_rehearsal -CollectorConfig C:\rehearsal\site.yaml -BackupDir C:\rehearsal\backups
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
.\rehearsal\rehearsal.ps1 -Database ems_rehearsal -ApiUser rehearsal -Run -ConfirmComputerName <this PC's name>
```

Type the name yourself in place of `<this PC's name>` (the command `hostname` shows it). This is so that nobody starts it on the wrong PC by pasting a command.

It asks for the password of the user `rehearsal` (hidden). It keeps it encrypted, for your Windows user only, so that it can go on after a restart, and deletes it at the end.

Before it starts, the run prints what it stops and starts again: the collector, the API and the database service. **Stopping the database service stops every database on that PC.**

**Leave the window open** and do not use the PC for anything else. Do not start other programs from that window: they close with it. Near the start and near the end the simulated meters show zero load for a few minutes; that is intended.

The script refuses to start when the computer name is wrong, the database is not a rehearsal database (`ems_demo` is always refused), the meter settings file is not exactly the simulator one, the database already knows other meters, or something already listens on the simulator's port or its control port (also a simulator left over from an earlier run: close it). It also refuses when the database server holds any database besides `postgres` and the rehearsal one, or when the timed jobs of the database are not those of this version. The run starts its own simulator and ends only that one.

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

**The simulated meters stop with the window.** Unless the run is continued within about a minute, there are no readings for that time and the result will be `FAIL` (gap). To get a `PASS`, start a new run (see "Step 2: the real run"). Every continuation, with its time and how long the script was away, is listed in the result, marked as made during the run or after its end (to work out the result again).

Open PowerShell as Administrator and run this (put in the release folder):

```powershell
powershell -ExecutionPolicy Bypass -File "<release folder>\rehearsal\rehearsal.ps1" -Resume
```

A drill that was cut off is put right and run once more, and the automatic start after a restart is set up again. Before any service is stopped again, `-Resume` checks once more that the database server holds no other database and is the one behind `-DbService`.

**After a hung step, a killed script or a closed window the services may still be stopped.** Run `-Resume` (it starts them), or start them yourself in Windows "Services". A run that ended by one of its own limits is not finished: it also starts again at the next sign-in.

`-Resume` on a finished run shows its result again and ends with that result (exit code 0 only for PASS).

To give up:

1. Close the window and end `emssim` in Task Manager, if it is there.
2. Check in Windows "Services" that `QtechEmsCollector`, `QtechEmsApi` and `postgresql-x64-17` are running; start them if not.
3. Remove the automatic start: `Unregister-ScheduledTask -TaskName QtecEmsRehearsalResume`. Do this **before** you delete or move the release folder.
4. Delete the saved password: the file `api-login.dat` in the run's folder under `C:\ProgramData\QtecEMS-Rehearsal`.
5. In the web page, under **Users**, open `rehearsal`, untick **Account is active** and save.

## If it says ...

| The window says                                                           | What to do                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `port 5020 (or 5021) is already used`                                     | end `emssim` in Task Manager (or the program it names) and start again                                                                                                                                                                          |
| `database '...' is not on the allow list`                                 | use `ems_rehearsal`                                                                                                                                                                                                                             |
| `config\site.yaml is not the simulator-only rehearsal file`               | do step 5 again (delete the old `C:\rehearsal\site.yaml` first), then step 6                                                                                                                                                                    |
| `-ConfirmComputerName ... is not this PC's name`                          | type the name that `hostname` shows                                                                                                                                                                                                             |
| `needs PowerShell opened as Administrator`                                | close the window and open it as Administrator                                                                                                                                                                                                   |
| `the database server also holds ...`                                      | use a PC whose PostgreSQL holds only the rehearsal database. Do not delete a database you did not make                                                                                                                                          |
| `there is no running Windows service ...`                                 | check in Windows "Services" that the database service runs; if it has another name, give it with `-DbService`. On `-Resume` these are ignored: start a new run instead. Another `-DbPort` also needs a new site.yaml (step 5).                  |
| `the database must be on this PC`                                         | leave `-DbHost` out, or give `127.0.0.1` or `localhost`                                                                                                                                                                                         |
| `waiting for the database`                                                | wait, and do not close the window: the script goes on by itself when the database answers                                                                                                                                                       |
| `the service ... is not the database server` or `nothing listens on port` | check that the database service runs; with another service name or port, give `-DbService` and `-DbPort`, or ask the developer. On `-Resume` these are ignored: start a new run instead. Another `-DbPort` also needs a new site.yaml (step 5). |
| `the timed jobs of the database are not those of this version`            | the install does not match this version: send the message to the developer                                                                                                                                                                      |
| `not ready`                                                               | check that the two services and the database are running, then start again; if it repeats, call the developer                                                                                                                                   |
| `the database holds meters that are not the simulated ones`               | install again with a new, empty database                                                                                                                                                                                                        |
| `a rehearsal is already running`                                          | use the window that is already open                                                                                                                                                                                                             |
| `the energy figures could not be read`                                    | check that `QtechEmsApi` is running, then run `-Resume` (see above). Nothing is lost                                                                                                                                                            |
| `STOPPED:` with anything else                                             | keep the run folder and send it to the developer                                                                                                                                                                                                |

## Cleaning the PC afterwards

Keep a copy of the run folder first. Then, as Administrator in the release folder:

If `PGHOSTADDR` or `PGSERVICE` is set on this PC, a `psql` command typed by hand goes to another server than the one in it: clear both first, in the same window, with `$env:PGHOSTADDR = $null; $env:PGSERVICE = $null` (see [restore-ownership.md](restore-ownership.md)).

```powershell
Unregister-ScheduledTask -TaskName QtecEmsRehearsalResume -Confirm:$false -ErrorAction SilentlyContinue
.\install\uninstall.ps1 -RemoveProgramFiles -RemoveData -ConfirmRemoveData C:\ProgramData\QtecEMS
& "C:\Program Files\PostgreSQL\17\bin\psql.exe" -h 127.0.0.1 -U postgres -d postgres -c "DROP DATABASE ems_rehearsal"
Remove-Item -Recurse C:\ProgramData\QtecEMS-Rehearsal, C:\rehearsal
reg delete HKLM\SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate\AU /v NoAutoRebootWithLoggedOnUsers /f
```

Then set the sleep times back in Windows **Settings > System > Power**, and switch Windows Update back on. If a nightly backup task was set up, remove it as in [install.md](install.md).

## The result

No run of this script has ended `PASS` yet, and a real run was never tried.

> **Before you say passed**, look for every one of these in the result file:
>
> - the first line says `Rehearsal result: PASS`, and no line says NOT CHECKED
> - Mode is `Real` and Days is `7`
> - the EMS version is the one you meant to test
> - the limits under "Limits used" were not changed
> - the timed jobs check is `PASS`
> - drill "power pulled" passed, with a real power cut
> - every "one meter off" and "network lost" drill has its alarm
> - the cable drill was confirmed by a person
> - the energy difference is 0 Wh on every meter
> - the run was continued only after the power cut, or to work out the result again after the end of the run
> - you have read the note on pairs of readings (check "No duplicates")

At the end the window shows each check and one line `OVERALL`. The result file starts with what to do next, and lists the EMS version, when each drill and hand step ran, every continuation and how fast the disk filled. All times in it are UTC. The same is in `C:\ProgramData\QtecEMS-Rehearsal\<date>\result.md`. Keep that whole folder.

| Result     | Meaning                                            |
| ---------- | -------------------------------------------------- |
| PASS       | every check passed                                 |
| FAIL       | at least one check failed                          |
| INCOMPLETE | nothing failed, but something could not be checked |

| Check                                     | What it means                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Collector answering / API healthy         | they answered all the time, except while their own drill stopped them. With less than 90 % of the expected samples: NOT CHECKED                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| No restart that no drill asked for        | neither the collector nor the PC restarted by itself                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Buffer lost no rows / empty at the end    | readings kept on disk while the database was away all reached the database                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Collector memory / API memory flat        | neither program slowly used more and more memory                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Only simulated meters                     | no other meter appeared in the database                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| The database ran its timed jobs by itself | all 14 jobs the database is set up with (energy figures, roll-ups, compression, clean-up) are there and ran without anybody starting them, up to the end of the run. A job that runs less often than the run is long is not judged                                                                                                                                                                                                                                                                                                                                                                                                  |
| No duplicates                             | no reading or event is stored twice. Doubled means two readings of the same meter and value name with the same time (suggestion); "no data" markers are not readings. Readings of one value less than 5 s apart are named in a note, which is never a FAIL: a meter that answers again just before a full minute gives two true readings. The database already refuses a second reading of one value at the same time, so for readings this can only fail if that protection is missing. Look at the note. It shows the number of pairs and how many are far from any drill (more than 90 s before it starts or after it recovered) |
| No gaps (energy counters, power readings) | no missing minutes, except where the drill switched the meters or collector off                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Drill alarms                              | every "one meter off" drill leaves one "communication lost" alarm of that meter, and every "network lost" drill the "line down" alarm, raised while the meters are silent and at the latest 150 s (one meter: 30 s + 120 s) or 420 s ("line down": 300 s + 120 s) after they stop, and cleared after they answer again (provisional)                                                                                                                                                                                                                                                                                                |
| No restart of the API                     | the API was restarted only by the drills that stop it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Recorded all the time                     | a hole of more than 5 minutes in the recorded samples, outside the power drill, is NOT CHECKED (suggestion)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| No counter reset, no bad values           | the readings are clean                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Energy equals                             | the energy the web page reports equals what the simulated meters counted, to the watt-hour                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Drill 1, 2, ...                           | the system noticed the fault where it should and recovered in time. An outage that lasted much longer than planned is a FAIL. A database drill during which the buffer held no rows is NOT CHECKED                                                                                                                                                                                                                                                                                                                                                                                                                                  |

## Pass limits

The owner set four aims (answer 67, 24 December 2026, **provisional**): no unexplained gaps, no doubled readings, memory use grows by 10 % at most, and energy equals what the practice meters produced. The other values are not decided by the owner. "Suggestion" means: orchestrator suggestion, to be confirmed by the owner. The rest come from the 8-hour soak test ([../soak-test-2a.md](../soak-test-2a.md)) where it has one; those marked NEW do not. Change one for a run with `-Limits @{ GapLimitSeconds = 120 }`. The values used are printed in the result file.

| Setting                         | Value | Meaning                                                                                                                                                                   | From               |
| ------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| GapLimitSeconds                 | 90    | longest time between two readings outside a drill                                                                                                                         | soak test          |
| MaxDuplicates                   | 0     | doubled readings or events                                                                                                                                                | owner              |
| MemoryGrowthPct                 | 10    | allowed memory growth after the first hour                                                                                                                                | owner, soak test   |
| EnergyToleranceWh               | 0     | allowed difference between simulator and API energy, per meter                                                                                                            | owner              |
| CommFailLimitSeconds            | 30    | one silent meter is noticed within this (a healthy system needed 22.6 s)                                                                                                  | suggestion         |
| LineDownLimitSeconds            | 300   | when all 12 meters are silent (the drill lasts 6 minutes), "line down" is raised within this (see below)                                                                  | suggestion         |
| PowerCutLimitMinutes            | 30    | longest power cut, until the run goes on                                                                                                                                  | suggestion         |
| DrillOverrunSeconds             | 180   | any other drill may last this much longer than planned                                                                                                                    | NEW                |
| MinSamplesPct                   | 90    | with fewer of the expected samples, collector and API health are NOT CHECKED                                                                                              | NEW                |
| EnergyTries, EnergyRetrySeconds | 5, 60 | the energy question at the end is repeated; if it never answers, the run stays unfinished (`-Resume`)                                                                     | NEW                |
| AlarmSlackSeconds               | 120   | an alarm is raised at the latest the notice limit plus this after the meters stop (never after they answer again), and cleared at the latest this long after the recovery | suggestion         |
| SampleHoleMinutes               | 5     | a longer hole in the samples, outside the power drill, is NOT CHECKED                                                                                                     | suggestion         |
| ClosePairSeconds                | 5     | readings of one value closer than this, at different times, are named in a note (never a FAIL)                                                                            | suggestion         |
| BufferDrainSeconds              | 600   | after the database is back, the buffer is empty within this                                                                                                               | soak test          |
| RecoverySeconds                 | 180   | everything else is healthy again within this                                                                                                                              | soak test (reboot) |
| MemoryWarmupMinutes             | 60    | memory is compared with its value after this                                                                                                                              | soak test          |
| MemoryMinLifetimeMinutes        | 90    | only programs that ran this long are judged                                                                                                                               | soak test          |
| MaxCounterResets                | 0     | counter reset events                                                                                                                                                      | soak test          |
| MaxBadQualityRows               | 0     | bad values                                                                                                                                                                | soak test          |
| MaxDroppedBufferRows            | 0     | readings thrown away                                                                                                                                                      | soak test          |
| SettleMinutes                   | 30    | waiting time before the final comparison                                                                                                                                  | NEW                |
| SampleSeconds                   | 60    | how often health and memory are recorded                                                                                                                                  | NEW                |
| HandStepWaitMinutes             | 1440  | a hand step nobody confirms within this is skipped (NOT CHECKED)                                                                                                          | NEW                |

### How long "line down" can take

The collector reads one meter at a time. A meter counts as offline after 3 failed rounds of its main block,
and "line down" comes when every meter is offline. Each failed read takes about 3 s (1 s, tried 3 times).
If the meters go silent between the last 2-second read and the full minute, the collector first works through the once-a-minute
blocks of every meter (4 per PM5500) before it counts any failure. So the worst case is about
`meters x 12 s + meters x 9 s`: about 210 s for 10 meters, 250 s for 12 and 420 s for 20. At another moment
it is about `meters x 9 s`. Meanwhile the meters are still shown as online. A "line down" drill that fails
on the 300 s limit with 15 meters or more can therefore be this, and not a fault of the installation.
A short test whose silence is shorter than the limit and sees no "line down" says NOT CHECKED.
"Line down" can come later than 300 s today when 12 or more meters hang on one open connection (known; the
collector change waits for the owner).

### The script always ends by itself

It never waits or grows without end. Besides the limits above it has three limits of its own. When one is
reached it writes why in `rehearsal.log` and ends with exit code 3; every program it started (the meter
simulator, database queries) ends with it, also when its window is closed or it is killed.

| Limit                                                                         | Default                                             | Option                |
| ----------------------------------------------------------------------------- | --------------------------------------------------- | --------------------- |
| Total time                                                                    | the days of the run + 2 more days + the settle time | `-MaxRunMinutes`      |
| Time of one step (a service action, a database query, working out the result) | 30 minutes                                          | `-StepTimeoutSeconds` |
| Memory of the script itself                                                   | 1024 MB                                             | `-MaxMemoryMB`        |

A short test run (`-SimulateServices`) also ends when the program that started it is gone. The column
`scriptmb` in `samples.csv` shows the script's own memory. A row of that file damaged by a power cut is skipped, and the result says how many were. After an end by a limit, read the log, then
`-Resume` continues the run.

### How the energy is compared

The simulated meters count in whole watt-hours. Near the start and near the end, on a full hour, the script holds them at zero load for 6 minutes, so their counters stand still, writes the counters down, and later asks the API for the energy between those two hours. The two must be **equal to the watt-hour**. The result file shows, for every meter, what the simulator produced, what the API reports and the difference. Because of these two quiet moments a run is up to 2 hours longer than 7 days. The simulator writes its counters to disk every second and, after a restart, starts them a little higher (10 seconds of load), so a power cut never makes a counter go back.

The drill lengths are those in the table at the top. The run is 7 days (`-Days`), with 12 simulated meters (`-Meters`, 10 to 20).

## For developers: testing the script

Tests: `Invoke-Pester tools\rehearsal` (the Pester 3 that comes with Windows; CI does not run it).

A short run without touching any Windows service, on a throwaway database: `-Run -SimulateServices -Days 2 -MinutesPerDay 8`, with `-ServiceHook <script>` that stops and starts your own processes. Its result file says `SIMULATED RUN`. Without a hook the collector, API and database drills are `NOT CHECKED`. A simulated run ends `INCOMPLETE` at best, because the power drill needs a real power cut.
