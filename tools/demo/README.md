# Loopback demo tooling

Optional helpers for local demos. The EMS is meter-agnostic: it knows meters through templates and the user
assigns them to areas, feeders and the site total in Setup > Hierarchy. Nothing here is required in production.

Prerequisites: `pnpm install && pnpm -r build`, a PostgreSQL database with migrations applied (`db/`), and
`DATABASE_URL` set in the environment (never commit or print it).

| Script                                  | Purpose                                                                                                                              |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `start-loopback-demo.ps1 [-Port] [-Auth off\|on]` | Runs the API plus the built web UI on `127.0.0.1`. `AUTH=off` is only accepted on loopback; use `-Auth on` for login. |
| `seed-demo.ps1 -Site <id> [-Steps Hierarchy,Settings,Admin,Weather,AlarmRules]` | Imports the example hierarchy through `cli hierarchy import`, seeds the demo emission factor (0.45 kgCO2e/kWh, `cli settings set`) and creates the first admin through `cli users add`. The opt-in `Weather` step sets the site weather location (Lahore) on a running AUTH=off API via `PUT /api/v1/weather/location`. The opt-in `AlarmRules` step creates the rules of `alarm-rules.example.json` on a running AUTH=off API (`POST /api/v1/alarms/rules`), skipping names that already exist (idempotent). It needs no database. The rules are created even when the site has no meters yet and stay unresolved until meters exist.   |
| `alarm-rules.example.json`              | EXAMPLE alarm rules (voltage levels, power factor, stale, comm loss) for the `AlarmRules` step. Replace the tags and setpoints with your own. |
| `seed-demo-story.mjs --dsn-file <file> --confirm-db ems_demo_story [--follow]` | Demo story generator (plan item B-7): site "Demo Plant", 8 meters (`dm-01` incomer, `dm-02..08` loads), 35 days of counters and 1-minute samples, a visible ~5 % loss, a demand peak near the 1,100 kW contract, a 3 h 20 min communication gap on one meter, four past alarms (all acknowledged), tariff with peak hours, the incomer directly under the site. The database must be for the demo only: a database that holds a site or a meter the script did not create is refused before anything is written. Writes only to the database named in the DSN file (never a default; `--confirm-db` must match; the DSN is read from the file or `DATABASE_URL`, never from an argument), is idempotent (every run also removes the demo site's alarms, except a live power factor alarm nobody has acknowledged), and with `--follow` keeps the meters live and serves a collector-shaped live feed on `127.0.0.1:9108`. Needs schema version 16 and `pnpm -r build`. Click path and exact owner commands: [docs/demo/click-path.md](../../docs/demo/click-path.md). |
| `hierarchy.emssim.json`                 | EXAMPLE hierarchy for the emssim meters `mtr-10..mtr-13` (`mtr-10` is the site total). Replace it with your own for real meters.   |

The admin password comes from a hidden prompt or from the first line of the file named by
`EMS_ADMIN_PASSWORD_FILE`; it is never accepted as an argument. Without a seed the UI shows every meter as
"Unassigned" and the balance as "not configured".

## Shared demo dashboard

`shared-demo-dashboard.json` is a Shared "Operations overview" dashboard that reads every enabled meter (empty
sources). Mock mode (`vite --mode mock`) seeds it on first load. On a real API import it once:
`./import-shared-dashboard.ps1 -BaseUrl http://127.0.0.1:3118 [-Site <id>]` (POST `/api/v1/library/items`; engineer or admin).

## Demo database step (Wave 4, D4): `apply-demo-migrations.ps1`

The demo database is at schema version 8 today. Wave 4 needs more: this run applies migrations 9 to 13 (and 14 once it lands) and retires the W5 demand rule. Migrations 9 to 12 are additive. The API never migrates by itself, and nothing in Wave 4 writes the demo database except this script, which the owner runs once. The old build cannot run on the new schema, so the demo is stopped while the script runs and the new build is deployed before the smoke check.

### Owner steps

1. **Record the build the demo runs today** (its commit SHA, for example from `update-ui` output or the demo checkout's `git rev-parse HEAD`). A full rollback needs it (see Revert steps).
2. Open PowerShell in the repo checkout the demo is built from; run `pnpm install` and `pnpm -r build` first (the script needs `apps/api/dist` and the migrations of that checkout).
3. Give the script the database password without putting it on the command line: set `PGPASSWORD` in this shell or pass `-PasswordFile <file>` (first line of the file). A DSN that contains a password, also as a query parameter, is refused. Your own `PGPASSWORD` is restored when the script ends.
4. **Stop the demo API** and anything else that writes `app.*` (collector writes to the `public` tables are not affected, but stop the alarm engine's host, which is the API).
5. Run steps 1 to 3 of the script (backup, migrate, convert):

   ```powershell
   .\tools\demo\apply-demo-migrations.ps1 -Dsn postgres://<user>@127.0.0.1:<port>/ems_demo `
       -BackupDir D:\Backups\ems -SkipSmoke
   ```

   It asks you to type the database name; nothing is done before you type it exactly. It prints each step and stops at the first error:
   1. `pg_dump` backup through `db/scripts/backup.ps1` into `<BackupDir>\ems_demo-<yyyyMMdd-HHmmss>.dump` (plus a `.sha256` file). Before it migrates, the script checks the `.sha256` and runs `pg_restore --list` on the dump; if either fails it stops. Dumps older than 30 days (`-KeepDays`) are deleted.
   2. `db/scripts/apply-migrations.ps1 up` (version 8 to the newest).
   3. `alarms retire-w5-demand` (the converter; audited as `alarm_rule_migrate`, safe to run again).
6. Tell the orchestrator. The orchestrator deploys the new build (`update-ui.ps1`) and starts the API.
7. Set one login per role for the smoke check in the environment: for each of `VIEWER`, `OPERATOR`, `ENGINEER` and `ADMIN`, `EMS_SMOKE_<ROLE>_USER` and either `EMS_SMOKE_<ROLE>_PASSWORD_FILE` (first line of a file) or `EMS_SMOKE_<ROLE>_PASSWORD`. Then run the smoke check:

   ```powershell
   .\tools\demo\apply-demo-migrations.ps1 -Dsn postgres://<user>@127.0.0.1:<port>/ems_demo `
       -BackupDir D:\Backups\ems -ApiUrl http://127.0.0.1:<api-port> -SmokeOnly
   ```

   It checks: the schema version, no unconverted W5 demand row, exactly one live demand rule (a soft-deleted W5 row does not count) in the database and in the rules list behind `/setup/alarms` (`GET /api/v1/alarms/rules?include=all`), one login per role, and `/health` `loginLimiter`. The `loginLimiter` field is checked only when the running build reports it (B4.4 adds it): if it is there it must be `"db"`; if it is not, the output says `SKIPPED` and the check passes.
8. Sign in once by hand and tell the orchestrator the result.

Without `-SkipSmoke` or `-SmokeOnly` all four steps run in one go; that needs an API that already works on the new schema (the automated test does this). `-ConfirmDb <name>` replaces the typed name and exists only for automated tests (it must equal the database in the DSN). The script never prints the DSN or a password.

Developer databases and MSSQL sites are not touched by this script. Nothing runs the converter for them, so they keep the W5 demand card with its "Run the demand rule migration" note, which is safe. To convert one on purpose, run `node apps/api/dist/cli.js alarms retire-w5-demand` with `DATABASE_URL` set (no password in it; use `PGPASSWORD`) after `apply-migrations up`.

### Revert steps

Stop the demo API first. Use the lightest step that fixes the problem.

1. **Undo the conversion and the new schema (partial rollback, back to version 12).** The undo is the migration down, not the converter's `--revert`. Run `node apps/api/dist/cli.js alarms retire-w5-demand --revert` first (it only copies a changed `warnPct` of a converted rule back into the backup table, so that the down keeps an edit made after the conversion). Then run `db/scripts/apply-migrations.ps1 -Dsn <dsn> -Direction down -Steps 1` once per migration, newest first: the 0014 down first (when 0014 exists), then the 0013 down. Then run the build that matches version 12: `pre-wave4-retire`. The 0013 down restores every touched rule from the backup table column for column and drops it. Fields that exist only in the converted document (`highPct`, a pinned `source`, a renamed rule) are not restored, and alarms of a merged rule that were closed with "rule removed" stay closed.
2. **NEVER go below version 12 with a down migration.** The 0009 down deletes `app.alarm` rows and drops `incident` and `alarm_transition`: alarm history is lost for good. Going back to version 8 is only done by restoring the backup (step 3).
3. **Full rollback to version 8: restore the backup and redeploy the build from before.** This returns the database to the state before the script ran and loses everything written since:

   ```powershell
   .\db\scripts\restore.ps1 -Backup D:\Backups\ems\ems_demo-<yyyyMMdd-HHmmss>.dump `
       -AdminDsn postgres://<user>@127.0.0.1:<port>/postgres -Target ems_demo -Force -SkipVersionCheck
   ```

   `-Force` drops the existing database first, so check the dump against its `.sha256` file, and try the restore into a different `-Target` name first when in doubt. Then redeploy the build you recorded in step 1 of the owner steps. The build `pre-wave4-retire` needs version 12, so it does NOT run on a version 8 restore: use the recorded SHA.

### QA stack option `-W5Case`

`tools/qa/fullstack/up.ps1 -Pass <N> -W5Case -Ref <ref with 0013 and the converter>` reproduces the W5 case in the QA database `ems_x3q_p<N>` only (it refuses any other name): it migrates the restored dump to version 12, prints whether a W5 demand rule and a site document demand rule exist, sets the W5 rule to `pct 85` (inserting one and saying "synthetic W5 case" when the dump has none) and the contract MDI to 200 kW, then migrates up and runs the converter. Without the switch `up.ps1` behaves as before.

### Test

`powershell -NoProfile -ExecutionPolicy Bypass -File tools\demo\apply-demo-migrations.test.ps1` uses a throwaway database on the 5433 test cluster: it creates one at version 8 with a W5 demand row, runs the script in the owner order (`-SkipSmoke`, then a throwaway API, then `-SmokeOnly`), a second full run (a no-op), and checks that the smoke fails with 0 and with 2 demand rules. It drops everything at the end.
