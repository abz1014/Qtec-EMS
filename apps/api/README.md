# @qtech-ems/api

HTTP API for Q-Tech EMS: NestJS 11 on Fastify, TypeScript, `pg`. Measurement endpoints are read-only; the only state it changes is the `app` schema (users, sessions, audit, site hierarchy, site settings).

## Authentication

`AUTH` defaults to `on` (EMS-DOC-003 AD-A3). Login (`POST /api/v1/auth/login`) sets an opaque
`ems_session` cookie (HttpOnly, SameSite=Strict, `Secure` with TLS); only its sha256 is stored. Idle
timeout 12 h, absolute 7 days. Every route except `/health` and `/auth/login` needs a session (401);
state-changing requests also need `X-EMS-CSRF: 1` (403) and a same-origin `Origin`. Five failed logins
lock an account for 15 minutes. `/live` (SSE) needs the cookie and is closed within 60 s of its
session being revoked or expiring. Roles and permissions live in `packages/contracts/src/permissions.ts`
(single definition, `ROUTE_ACCESS` lists every route's rule). The API loads the built contracts
(`pnpm -r build` builds `packages/contracts` first).

For local dev and demos set `AUTH=off` (loopback host only; every request acts as `dev (engineer)`).
A non-loopback `API_HOST` needs `API_ALLOW_REMOTE=1` plus TLS (`TLS_CERT_FILE`+`TLS_KEY_FILE`, or
`TLS_OFFLOAD=1` behind a TLS proxy), and cannot be combined with `AUTH=off`.

### Users, audit and bootstrap

Admin endpoints (`users.manage` / `audit.read`, admin role): `GET/POST /users`, `PATCH /users/:id`,
`POST /users/:id/password`, `DELETE /users/:id/sessions`, `GET /audit`; self service
`POST /auth/password`. Role change, disable, password reset and revoke all end the user's sessions.
`app.audit_event` records login ok/fail/locked, logout, session and user changes (never passwords,
tokens, hashes, or a mistyped unknown username).

Create the first admin (the password comes from a hidden prompt or from the first line of the file in
`EMS_ADMIN_PASSWORD_FILE`; never from argv):

    pnpm --filter @qtech-ems/api build
    pnpm --filter @qtech-ems/api cli users add alice --role admin

Import a hierarchy document (validated exactly like `PUT /hierarchy`, saved as a new revision and
audited as actor `cli`; the file's `siteId` is overridden by `--site`, and without `--revision` the
current revision is replaced):

    pnpm --filter @qtech-ems/api cli hierarchy import <file.json> --site <siteId> [--revision <n>]

An example seed for the emssim demo meters lives in `tools/demo/hierarchy.emssim.json`.

Other commands: `cli users list`, `cli users set-password <name>`, `cli users unlock <name>`.
With `API_ALLOW_REMOTE=1` the API refuses to start unless AUTH is on and an active admin exists.
HTTPS: `TLS_CERT_FILE` + `TLS_KEY_FILE` (TLS 1.2+; session cookie gets `Secure`), or `TLS_OFFLOAD=1`
behind a TLS proxy (cookie also `Secure`).

## Run

Requires Node >= 22 and pnpm 10 (see the root `package.json`). From the repository root:

```sh
pnpm install
pnpm --filter @qtech-ems/api build
DATABASE_URL=postgres://ems_ro:***@127.0.0.1:5432/ems pnpm --filter @qtech-ems/api start
```

## Environment

| Variable                         | Default                                | Meaning                                                                                                                                                                                                           |
| -------------------------------- | -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                   | (required)                             | PostgreSQL connection string. The password is never logged.                                                                                                                                                       |
| `API_HOST`                       | `127.0.0.1`                            | Listen address. Non-loopback is refused unless `API_ALLOW_REMOTE=1`.                                                                                                                                              |
| `API_PORT`                       | `3000`                                 | Listen port.                                                                                                                                                                                                      |
| `API_ALLOW_REMOTE`               | unset                                  | `1` allows a non-loopback `API_HOST`; requires TLS (below).                                                                                                                                                       |
| `AUTH`                           | `on`                                   | `on` or `off`. `off` only on a loopback `API_HOST`.                                                                                                                                                               |
| `TLS_CERT_FILE` / `TLS_KEY_FILE` | unset                                  | PEM files; serve HTTPS directly. Set both or neither.                                                                                                                                                             |
| `TLS_OFFLOAD`                    | unset                                  | `1`: a reverse proxy terminates TLS (satisfies the remote TLS requirement).                                                                                                                                       |
| `TRUST_PROXY`                    | unset                                  | Comma list of reverse-proxy addresses (IP, CIDR or `loopback`) whose `X-Forwarded-For` is believed for the per-IP login limiter and audit. Needs `TLS_OFFLOAD=1`. The proxy must keep the original `Host` header. |
| `SESSION_IDLE_MINUTES`           | `720`                                  | Session idle timeout (1 to 10080).                                                                                                                                                                                |
| `SESSION_ABSOLUTE_HOURS`         | `168`                                  | Absolute session lifetime (1 to 720).                                                                                                                                                                             |
| `DB_ENGINE`                      | `postgres`                             | Database engine. Only `postgres` is supported; any other value fails at startup.                                                                                                                                  |
| `LIVE_URL`                       | `http://127.0.0.1:9108/live/stream`    | Collector SSE stream the `/live` relay reads (`off` disables the relay).                                                                                                                                          |
| `ONLINE_THRESHOLD_S`             | `15`                                   | Seconds; a device is online when its newest good stored row is at most this old (0..86400). Keep it above the collector `sample_interval`.                                                                        |
| `MAX_REPORT_METER_DAYS`          | `109800`                               | Largest Energy Usage average a report may ask for, meters x days of the period; a bigger one gets "This selection is too big". Restart the API after a change.                                                       |
| `WEB_DIST`                       | `../web/dist` (relative to `apps/api`) | Built web app. Served at `/` when it contains `index.html`.                                                                                                                                                       |

Use a dedicated API login that is a member of `ems_app_rw` (PostgreSQL) or `ems_app_role` (SQL Server): DML on the `app` schema, `SELECT` on `site`, `device`, `tag` and the history tables below. Create it and grant the role at deployment (migration 0007 creates only the NOLOGIN role). Measurement queries run in read-only transactions; the pool has at most 5 connections and every
query is parameterised.

## Endpoints (prefix `/api/v1`)

| Method | Path                | Response                                                                                             |
| ------ | ------------------- | ---------------------------------------------------------------------------------------------------- |
| GET    | `/health`           | `{status, db, live, version}`; `db` and `live` are `up` or `down` (HTTP 503 only when `db` is down). |
| GET    | `/devices`          | `[{id, name, template, unit_id, connection, enabled}]`                                               |
| GET    | `/devices/:id`      | one device; 404 if missing                                                                           |
| GET    | `/devices/:id/tags` | `[{key, unit, is_counter, meta}]`; 404 if the device is missing                                      |

`:id` must match `^[A-Za-z0-9_.-]{1,64}$`, otherwise 400. Errors are JSON
`{statusCode, error, message}` with no stack traces (a database outage on data endpoints is 503).
Logs are structured JSON, one object per line.

### Latest values, overview and live stream

| Method | Path                  | Notes                                                                                                                         |
| ------ | --------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/devices/:id/latest` | `{device_id, values:[{key, unit, value, quality, time}]}`: newest `sample` / `counter_reading` row per tag (last 3 days).     |
| GET    | `/overview`           | `{generated_at, devices:[{id, name, online, last_seen, values:{key:{value,quality,time,unit}}, today_kwh, today_complete}]}`. |
| GET    | `/live`               | Server-sent events relay of the collector live stream (max 50 clients, 503 beyond). Events below.                             |

`/live` keeps ONE upstream connection to `LIVE_URL` (reconnect with backoff 1 s .. 15 s, idle
timeout 45 s) and fans out to browsers. Events: `snapshot` `{devices:[{id, online, values:{key:{v,q,t}}}]}`
(first event for each client, from the relay cache, and again after every upstream reconnect),
`update` `{device_id, key, v, q, t}`, `device` `{device_id, online}`, `ping` `{t}` every 15 s.
Collector mapping: its `snapshot` becomes `snapshot`; every tag in a `delta` becomes an `update`;
`value` (analog) or `int_str` (counter) becomes `v`; quality names good/stale/comm_fail/bad_value/config_error
become `q` 0..4; a `device` event is emitted when a device first appears or its `online` flag changes. When the upstream drops,
online devices are announced offline. With the collector unreachable the endpoint still works
(empty snapshot, pings) and `/health` reports `live: down`.

`online` in `/overview` is derived from stored rows, so `ONLINE_THRESHOLD_S` must exceed the
collector's `polling.sample_interval`. `today_kwh` is `ems_energy` (day grain, Asia/Karachi) of
the `e_act_del` counter divided by 1000.

### Sites, hierarchy and settings

| Method  | Path                               | Notes                                                                                                                                                                            |
| ------- | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET     | `/sites`                           | `[{id, name, timezone?}]` (any signed-in user).                                                                                                                                  |
| GET     | `/hierarchy?siteId=`               | `{siteId, revision, nodes, unassigned, retired}` plus an `ETag` (the revision). Revision 0 with no nodes: nothing saved yet.                                                     |
| PUT     | `/hierarchy`                       | Needs `hierarchy.write` (engineer) and `If-Match: <revision>` (428 without, 409 when stale, 422 with `details.issues` for rule violations). Unchanged documents add no revision. |
| GET     | `/hierarchy/revisions[/:revision]` | Revision history and one stored document.                                                                                                                                        |
| GET     | `/nodes/:id/energy-balance`        | `siteId`, `from`, `to`, `grain`, `tagKey` (default `e_import`): the node's energy against its children, with the unmetered residual.                                             |
| GET/PUT | `/settings/site/:id`               | Site settings (contract MDI, emission factor). PUT needs `settings.write` (engineer).                                                                                            |
| GET     | `/data-health?nodeId=`             | With `nodeId`, only the devices at or below that hierarchy node are measured.                                                                                                    |

### Library

`GET /library?kind=` lists dashboards and other saved items grouped System / Shared / My (My is the
caller's private items); `POST /library/items` saves one; `GET|PUT|PATCH|DELETE /library/items/:id`
read, replace (`If-Match` revision), rename or move, and delete. Private items need
`library.write.private` (operator), shared items `library.write.shared` (engineer); someone else's
private item answers 404. Details are in `openapi.yaml`.

### Web app and CORS

If `WEB_DIST` (default `apps/web/dist`) contains `index.html`, it is served at `/` and any other
non-`/api` GET returns `index.html` (SPA fallback); `/api/*` is unchanged and unknown API paths
stay JSON 404. CORS is limited to `http://localhost:5173` and `http://127.0.0.1:5173` (Vite dev).

### History endpoints (read the query layer from migration 0004)

| Method | Path                           | Notes                                                                                                                                                                                                                                              |
| ------ | ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/devices/:id/tags/:key/trend` | `from`, `to` (ISO 8601 with offset, `from < to`, span <= 5 years), `maxPoints` 10..5000 (default 2000). `{deviceId, tagKey, unit, resolution, points:[{ts, avg, min, max, nGood}]}`.                                                               |
| GET    | `/energy`                      | `deviceId`, `tagKey` (repeat or comma list, max 50 combinations, counter tags only), `from`, `to`, `grain=hour\|day\|month`. Per tag `series:[{ts, energy (string), energyKwh (Wh only), nOk, nGap, nReset, minutes, expectedMinutes, complete}]`. |
| GET    | `/events`                      | optional `deviceId`, `kind`, `from`, `to`; `limit` 1..500 (default 100); `cursor` (opaque, resend the same filters). Newest first: `{items:[{id, time, deviceId, kind, detail}], nextCursor}`.                                                     |

Query timestamps need an explicit offset (`Z` or `+hh:mm`; encode `+` as `%2B`). Missing or
malformed parameters give a 400 listing every problem; unknown device or tag gives 404. The
database role also needs `SELECT` on `sample_1m`, `sample_1h`, `sample_1d`, `energy_1m`,
`energy_1h`, `energy_1d` and `event`, and `EXECUTE` on `ems_trend` / `ems_energy`.

The API contract is in `openapi.yaml` (static file, checked by a unit test against the route list).
We did not add `@nestjs/swagger`: the handlers parse query strings with plain functions rather than
decorated DTO classes, so swagger would need a decorator on every parameter, extra runtime
dependencies, and a second source of truth that can drift just the same.

## Develop

```sh
pnpm -r lint      # eslint + prettier --check
pnpm -r test      # unit tests (mocked pool)
pnpm -r build     # tsc -> apps/api/dist
```

### End-to-end tests

`DATABASE_URL` must point at a server where the role may `CREATE DATABASE` (TimescaleDB
available). The tests create a throwaway database, apply `db/migrations` with
`db/scripts/apply-migrations.sh` (`.ps1` on Windows; needs `psql`), seed it, run, and drop it.

```sh
DATABASE_URL=postgres://postgres:***@127.0.0.1:5433/postgres pnpm --filter @qtech-ems/api test:e2e
```

To get the same server as CI without installing PostgreSQL, run the CI image in Docker (throwaway
password, host port 5432) and point `DATABASE_URL` at it (needs `psql` on `PATH`):

```sh
docker run --rm -d --name ems-e2e-pg -e POSTGRES_PASSWORD=postgres -p 5432:5432 timescale/timescaledb:2.32.1-pg17
DATABASE_URL='postgres://postgres:postgres@localhost:5432/postgres?sslmode=disable' PGPASSWORD=postgres \
  pnpm --filter @qtech-ems/api test:e2e
docker stop ems-e2e-pg
```

Build the contracts package first on a fresh checkout (`pnpm --filter @qtech-ems/contracts build`;
`pnpm -r build` does it in order). To type-check the e2e specs without a database:
`pnpm --filter @qtech-ems/api exec tsc -p tsconfig.e2e.json --noEmit`. ts-jest does not report
`rootDir` (TS6059) errors, which is why CI never hit the failure that plain `tsc` showed.
