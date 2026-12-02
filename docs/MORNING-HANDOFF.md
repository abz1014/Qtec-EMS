# Morning handoff: overnight Phase 3 / 2b / 4 work

Written at the end of the overnight session. Everything below was read from git history, CI and the repository; nothing is assumed about the dev PC beyond what is stated.

## 1. What was done overnight

Merged to `main` (PR number, one line each):

| PR | Change |
|---|---|
| #1 | Collector model for 1-minute aggregates and their metrics (T23) |
| #2 | Versioned migrations: golang-migrate file format and state table, applied by our scripts (T26) |
| #3 | Modbus RTU and RTU-over-TCP read-only transports (T27) |
| #4 | Migration 0003: interval energy from raw counters, hourly/daily rollups (T25) |
| #5 | 1-minute per-tag aggregator and live-cache observer (T30) |
| #6 | SQLite buffer stores aggregates; schema v1 upgrade (T28) |
| #7 | Migration 0002: `sample_1m`, `sample_1h`, `sample_1d`, retention, columnstore (T24) |
| #8 | Backup and restore scripts with CI restore verification (T32) |
| #9 | RTU end to end: app passes serial settings, RTU-over-TCP integration test, `emssim -rtu-over-tcp`, example configs (T35) |
| #10 | `/live/stream` SSE endpoint on the collector health server (T36) |
| #11 | Fix two flaky tests (DB outage backfill, pacer timing) |
| #12 | Store writes aggregates to `sample_1m`; test helper pauses Timescale jobs (T29) |
| #13 | Migration 0005: `config_revision` and `config_changed` event on sync (T34) |
| #14 | Migration 0004: query layer `ems_trend`, `ems_energy`, `energy_daily_v` (T31) |
| #15 | CI: refresh continuous aggregates discovered from the catalog |
| #16 | Sink carries aggregates end to end, with outage backfill (T33) |
| #17 | pnpm monorepo and read-only NestJS/Fastify API skeleton (T38) |
| #18 | API history endpoints: trend, energy, events (T40) |
| #19 | App wires the aggregator in; Phase 3 integration scenarios 12 to 14 (T37) |
| #20 | Migration 0006: harden `ems_compute_energy` (advisory lock, bucket ownership, modulus validation) |
| #21 | Driver: single open handle after an abandoned read |
| #22 | Optional `rollover_bits` template field feeds tag meta `rollover_modulus` |

Open at the time of writing:

| PR | State |
|---|---|
| #23 | T39 stall watchdog: open, not merged |
| (this PR) | T41 documentation: `docs/phase3-design.md`, `docs/phase3-exit.md`, this file, README updates |

## 2. State of `main`

`main` at the time of writing contains PR #1 to #22. Latest CI conclusions on `main`:

| Workflow | Latest run on `main` | Conclusion |
|---|---|---|
| collector-ci | #21 `fix(driver): single open handle after abandoned read` | success |
| db-ci | #19 `wire 1-minute aggregator into the app` (touches `db/**` CI paths) | success |
| api-ci | #19 (path filtered: #20 to #22 did not trigger a newer run) | success |

db-ci and api-ci run only when `db/**`, `apps/**` or their workflow change, so their latest run is older than the latest commit.

Phase 3 exit criteria all have automated evidence (`docs/phase3-exit.md`); the 1-year trend query takes about 7 to 12 ms in CI. No physical meter has been used for any of it.

## 3. What is frozen

- Tag `phase2a-rc1`: the Phase 2a release candidate. Not moved.
- `D:\Qtec-EMS`: left alone all night as the soak checkout (HEAD `f116482` when last looked). All work was done in git worktrees under `D:\Qtec-EMS-wt\`. Do not `git pull` there until the soak has finished (see step 4 below).
- The soak scripts in that checkout (`tools\*.ps1`, `db\scripts\soak_check.sql`) are the ones to use.

## 4. Your morning steps, in order

1. **Admin setup** (elevated PowerShell; installs TimescaleDB into the dev PostgreSQL 17, applies migrations to `ems_dev`, firewall, time sync, service secret, installs and starts the collector service). Look first, then run:

   ```powershell
   Set-ExecutionPolicy -Scope Process Bypass
   & D:\Qtec-EMS\tools\dev-admin-setup.ps1 -DryRun     # prints every action, changes nothing
   & D:\Qtec-EMS\tools\dev-admin-setup.ps1             # all steps; -Steps takes a subset
   ```

   It reads passwords from `%USERPROFILE%\.qtech-ems\dev-db-secrets.txt`. The migration step applies whatever is in the `D:\Qtec-EMS` checkout, which is the frozen soak baseline (see open decision 2).

2. **Soak driver** (elevated PowerShell, after step 1, with the collector service up). It starts emssim (data port `127.0.0.1:5020`, control port `127.0.0.1:5021`), runs the whole 8 h disruption timeline, then writes `results.md` into `C:\ProgramData\QtecEMS\soak\<yyyyMMdd-HHmm>\`:

   ```powershell
   & D:\Qtec-EMS\tools\soak-run.ps1 -DryRun    # check the planned timeline first
   & D:\Qtec-EMS\tools\soak-run.ps1            # the real 8 h run
   ```

   `-Compressed -NoServiceControl -SkipPreflight` gives an 8-minute rehearsal without touching services. The script does not reboot the PC.

3. **Reboot and post-reboot check.** When the script reports the T+2:30 reboot as deferred, reboot yourself (or at the end), start emssim again by hand (the check prints the command; counters then restart, which yields explained `counter_reset` events), and run:

   ```powershell
   & D:\Qtec-EMS\tools\soak-post-reboot-check.ps1
   ```

   It appends a "Post-reboot check" section to the latest `results.md`.

4. **After the soak, decide whether to move `D:\Qtec-EMS` to `main`.** If yes:

   ```powershell
   git -C D:\Qtec-EMS fetch origin
   git -C D:\Qtec-EMS switch main      # or: checkout main
   git -C D:\Qtec-EMS pull --ff-only
   D:\Qtec-EMS\db\scripts\apply-migrations.ps1 -Dsn postgres://ems@localhost:5432/ems_dev -Direction up
   ```

   Migrations 0002 to 0006 are pending on `ems_dev` until then (it needs `PGPASSWORD` set from your own secret store for that shell only). Take a backup first with `db\scripts\backup.ps1` (see `docs\backup-restore.md`); `down` for each migration exists but 0002 and later contain data tables.

5. Optional: stop the local test cluster (below).

## 5. Local test cluster on port 5433

A user-mode PostgreSQL 17 + TimescaleDB 2.32.1 cluster used for the overnight DB tests, separate from the service on 5432. Data dir `%LOCALAPPDATA%\QtecEMS\pgtest5433`, password file `%USERPROFILE%\.qtech-ems\pgtest5433.txt`. Check and stop it:

```powershell
$b = "C:\Program Files\PostgreSQL\17\bin"; $d = "$env:LOCALAPPDATA\QtecEMS\pgtest5433"
& "$b\pg_ctl.exe" -D $d status
& "$b\pg_ctl.exe" -D $d stop -m fast
```

Start it again with the command in the shared `TESTDB.md` (outside the repo, `D:\Qtec-EMS-wt\TESTDB.md`).

## 6. Open decisions

| # | Decision | Where it stands |
|---|---|---|
| 1 | SQL Server vs TimescaleDB | Following the spec: TimescaleDB. No SQL Server code exists. Confirm. |
| 2 | Soak baseline | Soak runs on the frozen `phase2a-rc1` checkout (no aggregator, no migrations 0002+). Decide whether a later soak on current `main` is also required before field use; the aggregator, SSE and RTU code have only CI evidence. |
| 3 | Retention | Defaults: raw `sample` 90 days, `sample_1m` 730 days, everything else forever. Confirm or change in a new migration. |
| 4 | API authentication and roles | None yet; API binds loopback only. Scheme (token, OIDC, AD) and role model needed before any network exposure. |
| 5 | Node 22 vs 24 | `.nvmrc`, `engines` and CI use Node 22 (LTS). Switch to 24 if you prefer. |
| 6 | Alarm engine location | Not built. Edge (collector, works offline) or server (API/worker, sees all sites)? |
| 7 | MQTT broker / cloud | Not built. Broker choice and whether the cloud copy is in scope. |
| 8 | Power factor averaging | Arithmetic minute average today; consider energy-weighted or min/max-only for PF. |

## 7. Known limitations

Full text in `docs/phase3-design.md`, section 13.

- Energy recompute window: 2 h every 5 min and 8 days daily. Older late data needs `SELECT ems_compute_energy(from, to)` and `CALL refresh_continuous_aggregate(...)` by hand.
- If every reading in a recompute window is removed, an interval that started before the window can stay stale.
- `ems_energy` returns whole buckets for partial ranges; `complete = false` flags it.
- Windows serial (`modbus_rtu`) is untested on hardware; only RTU-over-TCP is tested.
- Power factor minute averages are arithmetic (not energy-weighted).
- API has no authentication.
- Backups are on the same machine until Phase 7 adds the off-machine copy.

## 8. Follow-ups

- Merge #23 (T39 stall watchdog), then add its short section to `docs/collector-design.md`. **TODO for the T41 docs:** `docs/collector-design.md` was deliberately not edited by T41 (T39 is editing it). It still needs: the 1-minute aggregator (`internal/agg`), aggregate path through sink/buffer/store, `rollover_bits`, RTU transports, and `/live/stream` described in the design doc; the content exists in `docs/phase3-design.md` sections 1, 3, 9 and 10 and can be condensed there.
- Run the 8 h soak (steps above) and file `docs/soak-results-2a-<date>.md`.
- Phase 2b: hardware test of RTU on a real COM port and meter.
- Phase 3 hardware check: one full Karachi day of `energy_kwh` against the meter display.
- Off-machine backup copy and quarterly restore drill (Phase 7).
- API: auth and roles, SSE proxy, write endpoints (none exist by design).
- Consider a job or documented command to recompute energy over a given range.
