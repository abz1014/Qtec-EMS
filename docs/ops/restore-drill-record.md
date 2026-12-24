# Restore drill: how to run it, and the record

Plan item E-2. A restore drill proves that a backup can really be brought back. It restores one backup file into a new scratch database next to the live one, compares the numbers, times it, and writes down pass or fail. The live database is only read.

Do it once after the install, then every three months, and after any PostgreSQL or TimescaleDB upgrade.

**What it does not prove:** that the EMS can run on the restored copy. Today it cannot without extra work, see "Known gap" below.

## What you need

- A backup file ending in `.dump`, with its `.dump.sha256` file next to it. Take it from the second location (NAS or second disk): that proves the copy is usable.
- The file `restore-drill.ps1` (folder `tools\rehearsal` of the source code; it is not inside the release folder, so copy it to the PC yourself).
- The password of the PostgreSQL administrator (`postgres`) in a one-line text file that only Administrators can read. Delete the file after the drill.
- Free disk space of about three times the size of the backup file.
- For a full PASS, the database must not have changed since the backup was taken. So: stop the collector, take a fresh backup, run the drill, start the collector again. No meter readings are taken while it is stopped, so agree a time first.

## Run it

Open PowerShell **as Administrator** in the folder that holds `restore-drill.ps1`. In the commands, write your own database name where you see `ems_site`, and your own backup folder and file name.

```powershell
Set-ExecutionPolicy -Scope Process Bypass
Stop-Service QtechEmsCollector
schtasks /Run /TN "QtecEMS-DB-Backup"
schtasks /Query /TN "QtecEMS-DB-Backup" /V /FO LIST
```

Repeat the last line until "Status" is `Ready` and "Last Result" is `0`. Then find the newest file in the second location and run the drill on it:

```powershell
.\restore-drill.ps1 -Backup <second location>\ems_site-<date>-<time>.dump `
    -SourceDsn postgres://postgres@127.0.0.1:5432/ems_site `
    -AdminDsn postgres://postgres@127.0.0.1:5432/postgres `
    -PasswordFile C:\secure\pgadmin.txt `
    -ScriptsDir C:\ProgramData\QtecEMS\db\scripts `
    -RecordFile C:\secure\restore-drill-record.md `
    -RemoveDrillDatabase
Start-Service QtechEmsCollector
```

Start the collector again **whatever the result was**.

On a workgroup PC that copies to a NAS in a second task, also run `schtasks /Run /TN "QtecEMS-DB-Backup-Copy"` after the first task has finished (installer part 2, pull request #328).

For `-RecordFile`, first copy this document to a private folder and give that copy. Do not put filled-in rows with server names or folders into the source code repository: it is public.

## What you should see

`checksum ok`, `schema_migrations version N ok`, `done in N s`, `OK: restored database matches the source`, then a block headed "Restore drill record" ending in one of these:

| Result | Meaning | What to do |
|---|---|---|
| `PASS` (green) | Restored, row counts and energy totals match, inside the 4-hour target. | Nothing. Keep the record. |
| `FAIL` (red) | Read the "Problem" line. | Do not ignore it. Send the whole screen to the developer. |
| `INCOMPLETE` (yellow) | Only settings tables were compared (`-Scope app`, used when the collector could not be stopped). Energy totals were **not** checked. | Do a full drill when the collector can be stopped. |

Common "Problem" lines:

| Problem | Meaning |
|---|---|
| `CHECKSUM MISMATCH` | The file is damaged. Try the next older backup and tell the developer. Never skip the checksum. |
| `missing ... .sha256` | The copy is incomplete. Copy both files again, or take another backup. |
| `the backup file is empty` | The backup did not finish. Check the backup task. |
| `pg_restore reported unexpected errors` | The file cannot be read completely, or the server does not match the one that made it. Send the lines above it to the developer. |
| `restored database differs from the source` | The numbers are not equal. Check the collector was stopped before the backup. If it was, send the DIFF lines to the developer. |

The drill refuses to start if the target database already exists, or if it is named `ems_demo`. If it leaves a scratch database behind, it says so and gives the command that deletes it.

The time in the record covers the restore and the comparison only. A real recovery also needs time to find the backup, stop services and switch databases, and (if the PC is lost) a spare PC with the software ready.

## Known gap: the EMS cannot run on a restored copy yet

The restore script makes the administrator the owner of every restored table. The application login (`ems`) then can still read, and change settings and users, but **cannot save meter readings or events**, and database background jobs that compute energy are not expected to work. Do not switch the EMS to a restored database without the developer.

## Drills run on the development PC

| Date | What | Result |
|---|---|---|
| 2026-12-24 | Small test database made for the purpose (5,760 counter readings, 0.3 MB backup), not real plant data. Good backup: restore 11 s, total 15 s. Damaged, incomplete, empty and checksum-less files, and changed source data, all ended in FAIL. | PASS |

The time for a real plant database is not known yet. Measure it at each drill.

## Record

Add one line per drill (the script does this for `-RecordFile`). Keep this table as the last thing in the file.

| Date and time | Backup file | Where the copy was | Bytes | Restore s | Total s | Row counts | Energy totals | Result | Problem |
|---|---|---|---|---|---|---|---|---|---|
