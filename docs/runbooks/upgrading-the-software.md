# Upgrading the software at a site

## Symptom

You need to put a new version of the EMS on a site PC (collector, database changes, API and web). This is a planned job, not a fault.

## Checks

Before you start:

1. Get the exact build to install from the developer (a version or commit) and ask whether it includes database migrations. Migrations need the owner's approval first.
2. Note what runs today: `collector.exe version`, and the API version in `curl.exe -s http://127.0.0.1:<api-port>/api/v1/health` (field `version`). Write them down for rollback.
3. Pick a quiet time. Tell the users.
4. Do not stop the services yourself: `upgrade.ps1` stops the old API completely before it starts the new one, and starts them again if it fails early. Never start a second API by hand.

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
| 3, `CANNOT CONNECT SECURELY` | It would read the meters but send nothing to the database | Fix it first: [collector-db-tls.md](../ops/collector-db-tls.md). **Put the certificate file in place before you edit `site.yaml`**: the old collector does not start if the file named there is missing. If it restarts before the upgrade, it uses the new settings. Run the check again. |

A database on another PC needs `sslmode: verify-full`. Any other value (`disable`, `allow`, `prefer`, `require`, `verify-ca`) stops the sending after the upgrade, and the upgrade still reports success: `/healthz` answers 200 with `"db": false`. After the upgrade, check for `"db": true`. If it stays `false` for a minute, see [database-down.md](database-down.md), step 5. Leave the collector running: it buffers. `validate` does not connect, so only that check shows that the certificate and the server name are right.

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

Run `install\upgrade.ps1` of the new release as in [install.md, Upgrade](../ops/install.md#upgrade). It stops the services, takes the backup, replaces the files, changes the database, starts and checks. Do not copy program files or run `apply-migrations.ps1` by hand. If it fails, read its Summary and "If an install or upgrade fails" in install.md. To go back after a database change: [backup-restore.md](../backup-restore.md), "Restoring after a failed install", with the developer.

**Releases with migration 0026 (stored last good reading per meter).** Database, API and collector are upgraded together (`upgrade.ps1` does this). With an old collector the time shown can be too old; without migration 0026 the overview and topology requests fail, so the dashboards' live values, the Diagrams pages, Communications, the Trends status dots and Data Health (tile and report) do not work. After a rollback:

- Only if the database was NOT restored from the backup (`SELECT version FROM schema_migrations` says 26 or more): run this from the NEW release folder, just before upgrading again. The old collector does not keep the stored times up to date, and an applied migration does not fill them a second time.
- If the backup was restored, skip this; the upgrade creates the table itself.

`psql` must be on the PATH. Set the database password as in the Passwords note in [README.md](README.md):

If `PGHOSTADDR` or `PGSERVICE` is set on this PC, a `psql` command typed by hand goes to another server than the one in it: clear both first, in the same window, with `$env:PGHOSTADDR = $null; $env:PGSERVICE = $null` (see [restore-ownership.md](../ops/restore-ownership.md)).

```powershell
psql -h 127.0.0.1 -U <db-user> -d <database-name> -v ON_ERROR_STOP=1 -1 -f db\migrations\0026_device_last_good.down.sql -f db\migrations\0026_device_last_good.up.sql
```

A stopped collector reads no meters: readings of the time it is stopped are not recorded. Meter counters keep counting, so energy totals catch up; momentary values (power, voltage) of that time are missing. Keep the stop short.

**Do not install database version 0029 at a client unless the same release has the Max kW field (#334), the review API (MK-3) and the review screen with the note on totals (MK-5). The alarm for held readings and the tolerance setting belong in the same release.**

**A release that brings the Max kW guard (database version 0029).** The guard holds an energy counter jump above Max kW x time x the site's tolerance (1.5 unless an administrator changes it on "Limits and targets") out of the totals; a meter with no Max kW (and no CT primary and line voltage) counts as 5,000 kW. Max kW can only be entered after the upgrade, so:

1. Before the upgrade, run the check from the new release folder (it only reads; it needs database version 0021 or later) and note the meters that really run high. The output can be many thousand lines, so send it to a file (`-o`) and read the summary at its top:

   If `PGHOSTADDR` or `PGSERVICE` is set on this PC, a `psql` command typed by hand goes to another server than the one in it: clear both first, in the same window, with `$env:PGHOSTADDR = $null; $env:PGSERVICE = $null` (see [restore-ownership.md](../ops/restore-ownership.md)).

   ```powershell
   psql -h 127.0.0.1 -U <db-user> -d <database-name> -f .\db\scripts\energy_guard_precheck.sql -o precheck.txt
   ```

2. Run `upgrade.ps1`.
3. Straight away, enter Max kW for those meters in Setup > Hierarchy (needs the release with the Max kW field (#334)). Until then their readings are held (a 10.2 MW incomer: about 1,440 readings a day), and a Max kW entered later does not release them. **A Max kW entered too low holds real energy.** Example: a meter counting whole kWh at 45 kW with Max kW entered as 30, read every 2 minutes, counted only 150 of 450 real kWh; the rest was held. Enter the most the circuit can carry (sqrt(3) x line voltage x CT primary), never the normal load.
4. Look at the held list: `SELECT * FROM energy_held_open;`. On a healthy site it is empty. The list can only be cleared on screen with the review API (MK-3) and the review screen (MK-5).

## When to escalate

- `validate` says `INVALID`, or a migration stops with an error. Do not retry; send the output.
- After the upgrade `healthz` stays `unhealthy` or meters stay offline for more than 10 minutes.
- You need a rollback that involves the database.
