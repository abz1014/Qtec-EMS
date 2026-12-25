# Upgrading the software at a site

## Symptom

You need to put a new version of the EMS on a site PC (collector, database changes, API and web). This is a planned job, not a fault.

## Checks

Before you start:

1. Get the exact build to install from the developer (a version or commit) and ask whether it includes database migrations. Migrations need the owner's approval first.
2. Note what runs today: `collector.exe version`, and the API version in `curl.exe -s http://127.0.0.1:<api-port>/api/v1/health` (field `version`). Write them down for rollback.
3. Take a fresh database backup and confirm it exists (see [restoring-from-backup.md](restoring-from-backup.md) and [../backup-restore.md](../backup-restore.md)):

   ```powershell
   .\db\scripts\backup.ps1 -Dsn postgres://<db-user>@127.0.0.1:5432/<database-name> -Dir D:\Backups\ems -Keep 14 -PasswordFile <password-file>
   ```

4. Pick a quiet time. Tell the users.
5. Ask the developer to supply the built API and web files for this release. You do not build anything at the site.
6. Only one API instance may run against a database at a time. Stop the old API completely before you start the new one (check that no `node` process of the old one is left). A second instance that starts while the first still runs would mark the first one's running reports as failed.

## Check the new release before anything is stopped

Do this on every upgrade, while the old version is still running. `upgrade.ps1` does not do it yet. In an Administrator PowerShell, with the folder of the new release:

```powershell
<release>\bin\collector.exe validate -config C:\ProgramData\QtecEMS\config\site.yaml
$LASTEXITCODE
```

The poll plan is printed for results 0 and 3, so read the last lines and the number.

| Result | Meaning | What to do |
|---|---|---|
| 0 | Good | Read any `WARNING` lines, then upgrade. |
| 1, `INVALID` | The new collector would not start | Do not upgrade. Fix `site.yaml` or the template, or send the output to the developer. |
| 3, `CANNOT CONNECT SECURELY` | It would read the meters but send nothing to the database | Fix it first: [collector-db-tls.md](../ops/collector-db-tls.md). The running collector does not re-read `site.yaml`, so you can edit it now. Run the check again. |

A database on another PC needs `sslmode: verify-full`. Any other value (`disable`, `allow`, `prefer`, `require`, `verify-ca`) stops the sending after the upgrade, and the upgrade still reports success: `/healthz` answers 200 with `"db": false`. After the upgrade, check for `"db": true`. `validate` does not connect, so only that check shows that the certificate and the server name are right.

## Meters that do not count in Wh

**Meters that do not count in Wh (counter units, F-5).** PM5500 sites: nothing to do.

1. The new collector and the unit correction command (`counters correct-unit`, migration 0030) must be in the same release. If the release has no such command, do not install it on a site with a kWh, MWh or scaled counter.
2. Before the upgrade: the database must be running and the collector's buffer empty. Run the new build's `collector.exe validate` and check each "stored in ..., register x ..." line. Check the buffer: `(curl.exe -s http://127.0.0.1:9108/metrics) -match '^ems_buffer_rows'`. Every line must end in a space and 0. If not, wait a minute with the database running and check again.
3. After the upgrade, reload every open EMS page and wall screen (F5). An old page shows 1,000 times too much once the counter is corrected.
4. Then look in Alarms > System Events for "is not being saved". Correct that counter at once (steps in [`db/README.md`](../../db/README.md)). Until then its energy is not saved. After more than 7 days the energy of the gap is not put into any day, and is not priced.
5. Do not go back to the older collector on such a site. If it happens anyway, move the buffer aside first (below) and call the developer.
6. If only the new collector was installed: leave it running, change nothing in the template or database, and ask for the correction release within 7 days.

### Before an old collector starts

Only for a site with a kWh, MWh or scaled counter (PM5500 sites: nothing to do). This covers going back by hand and a restored database. The new collector may have left readings in its buffer already converted to Wh, and the old collector would take them for the meter's own unit. Example: 1,020 kWh in the buffer would be replayed as 1,020,000.

1. Stop the collector. If `upgrade.ps1` went back by itself, stop it at once, before the database comes back. `upgrade.ps1` starts the old collector by itself. If the database was running at that time, tell the developer: waiting readings may already have been sent.
2. Move `data\buffer.db`, `buffer.db-wal` and `buffer.db-shm` (those that exist) to another folder. **Do not delete them.**
3. Moving the buffer protects only the readings still waiting in it. If the unit correction has already run, or a kWh, MWh or scaled meter was first added with the new collector, the database must also be put back to the backup taken before the upgrade. Call the developer; do not start the old collector.
4. Otherwise start the old collector. Readings in the moved files that were not yet delivered are then missing from the EMS.

## Fix

**Releases with migration 0026 (stored last good reading per meter).** Database, API and collector are upgraded together (`upgrade.ps1` does this). With an old collector the time shown can be too old; without migration 0026 the overview and topology requests fail, so the dashboards' live values, the Diagrams pages, Communications, the Trends status dots and Data Health (tile and report) do not work. After a rollback:

- Only if the database was NOT restored from the backup (`SELECT version FROM schema_migrations` says 26 or more): run this from the NEW release folder, just before upgrading again. The old collector does not keep the stored times up to date, and an applied migration does not fill them a second time.
- If the backup was restored, skip this; the upgrade creates the table itself.

`psql` must be on the PATH. Set the database password as in step 4:

```powershell
psql -h 127.0.0.1 -U <db-user> -d <database-name> -v ON_ERROR_STOP=1 -1 -f db\migrations\0026_device_last_good.down.sql -f db\migrations\0026_device_last_good.up.sql
```

Order matters. The collector keeps readings in its local buffer while it is stopped, so nothing is lost during the upgrade.

**Do not install database version 0029 at a client unless the same release has the Max kW field (#334), the review API (MK-3) and the review screen with the note on totals (MK-5). The alarm for held readings and the tolerance setting belong in the same release.**

**A release that brings the Max kW guard (database version 0029).** The guard holds an energy counter jump above Max kW x time x 1.5 out of the totals; a meter with no Max kW (and no CT primary and line voltage) counts as 5,000 kW. Max kW can only be entered after the upgrade, so:

1. Before the upgrade, run the check from the new release folder (it only reads; it needs database version 0021 or later) and note the meters that really run high. The output can be many thousand lines, so send it to a file (`-o`) and read the summary at its top:

   ```powershell
   psql -h 127.0.0.1 -U <db-user> -d <database-name> -f .\db\scripts\energy_guard_precheck.sql -o precheck.txt
   ```

2. Upgrade (below).
3. Straight away, enter Max kW for those meters in Setup > Hierarchy (needs the release with the Max kW field (#334)). Until then their readings are held (a 10.2 MW incomer: about 1,440 readings a day), and a Max kW entered later does not release them. **A Max kW entered too low holds real energy.** Example: a meter counting whole kWh at 45 kW with Max kW entered as 30, read every 2 minutes, counted only 150 of 450 real kWh; the rest was held. Enter the most the circuit can carry (sqrt(3) x line voltage x CT primary), never the normal load.
4. Look at the held list: `SELECT * FROM energy_held_open;`. On a healthy site it is empty. The list can only be cleared on screen with the review API (MK-3) and the review screen (MK-5).

1. Stop the collector, then the API (admin PowerShell, paths as in the dev layout; adjust to the site). How the API runs as a service at a customer site is not stated in the repo - ask the developer.

   ```powershell
   C:\ProgramData\QtecEMS\bin\collector.exe stop -config C:\ProgramData\QtecEMS\config\site.yaml
   ```

2. Back up the database (the `backup.ps1` command above) and confirm the dump and its `.sha256` exist.
3. Save what runs today: `collector.exe`, `site.yaml` and the whole `templates` folder.

   ```powershell
   Copy-Item C:\ProgramData\QtecEMS\bin\collector.exe C:\ProgramData\QtecEMS\bin\collector.exe.old
   Copy-Item C:\ProgramData\QtecEMS\config\site.yaml C:\ProgramData\QtecEMS\config\site.yaml.old
   Copy-Item C:\ProgramData\QtecEMS\templates C:\ProgramData\QtecEMS\templates.old -Recurse
   ```

4. Database migrations: only if this release includes them and the developer approved. The API never migrates by itself. Set the password first (see the Passwords note in [README.md](README.md)); do not put it on the command line:

   ```powershell
   .\db\scripts\apply-migrations.ps1 -Dsn postgres://<db-user>@127.0.0.1:5432/<database-name> -Direction up
   ```

   A worked, checked example with a backup, a typed-name confirmation and a smoke check is `tools/demo/apply-demo-migrations.ps1` (see `tools/demo/README.md`).
5. Install the new files: the new collector exe and templates, and the built API and web files supplied by the developer.

   ```powershell
   Copy-Item <new-build>\collector-windows-amd64.exe C:\ProgramData\QtecEMS\bin\collector.exe -Force
   Copy-Item <new-build>\templates\*.yaml C:\ProgramData\QtecEMS\templates\ -Force
   ```

6. Check the configuration. Do not start if it says `INVALID`. `CANNOT CONNECT SECURELY` is a database security or certificate problem: start anyway, readings are buffered, then fix it:

   ```powershell
   C:\ProgramData\QtecEMS\bin\collector.exe validate -config C:\ProgramData\QtecEMS\config\site.yaml
   ```

7. Start the collector, then the API:

   ```powershell
   C:\ProgramData\QtecEMS\bin\collector.exe start -config C:\ProgramData\QtecEMS\config\site.yaml
   ```

8. Check: `curl.exe -s http://127.0.0.1:9108/healthz` is `ok`, `curl.exe -s http://127.0.0.1:<api-port>/api/v1/health` is `ok`, every meter is online, and a new reading appears within a minute.

Rollback (no migration was applied): Not on a site with a counter that is not in plain Wh; see above. Otherwise, stop the collector and the API, put back `collector.exe.old`, `site.yaml.old` (as `site.yaml`) and the `templates.old` folder (as `templates`), put back the old API and web files, run `validate`, start the collector, then the API.

If a migration was applied and must be undone, do not use `-Direction down` on your own (it can drop data). Restore the pre-upgrade backup instead, as described in [restoring-from-backup.md](restoring-from-backup.md), and only with the developer's agreement. `restore.ps1` checks that the dump's `schema_migrations` version equals the highest file in the `db/migrations` folder of the copy of the repo it is run from, so a pre-migration dump fails that check when run from the new release. Run it from the old release's copy of the repo (with the old `db/migrations`), or add `-SkipVersionCheck` (meant for restoring an older backup on purpose) - either way only when the developer agrees.

## When to escalate

- `validate` says `INVALID`, or a migration stops with an error. Do not retry; send the output.
- After the upgrade `healthz` stays `unhealthy` or meters stay offline for more than 10 minutes.
- You need a rollback that involves the database.
