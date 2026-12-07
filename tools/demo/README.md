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
