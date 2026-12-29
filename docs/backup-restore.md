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
- `backup.ps1` writes to `<name>.dump.part`, checks it with `pg_restore --list` and renames it only after the checksum is written. It counts only dumps that have their `.sha256` (others are left in place and reported), and never removes the dump it just made, even when the PC clock was set back. `-NoPrune` removes nothing: `install.ps1` and `upgrade.ps1` use it for the backup taken before a change.
- Password: `PGPASSWORD`, or the first line of the password file, or inside the DSN. It is never printed (DSN is masked) and never on a command line.
- Exit code is non-zero on any failure; a failed dump leaves no partial file.
- `pg_dump` prints a harmless warning about circular foreign keys on `continuous_agg` (TimescaleDB catalog); ignore it.
- Use `pg_dump` 17 against a 17 server. On Windows the scripts fall back to `C:\Program Files\PostgreSQL\17\bin`; `backup.sh`/`restore.sh` honour `PG_BIN`.

## Targets (RPO and RTO)

Decided by the owner (answers 5 and 188, 2026-12-17): at most 24 hours of data lost, 4 hours to restore, an alert when the newest copy is older than 36 hours, 14 copies kept plus weekly copies kept 8 weeks. **The weekly copies and the alert are not built yet.** Only the workgroup copy task reports a stale dump (exit code 3).

- **RPO (most data we can lose): 24 hours.** One backup per night; a restore returns the data to the time of that dump. Readings written after it are not in it. The collector buffer only holds readings that were never delivered, so it does not fill the gap.
- **RTO (time to be running again from a backup): 4 hours.** A 4 hour restore needs a ready installer image or a spare PC: see "Before a failure: what must be ready" below. From the decision to restore to the system running again. Measured on the development test server (restore only, 2026-12-16): 54 s for a 28 MB dump holding 6 million readings, 3 s for a small database, plus 27 s to run the full verification. That is roughly 2 s per MB of dump; a much larger database is an estimate until the drill is run on it, so record the real `done in N s` at every drill. Add the time to find the right dump, stop and start services and switch the databases over (about 15 minutes by hand).
- **Stale-copy rule: the newest copy must be younger than 36 hours;** if it is older, treat the nightly job as failed.

### Before a failure: what must be ready

To restore within 4 hours, have one of these before anything breaks, and check it at every restore drill:

- a spare PC with Windows, PostgreSQL 17 and TimescaleDB (same versions as the live PC) already installed, or
- an installer image or kit that sets one up: the PostgreSQL and TimescaleDB installers, the release folder of the running version, `site.yaml`, and the place where the passwords are kept.

The release folder has these instructions (`docs\`), the installer and the restore scripts (`db\scripts`). What the dump does not hold, and what to write down: [ops/install.md](ops/install.md#before-a-failure).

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
- **One folder per site and server** on the NAS (owner answer 6): `\\nas\qtec-ems\<site>\<server>`. Retention is applied per database name in the folder you give, so two servers in one folder would delete each other's dumps.
- Order: dump -> `.sha256` -> local retention -> copy. Dump and `.sha256` are copied to `.part` names, the dump's SHA-256 is recomputed and must equal the original, then the checksum is renamed first and the dump last (a dump that is visible always has its checksum). The same `Keep` retention is applied to the second location. Leftover `.part` files of an interrupted earlier copy are deleted at the start of the copy step.
- If the second location is missing, full, or the copy does not verify: an error line is printed, nothing partial is left there, and the exit code is **3**. The local backup is still good and kept. Exit 1 means the dump itself failed.
- A warning is printed (the backup still succeeds) when the second location is on the same disk or volume as the first: that does not protect against a disk failure.
- No NAS password goes in a script or on a command line. SYSTEM reaches a share as the computer account on a domain PC; a workgroup PC needs the local account described under "Second copy on a NAS".
- **Protect the backup folders, local and remote.** Dumps hold all data in clear text. Worse than reading: anyone who can write to a backup folder can delete a dump, or replace a dump together with its `.sha256`, and a restore runs that file as the database superuser. The checksum proves the file was not damaged, not who wrote it.
  `install.ps1` **locks** the local backup folder (and a second copy on a local disk): only SYSTEM, Administrators and, on a workgroup PC, `svc-qtec-backup` (read only) can open it. Rights added by hand are removed. Restoring therefore needs an **elevated** (Administrator) PowerShell. The folder must be on a local NTFS or ReFS drive, not a whole drive, and hold nothing but EMS dumps; the installer stops otherwise. **The NAS share is not locked by the installer: set its rights on the NAS.** `upgrade.ps1` changes no rights; it warns when others can write to the folder.

## Nightly schedule (Windows Task Scheduler)

On an installed system `install.ps1 -BackupDir <folder>` does this for you, with the read-only login `ems_backup` (see [ops/install.md](ops/install.md)). The steps below are for doing it by hand.

`db/scripts/install-nightly-backup.ps1` registers the task (run it in an elevated PowerShell). It is safe to run again (it replaces the task of the same name) and `-WhatIf` shows what it would do without changing anything:

```powershell
.\db\scripts\install-nightly-backup.ps1 -Dsn postgres://postgres@127.0.0.1:5432/ems_dev -Dir D:\Backups\ems `
    -CopyTo \\nas\ems-backup -PasswordFile C:\ProgramData\QtecEMS\pgpass.txt -WhatIf
```

Drop `-WhatIf` to register it. The task points at the script in the folder you ran it from, so **install from a permanent folder** (for example `C:\QtecEMS\db\scripts`), never a temporary copy. Run it in an elevated PowerShell: `-WhatIf` does not check this, the real run fails with "access denied" if it is not elevated. Defaults: task `QtecEMS-DB-Backup`, daily 02:00, `-Keep 14`, runs as SYSTEM. `-Time`, `-TaskName`, `-Keep` change those; `-RunAs <account>` runs it as another account (Windows asks for that account's password and Task Scheduler keeps it; the script never sees it).

- The script refuses a DSN that contains a password. The password comes from `-PasswordFile`: a one-line file that only the account running the task can read. Restrict it, for example `icacls C:\ProgramData\QtecEMS\pgpass.txt /inheritance:r /grant:r "*S-1-5-18:R" "*S-1-5-32-544:F"`. The script warns if Everyone/Users can read the file.
- The task is stopped after 2 hours (`ExecutionTimeLimit`); a dump or copy that takes longer is cut off and the task shows a failure. If the database ever needs more, change the limit in the installer.
- The person who runs the restore drill needs read access to the password file too (or must supply the password another way); the file is restricted to the task account.
- Check: `schtasks /Run /TN "QtecEMS-DB-Backup"` then `schtasks /Query /TN "QtecEMS-DB-Backup" /V /FO LIST` (Last Result must be 0; 3 means the second copy failed). Remove: `Unregister-ScheduledTask -TaskName QtecEMS-DB-Backup -Confirm:$false`.
- On Linux use a plain `crontab` line with `backup.sh` (with `-c` for the second copy).

## Second copy on a NAS

Create the folder first, one per site and server: `\\nas\qtec-ems\<site>\<server>`. Use the `\\server\share` form; a mapped drive letter is not visible to a task.

### Domain PC

1. On the NAS, give the computer account `DOMAIN\PCNAME$` write access to the share and the folder.
2. Install with `-BackupDir D:\Backups\ems -BackupCopyTo \\nas\qtec-ems\<site>\<server>`. One task (SYSTEM) dumps and copies.
3. Test: `schtasks /Run /TN "QtecEMS-DB-Backup"`, then `schtasks /Query /TN "QtecEMS-DB-Backup" /V /FO LIST`. Last Result 0 and a new `.dump` and `.sha256` on the NAS.

### Workgroup PC

SYSTEM cannot sign in to a NAS without a domain, so the copy runs as the local account `svc-qtec-backup`.

1. On the NAS, create a user that may write to that folder only.
2. Install with the same options. For a new `svc-qtec-backup` the installer makes a long random password that never expires and **shows it once** on screen: put it in your password safe before you press Enter. For an existing account it asks for its password. This registers `QtecEMS-DB-Backup` (dump, SYSTEM) and `QtecEMS-DB-Backup-Copy` (copy, 2 hours later), and lets the account read the backup folder.
3. Store the NAS login in that account's Credential Manager. Both passwords are typed (or pasted) at prompts, never on the command line (`<nas>` is the server name exactly as in the path):
   ```powershell
   runas /user:.\svc-qtec-backup "cmdkey /add:<nas> /user:<nas-user> /pass"
   ```
4. Test both: run `QtecEMS-DB-Backup`, wait until it has finished, then run `QtecEMS-DB-Backup-Copy`. Both need Last Result 0 and the dump must be on the NAS.
5. If the copy task does not start (error `0x80070569`), give `svc-qtec-backup` the right "Log on as a batch job" (`secpol.msc`, Local Policies, User Rights Assignment).

The copy task ends with an error (3) when the copy fails or the newest dump is older than 36 hours. When the newest dump is older than 24 hours (the PC was off at night, so both tasks start together) or a dump is being written, it first waits up to an hour for the new one. A PC that stays off all night can still leave the NAS a day behind. If the account's password or the NAS password changes, repeat steps 3 and 4 (and for the account password, remove the copy task and run the installer again). If the account password is lost, set a new one yourself (`Set-LocalUser -Name svc-qtec-backup -Password (Read-Host -AsSecureString)`), then do the same.

PowerShell module logging, when a site has it switched on, may record the password given to Task Scheduler for `svc-qtec-backup`: check the logging policy, and change that password if it was recorded.

The installer never replaces an existing task. It checks each of the two, makes the one that is missing, tests the stored password of `ems_backup`, and lists in its summary what it did not apply. To set a task up anew: `Unregister-ScheduledTask -TaskName QtecEMS-DB-Backup -Confirm:$false` (and `QtecEMS-DB-Backup-Copy`), then run `install.ps1` again. After `uninstall.ps1 -RemoveData` both stored passwords are gone while the database logins remain: reinstall with `-ResetDbPassword -ResetBackupPassword` (every other tool that uses the `ems` login then needs the new password).

### Removing the backup setup

`uninstall.ps1` removes none of this. In an Administrator PowerShell:

1. `Unregister-ScheduledTask -TaskName QtecEMS-DB-Backup -Confirm:$false`, and the same for `QtecEMS-DB-Backup-Copy`.
2. Workgroup PC: delete the NAS login first, as that account (`runas /user:.\svc-qtec-backup "cmdkey /delete:<nas>"`), then `Remove-LocalUser svc-qtec-backup` and `icacls <backup folder> /remove svc-qtec-backup`. Remove its NAS user on the NAS.
3. In `psql` as the administrator: `DROP ROLE ems_backup;`.
4. Delete the dumps only when you are sure they are no longer needed.

## Restoring after a failed install

Use this when the installer says the services are left stopped and you want to go back instead of finishing the new release. It loses the readings written after the backup, so agree it with the developer first.

1. Keep the services stopped: `Stop-Service QtechEmsCollector, QtechEmsApi`. The installer or upgrade set them to start by hand, so a restart of the PC does not start them; step 6 sets them back. While they are stopped no meter is read.
2. Find the newest `.dump` taken before the failed run, in the backup folder given to the installer.
3. Restore it into a new database (never over the old one), as the PostgreSQL administrator:
   ```powershell
   Set-ExecutionPolicy -Scope Process Bypass
   cd C:\ProgramData\QtecEMS\previous\<time>\db\scripts     # after upgrade.ps1: these match the old version
   .\restore.ps1 -Backup <folder>\<database>-<yyyyMMdd-HHmmss>.dump -AdminDsn postgres://postgres@127.0.0.1:5432/postgres `
       -Target <database>_restored -PasswordFile <file with the administrator password>
   ```
   After a failed `install.ps1` there is no `previous` folder: use `db\scripts` of the release that matches the database in the backup (the one that was installed when it was taken).
4. Check the owner, then swap the names.

   **Do not start the services on a restored database until the check says `OK: everything belongs to the application login ems`** (or the login your site uses). A database that belongs to the administrator looks fine on screen, but the collector's readings are refused, database jobs fail and the next upgrade fails.

   A current `restore.ps1` keeps the owners and ends with `RESULT: ready to start the services`. An older one (the copy in `previous\<time>` can be older) does not say this, and gives everything to the administrator. In that case, or if it says `do not start the services`, run the repair and then the check, with the two files from the `db\scripts` folder of the newest release you have:
   If `PGHOSTADDR` or `PGSERVICE` is set on this PC, a `psql` command typed by hand goes to another server than the one in it: clear both first, in the same window, with `$env:PGHOSTADDR = $null; $env:PGSERVICE = $null` (see [restore-ownership.md](ops/restore-ownership.md)).

   ```powershell
   & "C:\Program Files\PostgreSQL\17\bin\psql.exe" -h 127.0.0.1 -U postgres -d <database>_restored -v ON_ERROR_STOP=1 -f repair-ownership.sql
   & "C:\Program Files\PostgreSQL\17\bin\psql.exe" -h 127.0.0.1 -U postgres -d <database>_restored -f check-ownership.sql
   ```
   Details: [ops/restore-ownership.md](ops/restore-ownership.md).

   Then, in `psql` as the administrator, swap the names:
   ```sql
   ALTER DATABASE <database> RENAME TO <database>_failed;
   ALTER DATABASE <database>_restored RENAME TO <database>;
   ```
5. Put the old program files back: delete `bin`, `api`, `web`, `db` (and `node` if `previous` has one) in the install folder, move the folders from `previous\<time>` there, copy the content of `previous\<time>\templates` over `templates`, and copy `previous\<time>\VERSION.json` over `VERSION.json`. If `previous\upgrade-in-progress.json` exists, delete it (else the next upgrade tries to finish or repair the upgrade you have just undone).
6. Set both services back to start automatically, or nothing starts after the next restart of Windows, then start them and check both health addresses:
   ```powershell
   Set-Service QtechEmsApi -StartupType Automatic
   Set-Service QtechEmsCollector -StartupType Automatic
   Start-Service QtechEmsApi, QtechEmsCollector
   ```

## Restore

```powershell
Set-ExecutionPolicy -Scope Process Bypass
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
