# Backup and restore (TimescaleDB)

Scripts live in `db/scripts/`: `backup.ps1` / `backup.sh` and `restore.ps1` / `restore.sh`. CI (`.github/workflows/db-ci.yml`)
runs backup then restore on a seeded database and fails unless the restored copy matches (row counts and content hashes
of every table and continuous aggregate in `public`, **and of every table in the `app` schema** (users, sessions, hierarchy,
tariff and other settings, report templates and runs, alarms, audit), `schema_migrations`, background-job inventory,
compressed-chunk counts). The check is `db/scripts/restore-facts.sql`; it prints only counts and md5 hashes of rows, never row
values, so password hashes and report files never reach a log.

## Backup

```powershell
.\db\scripts\backup.ps1 -Dsn postgres://postgres@127.0.0.1:5432/ems_dev -Dir D:\Backups\ems -Keep 14 `
    -PasswordFile $env:USERPROFILE\.qtech-ems\pgpass.txt
```

```sh
db/scripts/backup.sh -d postgres://postgres@localhost:5432/ems_dev -o /var/backups/ems -k 14 -p /etc/ems/pgpass
```

- Writes `<dir>\<db>-<yyyyMMdd-HHmmss>.dump` (`pg_dump -Fc`) and `<same>.dump.sha256` (`sha256sum` format), then deletes all but the newest `Keep` dumps of that database (default 14).
- Password: `PGPASSWORD`, or the first line of the password file, or inside the DSN. It is never printed (DSN is masked) and never on a command line.
- Exit code is non-zero on any failure; a failed dump leaves no partial file.
- `pg_dump` prints a harmless warning about circular foreign keys on `continuous_agg` (TimescaleDB catalog); ignore it.
- Use `pg_dump` 17 against a 17 server. On Windows the scripts fall back to `C:\Program Files\PostgreSQL\17\bin`; `backup.sh`/`restore.sh` honour `PG_BIN`.

## Targets (RPO and RTO) - proposed, waiting for the owner

These numbers are a proposal by the orchestrator. They are not decided until the owner confirms them.

- **RPO (most data we can lose): 24 hours (proposed).** One backup per night; a restore returns the data to the time of that dump. Readings written after it are not in it. The collector buffer only holds readings that were never delivered, so it does not fill the gap.
- **RTO (time to be running again from a backup): 4 hours (proposed target).** From the decision to restore to the system running again. Measured on the development test server (restore only, 2026-12-16): 54 s for a 28 MB dump holding 6 million readings, 3 s for a small database, plus 27 s to run the full verification. That is roughly 2 s per MB of dump; a much larger database is an estimate until the drill is run on it, so record the real `done in N s` at every drill. Add the time to find the right dump, stop and start services and switch the databases over (about 15 minutes by hand).
- **Stale-copy rule (proposed): the newest copy must be younger than 36 hours;** if it is older, treat the nightly job as failed.

## Second copy (off the database machine)

A backup on the same disk as the database is not a backup. Both scripts take an optional second location (a second disk, or a NAS share such as `\\nas\ems-backup`):

```powershell
.\db\scripts\backup.ps1 -Dsn postgres://postgres@127.0.0.1:5432/ems_dev -Dir D:\Backups\ems -Keep 14 `
    -PasswordFile C:\ProgramData\QtecEMS\pgpass.txt -CopyTo \\nas\ems-backup
```

```sh
db/scripts/backup.sh -d postgres://postgres@localhost:5432/ems_dev -o /var/backups/ems -k 14 -p /etc/ems/pgpass -c /mnt/nas/ems-backup/<server-name>
```

- **The second location must already exist.** The scripts never create it, so an unmounted NAS cannot make them write to the local disk. If the folder is missing the script prints "second location not found - is the NAS mounted?" and exits 3.
- **Open question for the owner: how to keep several servers apart on one NAS.** The retention (`Keep`) is applied per database name in the folder you give. If two servers use the same folder and the same database name, their dumps mix and one server's retention deletes the other's. Two ways to avoid it: one folder per server, or the server name in the path (for example `\\nas\ems-backup\<server-name>`). The scripts work with either; until the owner decides, use a separate folder for each server (or a different database name).
- Order: dump -> `.sha256` -> local retention -> copy. Dump and `.sha256` are copied to `.part` names, the dump's SHA-256 is recomputed and must equal the original, then the checksum is renamed first and the dump last (a dump that is visible always has its checksum). The same `Keep` retention is applied to the second location. Leftover `.part` files of an interrupted earlier copy are deleted at the start of the copy step.
- If the second location is missing, full, or the copy does not verify: an error line is printed, nothing partial is left there, and the exit code is **3**. The local backup is still good and kept. Exit 1 means the dump itself failed.
- A warning is printed (the backup still succeeds) when the second location is on the same disk or volume as the first: that does not protect against a disk failure.
- Nothing about the second location is secret: no password goes in the script or in the task. A share needs the account that runs the task to have write access to it (the SYSTEM account usually has none; use a service account).
- Dumps hold all data in clear text: restrict who can read the second location as well.

## Nightly schedule (Windows Task Scheduler)

`db/scripts/install-nightly-backup.ps1` registers the task (run it in an elevated PowerShell). It is safe to run again (it replaces the task of the same name) and `-WhatIf` shows what it would do without changing anything:

```powershell
.\db\scripts\install-nightly-backup.ps1 -Dsn postgres://postgres@127.0.0.1:5432/ems_dev -Dir D:\Backups\ems `
    -CopyTo \\nas\ems-backup -PasswordFile C:\ProgramData\QtecEMS\pgpass.txt -WhatIf
```

Drop `-WhatIf` to register it. The task points at the script in the folder you ran it from, so **install from a permanent folder** (for example `C:\QtecEMS\db\scripts`), never a temporary copy. Run it in an elevated PowerShell: `-WhatIf` does not check this, the real run fails with "access denied" if it is not elevated. Defaults: task `QtecEMS-DB-Backup`, daily 02:00, `-Keep 14`, runs as SYSTEM. `-Time`, `-TaskName`, `-Keep` change those; `-RunAs <account>` runs it as another account (Windows asks for that account's password and Task Scheduler keeps it; the script never sees it).

- The script refuses a DSN that contains a password. The password comes from `-PasswordFile`: a one-line file that only the account running the task can read. Restrict it, for example `icacls C:\ProgramData\QtecEMS\pgpass.txt /inheritance:r /grant:r "SYSTEM:R" "BUILTIN\Administrators:F"`. The script warns if Everyone/Users can read the file.
- The task is stopped after 2 hours (`ExecutionTimeLimit`); a dump or copy that takes longer is cut off and the task shows a failure. If the database ever needs more, change the limit in the installer.
- The person who runs the restore drill needs read access to the password file too (or must supply the password another way); the file is restricted to the task account.
- Check: `schtasks /Run /TN "QtecEMS-DB-Backup"` then `schtasks /Query /TN "QtecEMS-DB-Backup" /V /FO LIST` (Last Result must be 0; 3 means the second copy failed). Remove: `Unregister-ScheduledTask -TaskName QtecEMS-DB-Backup -Confirm:$false`.
- On Linux use a plain `crontab` line with `backup.sh` (with `-c` for the second copy).

## Restore

```powershell
.\db\scripts\restore.ps1 -Backup D:\Backups\ems\ems_dev-20261201-020000.dump `
    -AdminDsn postgres://postgres@127.0.0.1:5432/postgres -Target ems_restored -PasswordFile ...
```

```sh
db/scripts/restore.sh -b ems_dev-20261201-020000.dump -a postgres://postgres@localhost:5432/postgres -t ems_restored
```

Steps: verify the `.sha256` (skip: `-SkipChecksum` / `-C`) -> create `<Target>` (fails if it exists; `-Force` / `-f` drops it first)
-> check that every login named in the dump exists -> `CREATE EXTENSION timescaledb` -> `timescaledb_pre_restore()` -> `pg_restore -Fc`, keeping the owners (no `-j`; parallel restore is not supported for TimescaleDB)
-> `timescaledb_post_restore()` -> the database is given to the owner of schema `app` -> check `schema_migrations` is clean and equals the highest `db/migrations` file (skip: `-SkipVersionCheck` / `-S`, only when restoring an older backup on purpose).
`pg_restore` errors are filtered: only `extension "timescaledb" already exists` (and its comment) is tolerated; anything else fails.
Owners are kept, so the restored database belongs to the same login as the original (usually `ems`). The administrator must be a superuser, and the logins must exist on the server first. The script ends with `ready to start the services` or `do not start the services`: see [ops/restore-ownership.md](ops/restore-ownership.md), which also repairs a copy restored by an older script.
The restore is always into a new database name; to replace production, stop the collector, restore under a new name, verify, then rename databases (`ALTER DATABASE ... RENAME`) or point the DSN at it.

### If a restore fails

- A half-restored database is left behind. Drop it (`DROP DATABASE <target>;`) or run again with `-Force`.
- If the newest dump fails its checksum (`CHECKSUM MISMATCH`), do not use `-SkipChecksum`. Try the next older dump in the **second location**, then the local copy of the same dump, then the next older local one. Each older dump means more data lost (the RPO grows by a day). If none verifies, stop and escalate to the developer/owner.

## Restore drill (do quarterly, and after any TimescaleDB/PostgreSQL upgrade)

Takes about 15 minutes plus the restore time. It never touches the live database. Needs the password file and a PostgreSQL 17 + TimescaleDB server with free disk of about 3x the dump size.

1. Pick the newest dump from the **second location** (that proves the copy is usable), and note its name and size.
2. Restore it into a new database and write down the printed time:
   ```powershell
   .\db\scripts\restore.ps1 -Backup \\nas\ems-backup\ems_dev-<yyyyMMdd-HHmmss>.dump `
       -AdminDsn postgres://postgres@127.0.0.1:5432/postgres -Target ems_drill -PasswordFile C:\ProgramData\QtecEMS\pgpass.txt
   ```
   It must print `checksum ok`, `schema_migrations version N ok` and `done in N s`. That number is the restore part of the RTO.
3. Check that the numbers match the live database. The live database has moved on since last night, so compare the app schema (`-Scope app` leaves out the tables and columns that change every minute on a live system: alarm, alarm_transition, incident, user_session, login_attempt, and app_user.failed_count / locked_until). Stop the collector first if you also want the readings compared:
   ```powershell
   .\db\scripts\verify-restore.ps1 -SourceDsn postgres://postgres@127.0.0.1:5432/ems_dev `
       -RestoredDsn postgres://postgres@127.0.0.1:5432/ems_drill -Scope app -PasswordFile C:\ProgramData\QtecEMS\pgpass.txt
   ```
   It lists the row count of every app table and ends with `OK: restored database matches the source`. `audit_event` and `report_run` grow and are also trimmed by retention, so on a live database they may differ (rows written after the dump, rows deleted since, and `report_run` status changes after the dump are all expected). If one of them differs, compare counts over a window both sides still have. On `ems_drill` run `SELECT count(*), max(time) FROM app.audit_event;` (for `report_run` use `requested_at`), and on the live database `SELECT min(time) FROM app.audit_event;`. Then run `SELECT count(*) FROM app.audit_event WHERE time > '<live min>' AND time <= '<restored max>';` on **both** databases; the two counts must be equal (same for `report_run` with `requested_at`). Any other table differing is a problem: stop and escalate. `-Scope all` also compares readings, energy, jobs and chunks and is meant for a source that is not changing. On Linux, run `psql -X -q -At -v scope=app -d <dsn> -f db/scripts/restore-facts.sql` on both databases and `diff` the output.
4. Smoke-test on `ems_drill`. The last reading must be close to the dump time: `SELECT max(time) FROM counter_reading;`. Yesterday's energy from `energy_1d`, with the time zone written out (`energy_1d` buckets are Asia/Karachi days): `SELECT bucket AT TIME ZONE 'Asia/Karachi' AS day, sum(energy) FROM energy_1d WHERE bucket >= (date_trunc('day', now() AT TIME ZONE 'Asia/Karachi') - interval '1 day') AT TIME ZONE 'Asia/Karachi' AND bucket < date_trunc('day', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi' GROUP BY 1;` (it should return one row with a plausible number; when the drill runs on the day after the dump, yesterday is the dump day itself).
5. `DROP DATABASE ems_drill;` and record date, dump name, size, restore seconds and outcome in the drill log.

## Caveats

- The TimescaleDB version on the restore server must be the same as (or newer-compatible per the TimescaleDB upgrade path with) the version that took the dump; the target must have the same PostgreSQL major version as the dump. Restore with matching versions, then upgrade (`ALTER EXTENSION timescaledb UPDATE`) as a separate step.
- Never run `pg_restore` into a database with data; always a fresh database (the scripts enforce it).
- Background jobs (continuous-aggregate refresh, columnstore, `ems_energy_*` jobs) are restored by `timescaledb_post_restore()`; they run on the restored server immediately, so do not restore next to a live collector pointing at the same data unless intended.
- Dumps contain all data in clear text: protect the backup folder and the off-machine copy.
