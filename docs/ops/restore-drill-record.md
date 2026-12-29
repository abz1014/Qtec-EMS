# Restore drill: how to run it, and the record

Plan item E-2. A restore drill proves that a backup can really be brought back. It restores one backup file into a new scratch database next to the live one, compares the numbers, checks that the EMS could run on the copy, times it, and writes down pass or fail. The live database is only read.

Do it once after the install, then every three months, and after any PostgreSQL or TimescaleDB upgrade.

**A drill needs both EMS services stopped** for about 30 minutes: nobody can sign in and no meter is read. For example: stop at 10:00, take the backup at 10:20, start again at about 10:30. Agree a time first.

Whether it can pass depends on the release on the PC: see "An older release" below.

## What you need

- A backup file ending in `.dump`, with its `.dump.sha256` file next to it. Take it from the second location (NAS or second disk): that proves the copy is usable.
- The file `tools\rehearsal\restore-drill.ps1` of the release folder. If your release does not have it, take it from the source code.
- The password of the PostgreSQL administrator (`postgres`) in a one-line text file that only Administrators can read. Delete the file after the drill.
- On a new PC, run the installer first: the logins `ems` and `ems_app_rw` must exist, or the restore fails.
- Free disk space of about three times the size of the backup file.
- Your own account needs read access to the second place. The installer lets only Administrators and the backup account read the backup folder.
- For a full PASS, the database must not have changed since the backup was taken. So: stop **both** services, wait 20 minutes, take a fresh backup, run the drill, start both again. The wait is needed because after the services stop the database still counts in the background, most of it within 15 minutes. The collector alone is not enough: the web part writes to the database by itself (the alarm check notes every 15 seconds that it is alive).

## Run it

First, if you want a record file, copy this document to a private folder, for example `C:\secure\restore-drill-record.md`. Do not put filled-in rows with server names or folders into the source code repository: it is public.

Open PowerShell **as Administrator** and go to the folder that holds `restore-drill.ps1` (for example `cd E:\ems-release\tools\rehearsal`). In the commands, write your own database name where you see `ems_site`, and your own backup folder and file name. Replace everything in `<...>`, the two brackets included.

```powershell
Set-ExecutionPolicy -Scope Process Bypass
Stop-Service QtechEmsCollector, QtechEmsApi
Start-Sleep -Seconds 1200   # wait 20 minutes before the backup
schtasks /Run /TN "QtecEMS-DB-Backup"
schtasks /Query /TN "QtecEMS-DB-Backup" /V /FO LIST
```

Repeat the last line until "Status" is `Ready`. "Last Result" must then be `0`. On a workgroup PC that copies to a NAS in a second task, then run `schtasks /Run /TN "QtecEMS-DB-Backup-Copy"` and wait for it the same way.

Then find the newest file in the second location and run the drill on it:

```powershell
.\restore-drill.ps1 -Backup <second location>\ems_site-<date>-<time>.dump `
    -SourceDsn postgres://postgres@127.0.0.1:5432/ems_site `
    -AdminDsn postgres://postgres@127.0.0.1:5432/postgres `
    -PasswordFile C:\secure\pgadmin.txt `
    -ScriptsDir C:\ProgramData\QtecEMS\db\scripts `
    -RecordFile C:\secure\restore-drill-record.md `
    -RemoveDrillDatabase
```

Start the services again **whatever the result was**:

```powershell
Start-Service QtechEmsApi
Start-Service QtechEmsCollector
```

## What you should see

`checksum ok`, `schema_migrations version N ok`, `done in N s`, `OK: everything belongs to the application login ems`, `RESULT: ready to start the services that sign in as ems (database ems_drill)` (this is about the scratch copy only; the drill goes on, wait for the last RESULT line), `OK: restored database matches the source`, `checking that the EMS could run on the copy`, then a block headed "Restore drill record" ending in one of these:

| Result | Meaning | What to do |
|---|---|---|
| `PASS` (green) | Restored, row counts, energy totals and database rules match, the EMS could run on the copy, inside the 4-hour target. | Nothing. Keep the record. |
| `FAIL` (red) | Read the "Problem" line. | Do not ignore it. Send the whole screen to the developer. |
| `INCOMPLETE` (yellow) | Only settings tables were compared (`-Scope app`, used when the services could not be stopped). Energy totals were **not** checked. | Do a full drill when the services can be stopped. |

Common "Problem" lines:

| Problem | Meaning |
|---|---|
| `CHECKSUM MISMATCH` | The file is damaged. Try the next older backup and tell the developer. Never skip the checksum. |
| `missing ... .sha256` | The copy is incomplete. Copy both files again, or take another backup. |
| `the backup file is empty` | The backup did not finish. Check the backup task. |
| `pg_restore reported unexpected errors` | The file cannot be read completely, or the server does not match the one that made it. Send the lines above it to the developer. |
| `not owned by ems`, `cannot write to`, `cannot change the schema`, `background jobs fail` | See "An older release" below. If "Row counts" and "Energy totals" both say `match`, the backup itself is good. Tell the developer. |
| `the login ems does not exist on this server` | The application login is missing on this server, or it has another name (`-AppUser <name>`). |
| `these database logins do not exist on this server` | Nothing was restored. Run the installer first (it creates the logins), or call the developer. |
| `pg_restore ended early` | The copy is only half restored. Do not use it; run the drill again. |
| `do not start the services on ...` | The restore script refused the copy. The rest of the line says why. Do not use the copy; send the screen to the developer. |
| `database rules of the copy differ` | The copy has lost or changed a key, index, trigger, function, number counter or job setting. It can also mean that the source was changed after the backup, for example by an upgrade: take a fresh backup and repeat once. If it says the same again, do not use the copy; send the screen to the developer. |
| `the database is at version X, the software needs version Y` | The backup is older or newer than the scripts in `-ScriptsDir`. Take a fresh backup, or call the developer. |
| `restored database differs from the source` | The numbers are not equal. Check both services were stopped, and 20 minutes had passed, before the backup. The database's own background jobs still run: if only lines with `chunks`, `job`, `energy_...` or `number counter` differ, take a fresh backup and repeat once. Otherwise send the DIFF lines to the developer. |

The drill refuses to start if the target database already exists, is named `ems_demo` or is the source database. A target name may hold small letters, digits and `_`, 63 characters at most. It deletes only a database that its own run made. If it leaves a scratch database behind, it says so and gives the command that deletes it. If you stop it half way (Ctrl+C), delete the scratch database by hand (you are asked for the `postgres` password):

If `PGHOSTADDR` or `PGSERVICE` is set on this PC, a `psql` command typed by hand goes to another server than the one in it: clear both first, in the same window, with `$env:PGHOSTADDR = $null; $env:PGSERVICE = $null` (see [restore-ownership.md](restore-ownership.md)).

```powershell
& "C:\Program Files\PostgreSQL\17\bin\psql.exe" -h 127.0.0.1 -U postgres -d postgres -c "DROP DATABASE ems_drill;"
```

The comparison looks at the rows, the energy totals and the database rules (keys, indexes, triggers, functions, number counters, jobs switched on). It does not compare who may read or write each table.

The time in the record covers the restore and the comparison only. A real recovery also needs time to find the backup, stop services and switch databases, and (if the PC is lost) a spare PC with the software ready.

## An older release: the EMS cannot run on a restored copy

Older restore scripts make the administrator the owner of everything they restore. The application login (`ems`) can then still read, and change settings and users, but **cannot save meter readings or events**, the background jobs that compute energy fail, and the next upgrade would fail. The drill then ends in `FAIL`, and that is correct. Do not switch the EMS to such a copy without repairing it.

A release with the fix prints `RESULT: ready to start the services` at the end of the restore, and has `docs\ops\restore-ownership.md`, which also says how to repair an older copy.

The drill script checks this itself. It acts as the login inside the scratch copy (no password needed, but `-AdminDsn` must be the `postgres` administrator).

## Drills run on the development PC

| Date | What | Result |
|---|---|---|
| 2026-12-24 | Small test database made for the purpose (5,760 counter readings, 0.3 MB backup), not real plant data. Good backup (with a stand-in application login): numbers match, restore 9 s, total 14 s. Damaged, incomplete, empty and checksum-less files, and changed source data, all ended in FAIL. | FAIL, as expected: EMS cannot run on the copy (old restore scripts) |
| 2026-12-25 | Small test database made for the purpose (database migrations up to 34). Once with the fixed restore scripts, once with the older ones. | PASS with the fixed scripts; FAIL with the older ones |
| 2026-12-26 | Small test database made for the purpose (database migrations up to 36, fixed restore scripts, with a stand-in application login): restore 3 s, total 4 s. A rule changed or added in the source after the backup ended in FAIL. | PASS |

The time for a real plant database is not known yet. Measure it at each drill.

## Record

Add one line per drill (the script does this for `-RecordFile`). Keep this table as the last thing in the file.

| Date and time | Backup file | Where the copy was | Bytes | Restore s | Total s | Row counts | Database rules | Energy totals | EMS can run on it | Result | Problem |
|---|---|---|---|---|---|---|---|---|---|---|---|
