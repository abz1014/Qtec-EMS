# @qtech-ems/api

Read-only HTTP API for Q-Tech EMS: NestJS 11 on Fastify, TypeScript, `pg`.

## Auth/roles: next step, pending decisions

**There is no authentication or authorization yet.** The decision on the scheme and roles is
pending. Until then the server binds `127.0.0.1` only and refuses any non-loopback `API_HOST`
unless `API_ALLOW_REMOTE=1` is set (a warning is logged). Do not expose it to a network.

## Run

Requires Node >= 22 and pnpm 10 (see the root `package.json`). From the repository root:

```sh
pnpm install
pnpm --filter @qtech-ems/api build
DATABASE_URL=postgres://ems_ro:***@127.0.0.1:5432/ems pnpm --filter @qtech-ems/api start
```

## Environment

| Variable           | Default     | Meaning                                                                          |
| ------------------ | ----------- | -------------------------------------------------------------------------------- |
| `DATABASE_URL`     | (required)  | PostgreSQL connection string. The password is never logged.                      |
| `API_HOST`         | `127.0.0.1` | Listen address. Non-loopback is refused unless `API_ALLOW_REMOTE=1`.             |
| `API_PORT`         | `3000`      | Listen port.                                                                     |
| `API_ALLOW_REMOTE` | unset       | `1` allows a non-loopback `API_HOST` (no auth yet; logs a warning).              |
| `DB_ENGINE`        | `postgres`  | Database engine. Only `postgres` is supported; any other value fails at startup. |

Use a **read-only database role** (`SELECT` on `site`, `device`, `tag` and the history tables below). Sessions are also
opened with `default_transaction_read_only=on`; the pool has at most 5 connections and every
query is parameterised.

## Endpoints (prefix `/api/v1`)

| Method | Path                | Response                                                              |
| ------ | ------------------- | --------------------------------------------------------------------- |
| GET    | `/health`           | `{status, db, version}`; `db` is `up` or `down` (HTTP 503 when down). |
| GET    | `/devices`          | `[{id, name, template, unit_id, connection, enabled}]`                |
| GET    | `/devices/:id`      | one device; 404 if missing                                            |
| GET    | `/devices/:id/tags` | `[{key, unit, is_counter, meta}]`; 404 if the device is missing       |

`:id` must match `^[A-Za-z0-9_.-]{1,64}$`, otherwise 400. Errors are JSON
`{statusCode, error, message}` with no stack traces (a database outage on data endpoints is 503).
Logs are structured JSON, one object per line.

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
