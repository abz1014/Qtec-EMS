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
| `hierarchy.emssim.json`                 | EXAMPLE hierarchy for the emssim meters `mtr-10..mtr-13` (`mtr-10` is the site total). Replace it with your own for real meters.   |

The admin password comes from a hidden prompt or from the first line of the file named by
`EMS_ADMIN_PASSWORD_FILE`; it is never accepted as an argument. Without a seed the UI shows every meter as
"Unassigned" and the balance as "not configured".

## Shared demo dashboard

`shared-demo-dashboard.json` is a Shared "Operations overview" dashboard that reads every enabled meter (empty
sources). Mock mode (`vite --mode mock`) seeds it on first load. On a real API import it once:
`./import-shared-dashboard.ps1 -BaseUrl http://127.0.0.1:3118 [-Site <id>]` (POST `/api/v1/library/items`; engineer or admin).

## Demo database step (Wave 4, D4): `apply-demo-migrations.ps1`

Wave 4 changes the demo database schema (migration 0013, later 0014) and retires the W5 demand rule. The API never migrates by itself, and nothing in Wave 4 writes the demo database except this script, which the owner runs once. Until it has run, the demo is kept on a build that does not need the new schema.

### Owner steps

1. Open PowerShell in the repo checkout the demo is built from (the checkout must contain the migration and `apps/api/dist`, so run `pnpm install` and `pnpm -r build` first).
2. Give the script the database password without putting it on the command line: either set `PGPASSWORD` in this shell or pass `-PasswordFile <file>` (first line of the file). A DSN that contains a password is refused.
3. Give the script one login per role for the smoke check, again from the environment: for each of `VIEWER`, `OPERATOR`, `ENGINEER` and `ADMIN` set `EMS_SMOKE_<ROLE>_USER` and either `EMS_SMOKE_<ROLE>_PASSWORD_FILE` (first line of a file) or `EMS_SMOKE_<ROLE>_PASSWORD`. The demo API must be running (the old build is fine).
4. Run:

   ```powershell
   .\tools\demo\apply-demo-migrations.ps1 -Dsn postgres://<user>@127.0.0.1:<port>/ems_demo `
       -BackupDir D:\Backups\ems -ApiUrl http://127.0.0.1:<api-port>
   ```

5. The script asks you to type the database name. Nothing is written before you type it exactly.
6. It prints and runs four steps, and stops at the first error:
   1. `pg_dump` backup through `db/scripts/backup.ps1` into `<BackupDir>\ems_demo-<yyyyMMdd-HHmmss>.dump` (plus a `.sha256` file). Dumps older than 30 days (`-KeepDays`) are deleted.
   2. `db/scripts/apply-migrations.ps1 up`.
   3. `alarms retire-w5-demand` (the converter; it is audited as `alarm_rule_migrate` and safe to run again).
   4. The smoke check against the running API: one login per role, `/setup/alarms` (the rules list, `GET /api/v1/alarms/rules?include=all`) holds exactly one demand rule, and no live W5 demand row is left. The `/health` `loginLimiter` field is checked only when the running build reports it (B4.4 adds it): if it is there it must be `"db"`; if it is not, the output says `SKIPPED` and the check passes.
7. After it prints `done`, tell the orchestrator. The orchestrator then runs `update-ui.ps1`, checks `/health` and `/setup/alarms` on the new build, and you sign in once by hand.

`-ConfirmDb <name>` replaces the typed name and exists only for automated tests (it must equal the database in the DSN).

Developer databases and MSSQL sites are not touched by this script. Nothing runs the converter for them, so they keep the W5 demand card with its "Run the demand rule migration" note, which is safe. To convert one on purpose, run `node apps/api/dist/cli.js alarms retire-w5-demand` with `DATABASE_URL` set (no password in it; use `PGPASSWORD`) after `apply-migrations up`.

### Revert steps

Use the lightest one that fixes the problem. Stop the demo API before steps 2 and 3.

1. **Undo the conversion only (keep the schema).** Run `node apps/api/dist/cli.js alarms retire-w5-demand --revert` with `DATABASE_URL` set. It copies a setpoint edited after the conversion back into the backup table. A merged rule that closed alarms with the note "rule removed" does not reopen them.
2. **Undo the schema.** After step 1, run `db/scripts/apply-migrations.ps1 -Dsn <dsn> -Direction down -Steps 1` once per migration to undo, newest first (the 0013 down restores every touched rule from the backup table column for column and drops it; if 0014 is applied, its down runs first). Fields that exist only in the converted document (`highPct`, a pinned `source`, a renamed rule) are not restored.
3. **Restore the whole database from the backup.** This returns it to the state before the script ran and loses everything written since. With the API stopped:

   ```powershell
   .\db\scripts\restore.ps1 -Backup D:\Backups\ems\ems_demo-<yyyyMMdd-HHmmss>.dump `
       -AdminDsn postgres://<user>@127.0.0.1:<port>/postgres -Target ems_demo -Force -SkipVersionCheck
   ```

   `-Force` drops the existing database first, so check the dump with its `.sha256` file and try the restore into a different `-Target` name first when in doubt. Then run the demo on the build from before the migration (`update-ui.ps1 -Ref pre-wave4-retire`).

### QA stack option `-W5Case`

`tools/qa/fullstack/up.ps1 -Pass <N> -W5Case -Ref <ref with 0013 and the converter>` reproduces the W5 case in the QA database `ems_x3q_p<N>` only (it refuses any other name): it migrates the restored dump to version 12, prints whether a W5 demand rule and a site document demand rule exist, sets the W5 rule to `pct 85` (inserting one and saying "synthetic W5 case" when the dump has none) and the contract MDI to 200 kW, then migrates up and runs the converter. Without the switch `up.ps1` behaves as before.

### Test

`powershell -NoProfile -ExecutionPolicy Bypass -File tools\demo\apply-demo-migrations.test.ps1` builds a throwaway database on the 5433 test cluster at version 12 with a W5 demand row, runs the script against it and a throwaway API, checks the backup file, the final schema version, the conversion and the smoke check, and drops everything.
