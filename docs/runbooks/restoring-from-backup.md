# Restoring from backup

## Symptom

The database is damaged, was lost, or wrong data must be brought back from an earlier night's dump. Also used for the quarterly restore drill.

## Checks

The full procedure is in [../backup-restore.md](../backup-restore.md). In short:

1. Find the backups. Each dump is `<database>-<yyyyMMdd-HHmmss>.dump` with a matching `.dump.sha256` file, in the folder set by `-Dir` of the scheduled task `QtecEMS-DB-Backup` (example `D:\Backups\ems`):

   ```powershell
   Get-ChildItem D:\Backups\ems | Sort-Object LastWriteTime -Descending | Select-Object -First 6 Name, Length, LastWriteTime
   schtasks /Query /TN "QtecEMS-DB-Backup" /V /FO LIST
   ```

   "Last Result" must be 0. Check the newest dump is from last night.
2. Is PostgreSQL itself running? If only the service is stopped, you do not need a restore: see [database-down.md](database-down.md).
3. Ask the owner/developer which dump to use. A restore returns the data to the time of that dump; later readings in the database are not in it.
4. Is the same PostgreSQL major version (17) and TimescaleDB version installed as when the dump was taken?
5. Where an off-machine copy of the backups is kept is not stated in the repo (it is a planned item) - ask the developer.

## Fix

The restore always goes into a NEW database name. Set `PGPASSWORD` first (or use `-PasswordFile`). `restore.ps1` checks the `.sha256`, creates the database, restores with the TimescaleDB steps and checks the migration version:

```powershell
.\db\scripts\restore.ps1 -Backup D:\Backups\ems\<database>-<yyyyMMdd-HHmmss>.dump `
    -AdminDsn postgres://postgres@127.0.0.1:5432/postgres -Target <database>_restored
```

It must print `checksum ok` and `schema_migrations version N ok`. To make the restored copy the live one:

1. Stop the collector: `Stop-Service QtechEmsCollector`, and stop the API (how it runs at the site is not stated in the repo - ask the developer).
2. Rename the databases (`ALTER DATABASE ... RENAME`) or change the connection setting to the restored database name.
3. Start the collector and the API. The collector sends any rows it kept in its local buffer.
4. Check: collector `healthz` is `ok`, API `/health` is `ok`, meters online, recent data present.

Do not restore into a database that has data. Do not restore next to a running collector that points at the same data. Dumps hold all data in clear text: keep the backup folder protected.

## When to escalate

- `checksum` fails, `pg_restore` reports errors, or the version check fails.
- No usable backup exists, or the newest backup is older than a day.
- Before you replace the live database: always have the developer or owner agree first.
