# Backup and restore (TimescaleDB)

Scripts live in `db/scripts/`: `backup.ps1` / `backup.sh` and `restore.ps1` / `restore.sh`. CI (`.github/workflows/db-ci.yml`)
runs backup then restore on a seeded database and fails unless the restored copy matches (row counts and content hashes
of every table and continuous aggregate, `schema_migrations`, background-job inventory, compressed-chunk counts).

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

## Nightly schedule (Windows Task Scheduler)

Use a password file readable only by the account that runs the task (`icacls <file> /inheritance:r /grant:r "<account>:R"`).
Run as SYSTEM (works with no one logged on; put the file under `C:\ProgramData\QtecEMS\` and grant `SYSTEM:R`):

```powershell
schtasks /Create /TN "QtecEMS-DB-Backup" /SC DAILY /ST 02:00 /RU SYSTEM /RL HIGHEST /F `
  /TR "powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\QtecEMS\db\scripts\backup.ps1 -Dsn postgres://postgres@127.0.0.1:5432/ems_dev -Dir D:\Backups\ems -Keep 14 -PasswordFile C:\ProgramData\QtecEMS\pgpass.txt"
```

Or as a specific user (prompts for that user's password; `/RU` account needs "Log on as a batch job"):

```powershell
schtasks /Create /TN "QtecEMS-DB-Backup" /SC DAILY /ST 02:00 /RU "%USERDOMAIN%\%USERNAME%" /RP * /F `
  /TR "powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\QtecEMS\db\scripts\backup.ps1 -Dsn postgres://postgres@127.0.0.1:5432/ems_dev -Dir D:\Backups\ems -Keep 14 -PasswordFile %USERPROFILE%\.qtech-ems\pgpass.txt"
```

Check: `schtasks /Run /TN "QtecEMS-DB-Backup"` then `schtasks /Query /TN "QtecEMS-DB-Backup" /V /FO LIST` (Last Result must be 0).
Nightly dumps are also a plain `crontab` line with `backup.sh` on Linux.

## Off-machine copy (Phase 7)

A backup on the same disk as the database is not a backup. In Phase 7 add a step after `backup.ps1` that copies the newest
`.dump` and `.sha256` off the machine (second disk is the minimum; preferably another site or object storage, e.g. robocopy to a NAS,
`rclone`/`azcopy` to a bucket) and alert when the newest copy is older than 36 hours. Keep the checksum with the dump: `restore` refuses a dump whose hash does not match.

## Restore

```powershell
.\db\scripts\restore.ps1 -Backup D:\Backups\ems\ems_dev-20261201-020000.dump `
    -AdminDsn postgres://postgres@127.0.0.1:5432/postgres -Target ems_restored -PasswordFile ...
```

```sh
db/scripts/restore.sh -b ems_dev-20261201-020000.dump -a postgres://postgres@localhost:5432/postgres -t ems_restored
```

Steps: verify the `.sha256` (skip: `-SkipChecksum` / `-C`) -> create `<Target>` (fails if it exists; `-Force` / `-f` drops it first)
-> `CREATE EXTENSION timescaledb` -> `timescaledb_pre_restore()` -> `pg_restore -Fc --no-owner` (no `-j`; parallel restore is not supported for TimescaleDB)
-> `timescaledb_post_restore()` -> check `schema_migrations` is clean and equals the highest `db/migrations` file (skip: `-SkipVersionCheck` / `-S`, only when restoring an older backup on purpose).
`pg_restore` errors are filtered: only `extension "timescaledb" already exists` (and its comment) is tolerated; anything else fails.
`--no-owner` means all objects belong to the restoring role; grant to `ems` afterwards if you restore under another role.
The restore is always into a new database name; to replace production, stop the collector, restore under a new name, verify, then rename databases (`ALTER DATABASE ... RENAME`) or point the DSN at it.

## Restore drill (do quarterly, and after any TimescaleDB/PostgreSQL upgrade)

1. Pick the newest dump (and an older one) from the backup folder, ideally the copy from the off-machine location.
2. `restore.ps1 ... -Target ems_drill`; it must print `checksum ok` and `schema_migrations version N ok`.
3. Compare with the live DB: row counts of `counter_reading`, `sample`, `event`, `energy_1m` up to the backup time; `SELECT proc_name, count(*) FROM timescaledb_information.jobs GROUP BY 1` on both.
4. Smoke-test the app/collector against `ems_drill` (read-only), e.g. query `energy_1d` for yesterday.
5. `DROP DATABASE ems_drill;` and record date, dump name, duration and outcome.

## Caveats

- The TimescaleDB version on the restore server must be the same as (or newer-compatible per the TimescaleDB upgrade path with) the version that took the dump; the target must have the same PostgreSQL major version as the dump. Restore with matching versions, then upgrade (`ALTER EXTENSION timescaledb UPDATE`) as a separate step.
- Never run `pg_restore` into a database with data; always a fresh database (the scripts enforce it).
- Background jobs (continuous-aggregate refresh, columnstore, `ems_energy_*` jobs) are restored by `timescaledb_post_restore()`; they run on the restored server immediately, so do not restore next to a live collector pointing at the same data unless intended.
- Dumps contain all data in clear text: protect the backup folder and the off-machine copy.
