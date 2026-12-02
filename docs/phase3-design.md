# Phase 3 design: aggregates, energy, query layer, backup

Decisions taken during Phase 3 (with the Phase 2b RTU and Phase 4 API pieces that landed alongside), each with its reason.
Schema is in `db/migrations/0002` to `0006`; see `db/README.md` for the applier. Sections 1 to 8 are the data path; 9 to 12
cover config, backup, RTU testing and the live/API layers; 13 lists known limitations.

## 1. Analog aggregates

| Decision | Reason |
|---|---|
| The collector builds 1-minute avg/min/max/n_good/n_total per analog tag (`internal/agg`) and writes them to `sample_1m`. | The database only receives 60 s snapshots (`sample`), so min/max/avg over the 2 s fast polls cannot be derived there. A continuous aggregate over raw `sample` would aggregate snapshots, not polls. |
| Counters are never aggregated. | Counters are cumulative; their rollups are interval deltas (section 3), not averages. |
| `sample_1h` and `sample_1d` are continuous aggregates over `sample_1m`. | Hourly and daily series stay cheap to query and are refreshed by TimescaleDB policies (35 day window, end offset 1 hour, every 15 min / 1 h). Both are `materialized_only = false`, so the newest hour is served live. |
| Hourly/daily `avg` is weighted by `n_good`: `sum(avg*n_good)/sum(n_good)`. | A minute with 30 good polls must count more than a minute with 1. NULL when the bucket has no good sample. |
| Daily buckets use `time_bucket('1 day', bucket, 'Asia/Karachi')`. | Reports are per Pakistan local day. Karachi has no DST (fixed +05:00), so hourly buckets equal UTC hours and need no time zone. |
| A bucket is emitted one grace period (fast poll interval) after it ends; the first partial bucket after start is skipped; a late read is dropped; on stop the partial bucket is flushed. | Avoids aggregates built from half a minute of data at start-up and double counting. |
| Aggregates travel the same path as samples: `model.Batch` -> sink -> SQLite buffer (schema v1 upgrade adds the aggregate table) -> `store.Write` with `ON CONFLICT (tag_id, bucket) DO NOTHING`. | Outage backfill is exact and idempotent: replaying a buffered batch cannot duplicate a minute. Invalid aggregates are dropped and counted; a poison row is dead-lettered without blocking the rest. |
| `quality` of a minute is the representative bad quality (2 comm_fail, 3 bad_value, 4 config_error) or 0; 1 (stale) is never stored. CHECK constraints tie `avg/min/max` NULL-ness to `n_good = 0`. | The schema rejects inconsistent rows before they reach the rollups. |

## 2. Retention, compression

| Table | Kind | Columnstore after | Retention |
|---|---|---|---|
| `sample` (60 s snapshots) | hypertable | 7 days | 90 days |
| `sample_1m` | hypertable (7 day chunks) | 7 days | 730 days |
| `sample_1h`, `sample_1d` | continuous aggregates | n/a | none (forever) |
| `counter_reading` | hypertable | 7 days | none (raw counters are the record of truth) |
| `energy_1m` | hypertable (7 day chunks) | 7 days | none |
| `energy_1h`, `energy_1d` | continuous aggregates | n/a | none |

Segment by `tag_id`, order by time descending. The retention values (90 d / 730 d / forever) are defaults awaiting owner confirmation.
The aggregate refresh window is 35 days, so dropping raw data older than that never changes a rollup.

## 3. Interval energy (migrations 0003, 0006)

Raw `counter_reading` is never corrected. `energy_1m` is derived: one row per (tag, minute slot) for the interval that **starts** at that
slot's last good reading and ends at the next good reading. Nothing is interpolated or spread across minutes.

| Status | Meaning | `delta` |
|---|---|---|
| 0 ok | consecutive minute slots | `cur - prev` |
| 1 gap | slots missing in between; whole delta on the first bucket, `span_minutes` says how many minutes it covers | `cur - prev` |
| 2 reset | counter went backwards and it is not a rollover | NULL: flagged, contributes no energy (no spike) |
| 3 rollover | counter wrapped at `tag.meta.rollover_modulus` | `cur + modulus - prev` |

- Rollover (0006) is only recognised when the modulus is a plain integer (`^[0-9]{1,20}$`) greater than 0, both readings are below the modulus and the drop exceeds modulus/2. Anything else is a reset. A rollover delta can never be negative. A non-numeric modulus used to abort the whole run; it now means "no modulus".
- Hourly and daily rollups (`energy_1h`, `energy_1d`) sum `delta` over statuses 0, 1, 3 only and count `n_ok`, `n_gap`, `n_reset`, `minutes`.
- `ems_compute_energy(p_from, p_to)` is idempotent and deterministic. `p_from` is floored to the minute; per tag the last good reading before the window seeds the first interval.
- **Bucket ownership (0006).** A run owns every `energy_1m` row (any tag) with `floor(p_from) <= bucket < p_to` and `cur_time < p_to`, that is intervals that start and end inside the window. Those are deleted and regenerated, so intervals that no longer exist (a gap later filled by back-inserted readings, a removed reading) disappear. Not owned: the seed row whose bucket is before the window (upserted when its end reading is inside) and the last slot's row when its end reading is beyond `p_to` (belongs to a later run).
- **Advisory lock (0006).** `pg_advisory_xact_lock(297650028545)` serialises all runs. Two overlapping runs (the 5-minute job plus a manual call) used to deadlock by touching the same rows in different orders. The key is `0x454D530001` and is reserved for this function.
- Schedule: `ems_energy_recent_job` every 5 minutes recomputes the last 2 hours; `ems_energy_backfill_job` daily recomputes the last 8 days (TimescaleDB user-defined actions).
- `rollover_bits` (16, 32 or 64) is an optional counter-tag field in the device template. The registry writes `rollover_modulus = 2^bits` into `tag.meta` and `store.Sync` carries it to the database. The shipped PM5500 template leaves it unset because its INT64 counters do not wrap in practice; set `rollover_bits: 32` for meters with 32-bit counters. Without a modulus, a backwards step is always a reset.
- Counter values are `numeric(20,0)` so uint64 counters fit exactly. The API returns energy as a string for the same reason.

## 4. Query layer (migration 0004)

- `ems_trend(tag, from, to, max_points)` picks the resolution from the span: `sample_1m` up to 2 days, `sample_1h` up to 60 days, `sample_1d` beyond; it steps up to the next coarser resolution while the row count would exceed `max_points` (default 2000). Returns the resolution used.
- `ems_energy(tags[], from, to, grain)` with grain `hour` (`energy_1h`), `day` (`energy_1d`) or `month` (days summed into Karachi months). `complete` is true only when the bucket has no reset, no gap and `minutes = expected_minutes`, where expected is the bucket clipped to `[from, to]` and to `now()`.
- `energy_daily_v` joins daily energy to tag and device and adds `energy_kwh` (unit Wh) and `energy_kvarh` (unit VARh).

Reason for functions rather than ad-hoc SQL in the API: resolution choice and completeness are domain rules that must be identical for every client and are tested once, in the database.

## 5. Migration format and applier (T26)

golang-migrate file names (`NNNN_name.up.sql` / `.down.sql`) and golang-migrate's own state table `schema_migrations(version, dirty)`, applied by our scripts (`apply-migrations.ps1` / `.sh`) via `psql --single-transaction`. Reason: the `migrate` CLI stays compatible (CI checks `migrate ... version`) but is not a runtime dependency on the Windows PC. A file starting `-- ems:no-transaction` runs outside a transaction and leaves the version dirty on failure. CI runs up, down, up and a no-op up on every collector-ci run.

## 6. Config revisions (migration 0005, T34)

`store.Sync` hashes the canonical site/device/tag spec (sha256 of canonical JSON, independent of ordering) and appends a `config_revision` row when it differs from the site's latest revision (highest id). A change after the first revision also writes a `config_changed` event with `from`, `to` and `revision_id`. A revert to an earlier config creates a new row, so `sha256` is deliberately not unique. Reason: history can be explained later ("what config produced this energy figure?") without touching the time series.

## 7. Backup and restore (T32)

`pg_dump -Fc` plus a `.sha256` file, newest 14 kept; restore always into a new database through `timescaledb_pre_restore()` / `post_restore()`, checksum verified, `schema_migrations` checked against the newest migration file. CI restores a seeded database and compares row counts and content hashes of every table and continuous aggregate, `schema_migrations`, job inventory and compressed chunk counts. Details and the nightly Task Scheduler line: `docs/backup-restore.md`. Off-machine copy is deferred to Phase 7.

## 8. Testing approach for the database

Go tests under `edge/collector/test/dbschema/*` run against a real TimescaleDB (`EMS_TEST_DSN`, CI service container `timescale/timescaledb:2.32.1-pg17`). `pgtest` pauses the TimescaleDB background jobs in test databases so tests control refresh and recompute timing. No mocks of the database for schema behaviour.

## 9. Modbus RTU (Phase 2b, T27, T35)

Two read-only transports were added next to Modbus TCP: `modbus_rtu` (local serial port) and `modbus_rtu_over_tcp` (RTU framing over a TCP stream, as a serial gateway in transparent mode would do). The read-only guarantee is unchanged (function codes 3 and 4 only; forged codes are refused before any I/O).

Testing without hardware: RTU-over-TCP runs through the real framing and CRC against `emssim -rtu-over-tcp` and a bridge in `test/rtubridge`, end to end in integration scenario `TestRTUOverTCPEndToEnd`. A driver fix (#21) keeps a single open handle after an abandoned read. The local-serial transport itself cannot be exercised in CI.

## 10. Live values over SSE (Phase 4, T36)

The collector health server (loopback only) adds `GET /live/stream`: Server-Sent Events that diff the live cache once per second and send only changed tags (value, quality, time, lead flag), a new device is always announced, and keep-alive comments are sent periodically. At most 8 concurrent clients; a ninth gets 503. Reason: dashboards need pushes without polling `/live`, and the diff keeps the payload small. It is a collector-local feature; the API does not proxy it yet.

## 11. API layering (Phase 4, T38, T40)

`apps/api` is a pnpm workspace package: NestJS 11 on Fastify, TypeScript, `pg`. Layers: controller (parse and validate query strings with plain functions in `history/dto.ts`) -> service (one SQL call each into `ems_trend`, `ems_energy` or `event`) -> `DbService` (pool of at most 5, sessions `default_transaction_read_only=on`, parameterised queries only). The API holds no domain logic: resolution choice and completeness come from the database functions. Read-only is enforced twice (no write routes, tested; read-only DB role). Energy is serialised as a string. `openapi.yaml` is a static file checked by a unit test against the route list; swagger decorators were rejected because they would be a second source of truth. There is no authentication yet (it binds 127.0.0.1 and refuses other hosts unless `API_ALLOW_REMOTE=1`); scheme and roles are an open decision.

## 12. Continuous integration

`collector-ci`: gofmt, vet, golangci-lint, migrations up/down/up, `go test -race` on Linux with TimescaleDB, `go vet` + `go test` on Windows, cross builds. `db-ci`: backup and restore verification. `api-ci`: lint, unit tests, build, e2e on a throwaway database.

## 13. Known limitations (audit-derived)

1. **Energy recompute window.** The jobs only recompute the last 2 hours (every 5 min) and the last 8 days (daily). Readings that arrive later than that (a long collector outage backfilled after 8 days, manual inserts) leave `energy_1m` stale. Fix by hand: `SELECT ems_compute_energy('<from>', '<to>');` then `CALL refresh_continuous_aggregate('energy_1h', '<from>', '<to>'); CALL refresh_continuous_aggregate('energy_1d', '<from>', '<to>');`. Rollups also only refresh within their 35 day policy window; older ranges need the explicit `refresh_continuous_aggregate` calls.
2. **Seed-interval edge case.** If every reading inside a window is removed, the interval that started before the window (bucket before `p_from`, ending at a now-deleted reading) is not owned by the run and can stay stale. The next window that contains a later reading corrects it.
3. **`ems_energy` partial ranges.** It returns whole buckets: for a range that does not start or end on a bucket boundary the energy of the full first/last bucket is returned, not a pro-rated slice. `complete = false` flags this because `minutes` no longer equals the clipped `expected_minutes`.
4. **Windows serial untested on hardware.** `modbus_rtu` on a real COM port has not been run against a meter; only RTU-over-TCP is tested end to end. This is the Phase 2b exit item.
5. **Power factor minute averaging.** `pf_total` is averaged arithmetically over the minute like any analog tag. It is not energy-weighted, and when PF swings across the lead/lag sign convention the average can be misleading. Min and max are kept; `pf_total_lead` is a separate derived tag. Whether to change this is an open decision.
6. Retention drops raw `sample` after 90 days and `sample_1m` after 730 days; hourly/daily rollups survive because they are materialised, but a manual `refresh_continuous_aggregate` over a dropped range would erase them.
7. No authentication on the API (see section 11).
