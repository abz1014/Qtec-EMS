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
| `role-proxy.mjs`                      | Role proxy: one local port per role (3235 viewer, 3236 operator, 3237 engineer, 3238 admin only with `up.ps1 -ProxyAdmin`) that forwards to the API with that role's session. See below. |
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
| 3235 | role proxy, viewer session                        |
| 3236 | role proxy, operator session                      |
| 3237 | role proxy, engineer session                      |
| 3238 | role proxy, admin session (only with `up.ps1 -ProxyAdmin`) |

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
8b. Role proxy on 3235-3237 (3238 with `-ProxyAdmin`), pid recorded in `proxy.pid`.
9. Smoke check (also `status.ps1`): API health 200, collector healthz 200, unauthenticated `/devices` 401, web build
   served at `/`, login and `/auth/me` for all four roles, a `p_total` sample under 10 s old for `mtr-10` to `mtr-13`,
   `pm-01` has `enabled = false`, and `/auth/me` through each role proxy returns its role.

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

## Role proxy (how the tester signs in)

The tester never needs a password or a cookie, and must never read the state folder. `up.ps1` starts `role-proxy.mjs`, which
logs each role in against the API (passwords read from `users.local.json` inside the script only) and keeps the session
cookie in memory. The tester opens the proxy URL of the role to test and is already signed in:

| Role     | URL                      |
| -------- | ------------------------ |
| viewer   | `http://127.0.0.1:3235/` |
| operator | `http://127.0.0.1:3236/` |
| engineer | `http://127.0.0.1:3237/` |
| admin    | `http://127.0.0.1:3238/` (only if `up.ps1 -Pass N -ProxyAdmin`; default off) |

Behaviour:

- Every request is forwarded to 127.0.0.1:3231 (SSE and other streams included) with that role's `ems_session` cookie; `Host`,
  `Origin` and `Referer` are rewritten to the API's own (after the check that they name the proxy itself) so the API's CSRF and same-origin checks pass. Any `Cookie` header from the
  browser is dropped and every `Set-Cookie` from the API is removed, so the browser never holds a session. The role's permission
  checks are the API's own: a viewer write through 3235 gets the API's 403.
- Refused with 403 by the proxy: `auth/login`, `auth/logout`, `auth/password`, `users/<id>/password`, and any non-GET under
  `auth/sessions` (revoking a session). The shared session and the credentials stay intact.
  Every non-GET under `/api/v1/users` is refused too, also for the admin proxy, so the admin role cannot disable or re-role the
  `x3q-*` accounts. A request with an `Origin` or `Referer` other than the proxy's own 127.0.0.1 / localhost origin gets 403.
- On a 401 from the API it logs in again (at most once per 5 s per role) and retries the request once.
- Binds to 127.0.0.1 only, accepts only Host `127.0.0.1:<port>` or `localhost:<port>`, and forwards only to 127.0.0.1:3230-3239.
- Logs (`logs\proxy.out`, `logs\proxy.err`) hold only start lines and "session renewed" per role. No password, cookie, token,
  request path or body is ever printed or put in an error message or response header.
- `status.ps1` lists the proxy process and, for each proxy port, that `/api/v1/auth/me` through it returns that role.
  `down.ps1` stops it (pid, start time, image and listener on 3235 must all match).

Testers use the proxy URLs only. The state folder (`users.local.json`, `state-<role>.json`, `ro.pw`) is for the scripts; an AI or
human tester has no reason to open it. `login-state.mjs` and `role-replay.mjs` stay for the scripts' own use. The credentials die
with the pass DB.

If `up.ps1` fails after the guards it stops what it started and prints the `down.ps1` hint. `down.ps1` stops a recorded
pid only if its start time (stored in the pid file), its image and its listener port (3231 api, 3232 collector, 3234 sim)
all match; otherwise it kills nothing and says why. Every script restores `PGPASSWORD`, `DATABASE_URL` and the other
variables it set when it ends.

`up.ps1` does not run `seed-demo -Steps AlarmRules` (it would add a 10 s example rule). If `ems_x3q_p<N>` already exists,
run `down.ps1 -Pass <N> -DropDb` first.
