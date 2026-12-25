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
5. The nightly task also copies each dump to a second location (the `-CopyTo` path given to `install-nightly-backup.ps1`; ask the developer for it, it is not in the repo). If the local folder is gone, restore from that copy: it has the same `.dump` and `.sha256` files. Task "Last Result" 3 means last night's second copy failed (the local dump is fine) - tell the developer.
6. Targets: you lose at most the data since the last nightly dump (RPO 24 hours, owner answers 5 and 188). Restore time is in the "Targets" section of [../backup-restore.md](../backup-restore.md) (RTO 4 hours, which needs a ready installer image or a spare PC; the restore itself prints `done in N s`).

## Fix

Important: readings written to the live database after the time of the backup are lost when the restored copy becomes the live one. The collector buffer only holds readings that were never delivered to the database; it cannot replace them.

If the old database still accepts writes, stop the collector first (`Stop-Service QtechEmsCollector`) so it is not adding data while you work.

Use an elevated (Administrator) PowerShell: the backup folder is locked to administrators. The restore always goes into a NEW database name. Provide the password with `-PasswordFile <file>` (see the Passwords note in [README.md](README.md)) or `$env:PGPASSWORD = Read-Host 'DB password'` (then `Remove-Item Env:PGPASSWORD` afterwards). `restore.ps1` checks the `.sha256`, creates the database, restores with the TimescaleDB steps and checks the migration version:

```powershell
.\db\scripts\restore.ps1 -Backup D:\Backups\ems\<database>-<yyyyMMdd-HHmmss>.dump `
    -AdminDsn postgres://postgres@127.0.0.1:5432/postgres -Target <database>_restored -PasswordFile <password-file>
```

**Warning: do not start the services on a restored database until `check-ownership.sql` prints `OK: everything belongs to ems`.** A restored database belongs to the administrator (`--no-owner`): the collector's readings are then refused and jobs fail while the screens look fine, and `ALTER DATABASE ... OWNER TO ems` alone is not enough. Run `repair-ownership.sql`, then `check-ownership.sql` (both in `db\scripts`; they come with a separate change). Commands: [../backup-restore.md](../backup-restore.md) ("Restoring after a failed install").

It must print `checksum ok`, `schema_migrations version N ok` and `done in N s`. The version check compares the dump with the highest file in the `db/migrations` folder of the repo copy you run it from. If the dump was taken before a migration, run it from the old release's copy of the repo, or add `-SkipVersionCheck`, only with the developer's agreement.

Check the numbers before going live. Compare the restored database with the old one (app schema: users, hierarchy, tariff, report templates and runs, audit); it prints row counts only, no passwords:

```powershell
.\db\scripts\verify-restore.ps1 -SourceDsn postgres://postgres@127.0.0.1:5432/<database> -RestoredDsn postgres://postgres@127.0.0.1:5432/<database>_restored -Scope app -PasswordFile <password-file>
```

It must end with `OK: restored database matches the source`. If the old database is damaged and cannot be read, skip this and check by hand that users can log in and the hierarchy and tariff look right. Rows written after the dump (today's audit events, sessions) may differ.

Making the restored copy the live one (renaming the databases, or changing the connection setting the API and collector use) is a step the developer does. The repo does not give exact site commands for it. Before that step: stop the collector and the API. Keep the old database, renamed - never drop it. On a site with a kWh, MWh or scaled counter, if the collector that will start is older than the one that ran last, first do [Before an old collector starts](upgrading-the-software.md#before-an-old-collector-starts). After it: start the collector, then the API, and check that collector `healthz` is `ok`, API `/api/v1/health` is `ok`, meters are online, and recent data is present. Use `curl.exe -s <url>` for the checks (see [README.md](README.md)).

Do not restore into a database that has data. Do not restore next to a running collector that points at the same data. Dumps hold all data in clear text: keep the backup folder protected.

If `restore.ps1` fails, the database it created is half-restored: drop it (`DROP DATABASE <target>;`) or run again with `-Force`. If the newest dump fails its checksum, try the next older dump in the second location, then the local copy of it, then the next older local dump; each step back loses another day of data. If none verifies, escalate. Never use `-SkipChecksum` to get past a mismatch. The person running the restore needs read access to the password file. Full steps: [../backup-restore.md](../backup-restore.md) ("If a restore fails").

After a failed upgrade, finish all the steps of "Restoring after a failed install" in [../backup-restore.md](../backup-restore.md), including putting the old program files back. Only then set both services back to start automatically, or nothing starts after the next restart of Windows:

```powershell
Set-Service QtechEmsApi -StartupType Automatic
Set-Service QtechEmsCollector -StartupType Automatic
Start-Service QtechEmsApi, QtechEmsCollector
```

## When to escalate

- `checksum` fails, `pg_restore` reports errors, or the version check fails.
- No usable backup exists, or the newest backup is older than a day, or the second copy is older than 36 hours.
- Before you replace the live database: always have the developer or owner agree first.
