# X3.Q full-stack QA bring-up

Tooling that builds a private, complete EMS stack for one QA pass: its own database, simulator, collector and API.
It never uses or touches the owner's live demo (API 3118, collector 9118, demosim 5030/5031, `ems_demo`,
`demo-run`, preview 5213). The plan is `demo-run/x3q-plan.md` (rev 2), section 1.

Windows PowerShell 5.1 or later, Node 22, pnpm, Go, and the local PG17 test cluster on 127.0.0.1:5433 (`TESTDB.md`).

## Layout

| Item                                  | What                                                                                               |
| ------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `up.ps1 -Pass <N>`                    | Builds and starts the whole stack, then runs the smoke check. Fails loudly at any step.            |
| `down.ps1 -Pass <N> [-DropDb]`        | Stops only the pids it recorded; removes session state and credentials. `-DropDb` drops the DB.    |
| `status.ps1 [-Pass <N>] [-SkipLogin]` | Processes, ports and the same smoke check as `up.ps1`. Exit 1 if a check fails.                    |
| `unit.ps1 <unit\|all> <on\|off>`      | Takes a simulator meter offline or online. Control port preset to 127.0.0.1:3234.                  |
| `set-load.ps1 <unit> <kW\|auto>`      | Overrides a simulator meter's load. Control port preset to 127.0.0.1:3234.                         |
| `sql.ps1 <file.sql> \| -Query "..."`  | Read-only psql against `ems_x3q_p<N>` (asserted). `-Csv` for CSV.                                  |
| `login-state.mjs`                     | Logs in as each role, writes `state-<role>.json` (Playwright storage state), checks `/auth/me`.    |
| `role-replay.mjs`                     | One gated write per permission for each role; expects 403 or not, from the real permission matrix. |
| `checks\*.sql`, `checks\README.md`      | Verified SQL for checkpoints A to F and meter rules M1 to M4, each tagged SQL-exact, SQL-tolerance or API-only. Run with `sql.ps1`. |
| `common.ps1`                          | Shared helpers (not run directly). Nothing here dot-sources `demo-run\lib.ps1`.                    |

Testers and fixers use only these wrappers, never the ones in `demo-run` (their defaults are port 5031 and `ems_demo`).
`unit.ps1`, `set-load.ps1`, `login-state.mjs` and `role-replay.mjs` refuse any address outside 127.0.0.1:3230-3239.

## Ports and names

| Port | Use                                               |
| ---- | ------------------------------------------------- |
| 3231 | API (`/api/v1/health`), also serves the web build |
| 3232 | collector (`/healthz`)                            |
| 3233 | simulator Modbus                                  |
| 3234 | simulator control                                 |

The block 3230-3239 must be free; `up.ps1` refuses to start otherwise. The database is `ems_x3q_p<N>` (use pass 0 for
trial runs). The simulator is `bin\x3qsim.exe` in the state folder because `tools/soak-run.ps1` kills every process named `emssim*`.

## Run state

Everything is written to the fixed folder `D:\Qtec-EMS-wt\.x3q-state\`, outside every git checkout, so it does not matter
which checkout runs the scripts. `up.ps1` creates it, refuses it if it is inside a checkout, and locks it with
`icacls /inheritance:r /grant:r "$env:USERNAME:(OI)(CI)F"` before any password or dump is written (`.x3q/` stays in
`.gitignore` as a safety net only). The code under test is built from `-StackDir`: a dedicated detached worktree directly
under `D:\Qtec-EMS-wt` named `x3q-stack*` (default `D:\Qtec-EMS-wt\x3q-stack`) of `-Ref` (default `origin/main`).
`D:\Qtec-EMS`, `demo-run` and `demo-main` are refused. Paths below are relative to the state folder.

| File                                               | Content                                                                |
| -------------------------------------------------- | ---------------------------------------------------------------------- |
| `run.json`                                         | pass, DB name, SHA, stack dir, base URL, ports                         |
| `pass-<N>.sha`                                     | the SHA under test                                                     |
| `ro.pw`                                            | password of the read-only SQL role `x3q_ro`; locked                    |
| `users.local.json`                                 | test usernames and generated passwords; ACL locked to the current user |
| `state-<role>.json`                                | Playwright storage state per role (session cookie); locked             |
| `bin\`, `logs\`, `*.pid`                           | binaries, process logs, recorded pids                                  |
| `site.x3q.yaml`, `sim-state.json`, `profiles.yaml` | collector config, simulator state and load profiles                    |

## What `up.ps1 -Pass N` does

1. Guards: `-StackDir` is a dedicated `x3q-stack*` worktree, the state folder is locked, ports 3230-3239 are free, the
   5433 cluster is up (started as `TESTDB.md` says if not), `ems_x3q_p<N>` does not exist yet (else run
   `down.ps1 -Pass N -DropDb`), and the embedded collector template still matches the `site:` block and the `mtr-10..13`
   lines of `demo-run\site.demo.yaml` (read only).
2. Worktree and builds: `pnpm install --frozen-lockfile`, `pnpm -r build` (includes the web build), `go build` of the
   collector and of the simulator (`x3qsim.exe`).
3. Database: a read-only `pg_dump` of `ems_demo` into `.x3q\seed`, `restore.ps1` into `ems_x3q_p<N>` (`-SkipVersionCheck`,
   the dump is schema 8), `apply-migrations.ps1 -Direction up`, assert `schema_migrations` is at the newest migration file and not dirty. The dump
   holds the owner's admin password hash, so it is deleted at once (also on failure).
   Then the read-only role `x3q_ro` (NOSUPERUSER, `pg_read_all_data`, read-only by default, no CREATE rights) gets a
   generated password in `ro.pw`. The role is cluster-wide on the 5433 test cluster; `down.ps1` sets it to NOLOGIN.
   `sql.ps1` connects only as this role.
4. Seed in the X3.Q DB only (after asserting `current_database()`): delete the `tariff_doc` system setting, soft-delete
   private `alarm_view` and `trend` library items, set the contract MDI to 200 kW through the CLI.
5. Simulator: copies `demosim-state.json` and `profiles.yaml` from `demo-run` (read only), starts `x3qsim.exe`.
6. Collector: `validate`, a fresh buffer, then config for `mtr-10` to `mtr-13` only. `pm-01` is left out so the config sync retires it.
7. Users `x3q-viewer`, `x3q-operator`, `x3q-engineer`, `x3q-admin` through `cli users add` (or `set-password` when the
   exact username exists), password via `EMS_ADMIN_PASSWORD_FILE`, never on a command line.
8. API with `AUTH=on`, serving `apps/web/dist`.
9. Smoke check (also `status.ps1`): API health 200, collector healthz 200, unauthenticated `/devices` 401, web build
   served at `/`, login and `/auth/me` for all four roles, a `p_total` sample under 10 s old for `mtr-10` to `mtr-13`,
   `pm-01` has `enabled = false`.

Credentials: the only DB credential is the one in `TESTDB.md`. It is read from its file into the process environment
(`PGPASSWORD`) or given to the collector as `password_file`. It is never printed and never put in a DSN or on a command
line. If something is refused (permissions, sandbox, DB), the scripts stop; do not work around it.

## Typical use

```powershell
tools\qa\fullstack\up.ps1 -Pass 1
tools\qa\fullstack\status.ps1
tools\qa\fullstack\sql.ps1 -Query "select id, enabled from device order by id"
tools\qa\fullstack\unit.ps1 13 off
tools\qa\fullstack\set-load.ps1 11 75
node tools\qa\fullstack\role-replay.mjs
tools\qa\fullstack\down.ps1 -Pass 1            # keep the DB for inspection
tools\qa\fullstack\down.ps1 -Pass 1 -DropDb    # or drop it
```

Credentials for the browser login are in `users.local.json` in the state folder (current user only). The tester types them into the
localhost login form; never paste them into chat, findings or a command line. They die with the pass DB.

If `up.ps1` fails after the guards it stops what it started and prints the `down.ps1` hint. `down.ps1` stops a recorded
pid only if its start time (stored in the pid file), its image and its listener port (3231 api, 3232 collector, 3234 sim)
all match; otherwise it kills nothing and says why. Every script restores `PGPASSWORD`, `DATABASE_URL` and the other
variables it set when it ends.

`up.ps1` does not run `seed-demo -Steps AlarmRules` (it would add a 10 s example rule). If `ems_x3q_p<N>` already exists,
run `down.ps1 -Pass <N> -DropDb` first.
