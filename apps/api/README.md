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

| Variable           | Default     | Meaning                                                              |
| ------------------ | ----------- | -------------------------------------------------------------------- |
| `DATABASE_URL`     | (required)  | PostgreSQL connection string. The password is never logged.          |
| `API_HOST`         | `127.0.0.1` | Listen address. Non-loopback is refused unless `API_ALLOW_REMOTE=1`. |
| `API_PORT`         | `3000`      | Listen port.                                                         |
| `API_ALLOW_REMOTE` | unset       | `1` allows a non-loopback `API_HOST` (no auth yet; logs a warning).  |

Use a **read-only database role** (`SELECT` on `site`, `device`, `tag`). Sessions are also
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
