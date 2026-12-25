# SQL Server hybrid plan (option 2), switch-ready for SQL Server only (option 3)

Status: proposal. Scope: add Microsoft SQL Server (MSSQL) as a reporting database fed from the edge
TimescaleDB, without blocking a later move to MSSQL as the only database.
Baseline: main @ e4a2aa5 (schema PG 0001..0006, collector with sink/store/buffer, API NestJS 11).

## 1. Goals and non-goals

Goals (option 2, "hybrid")
- TimescaleDB on the edge PC stays the system of record. Collector and PG schema are unchanged.
- A new Go tool `emsdb` (separate Windows service) copies site/device/tag/config_revision, `sample_1m`,
  `counter_reading`, `event`, `energy_1m` (with status flags), and the four rollups
  (`sample_1h`, `sample_1d`, `energy_1h`, `energy_1d`) into MSSQL. The copy is:
  - incremental and watermark-based;
  - idempotent;
  - resumable after an outage of either database;
  - correct for late data and energy recomputes;
  - bounded in batch size;
  - observable through metrics and `/healthz`.
- The MSSQL schema is the canonical schema that option 3 will use. It is versioned by its own
  migrations and described by a database-neutral contract document.
- Conformance tests: the same fixtures and expectations run against PG and against MSSQL.

Goals that are prepared now and finished in option 3
- Collector storage behind an interface, with a SQL Server writer added later.
- API data access behind a repository, with the SQL Server implementation added later.
- T-SQL equivalents of the energy compute, rollups, query functions, retention, compression and
  scheduling (designed here, built in option 3).
- Cutover with backfill, verification and rollback.

Non-goals (option 2)
- No change to Modbus (it stays read-only and untouched).
- No PG migration and no collector behaviour change.
- No energy computation inside MSSQL. In the hybrid, MSSQL receives PG's results.
- No raw 60 s `sample` table in MSSQL. The table is in the schema, but it is filled only from option 3 on.
- No MSSQL backups in the hybrid. The replica can be rebuilt from PG with `emsdb backfill`.
- The API keeps reading PG.

## 2. Parameters (unknowns the design does not assume)

| Parameter | Values | What it changes |
|---|---|---|
| `mssql.edition` | Express / Standard+ / existing central server | Size alarm (Express: 10 GB data per database), retention profile, whether SQL Agent exists. The design never needs SQL Agent. |
| `mssql.version` | baseline **2019**, 2022 and 2025 tested | T-SQL limited to 2019 features: no `GREATEST`/`LEAST`, `DATE_BUCKET`, `GENERATE_SERIES`, `IS DISTINCT FROM` or native JSON type. |
| `mssql.location` | edge PC (localhost) / central server | Auth (Windows virtual account vs SQL or gMSA), TLS (`encrypt=strict` with a valid certificate when not loopback). `emsdb` always runs on the edge and pushes outbound. |
| `consumers` | Power BI / other reports / our API | `rpt` views (option 2). API on MSSQL is option 3, or pulled forward by moving F2 and F6 earlier. |
| `sites_per_db` | 1 (default) / many | Multi-site means **one database per site** (see risk R12). |
| `mssql.retention.sample_1m_days` | default 730 (same as PG); Express profile 180 | Size. |

## 3. Architecture

```
 Edge PC
 ┌───────────────────────────────────────────────────────────────────────────────────────┐
 │ PM5500 ──Modbus (read-only, unchanged)──> collector.exe ──> sink ──> PostgreSQL 17     │
 │                                             │  (SQLite buffer)        + TimescaleDB    │
 │                                             └─ /healthz :9108          (system of      │
 │                                                                         record)         │
 │                                                                            │ SELECT     │
 │                                                     role ems_sync_reader (read-only)   │
 │                                                                            v            │
 │   emsdb.exe  (Windows service "QtecEMS-DB", separate process)                           │
 │   ├─ replicate: meta | append streams | range-replace streams | reconcile               │
 │   ├─ jobs:      retention, index maintenance, size check  (no SQL Agent needed)        │
 │   ├─ cli:       migrate | backfill | resync | verify | service install                 │
 │   └─ /healthz /metrics on 127.0.0.1:9109                                               │
 │                       │  TVP -> sync.* procs (EXECUTE only), login ems_sync            │
 └───────────────────────┼───────────────────────────────────────────────────────────────┘
                         v
          SQL Server (edge localhost or central)  database "ems" (one per site)
          dbo.*   canonical tables (contract)       sync.*  state, staging, TVP types, procs
          rpt.*   report views (Power BI)           ops.*   job runs, retention policy
                         ^
                         └── login ems_report: SELECT on rpt only   (Power BI / reports)

 Option 3 (later): collector -> storage.Fanout{primary, secondary} -> PG and/or MSSQL (ingest.* procs)
                   emsdb jobs -> ems_compute_energy / rollup refresh (T-SQL);  API -> MssqlHistoryRepository
```

### 3.1 Where the sync runs: a separate Go command `edge/collector/cmd/emsdb` in the same module

Decision: a separate binary and service, inside the existing Go module.

- **Isolation.** The collector's only duties are polling and not losing data. A slow MERGE, a
  blocked report or a down MSSQL must never back-pressure polling or the sink. A separate process is a
  separate crash and restart domain.
- **No collector change.** The running soak (phase2a-rc1) and the collector release are unaffected.
  The hybrid can be switched off by stopping one service.
- **Same module.** It reuses the config loader patterns, secret files, the `metrics`/`health`
  patterns, kardianos/service, `pgtest` and the CI. `go-mssqldb` is imported only by `emsdb`, so the
  collector binary and its dependency surface stay unchanged.
- **Lives on into option 3.** It becomes the backfill/verify tool and the job runner that replaces
  the TimescaleDB jobs (energy, rollups, retention). Nothing built is thrown away.
- **Rejected: sync inside the collector.** It couples two failure domains and invalidates soak
  evidence.
- **Rejected: SSIS, linked servers, SQL Agent.** None of them is available on Express, they would
  have to be configured inside the client's server, and they cannot be tested in our CI.

## 4. Canonical schema and mapping

### 4.1 Contract rules (`docs/db-contract.md`, DB-neutral, new in task H0)

1. **Object names and column names are identical** in both engines. In T-SQL, `[key]` is always
   bracketed because `KEY` is reserved.
2. **Time.** Every timestamp is UTC with microsecond precision: PG `timestamptz` maps to MSSQL
   `datetime2(6)`, stored as UTC. No `datetimeoffset` in tables. Local time appears only in `rpt` views.
3. **Day boundary.** One reporting day is a calendar day in `Asia/Karachi`.
   - PG uses `time_bucket('1 day', t, 'Asia/Karachi')`.
   - T-SQL uses the inline expression
     `DATEADD(hour,-5, CAST(CAST(DATEADD(hour,5,t) AS date) AS datetime2(6)))`.
     It is valid because PKT is a fixed +05:00 with no DST since 2009. Data starts in 2026, and the
     contract says it is valid from 2010.
   - A conformance test checks the expression against `AT TIME ZONE 'Pakistan Standard Time'` for
     every day from 2010 to 2040.
   - `AT TIME ZONE 'Pakistan Standard Time'` itself is used where row counts are small: month
     boundaries and `rpt` local-time columns. It is CPU-heavy on large scans.
   - Hour buckets are plain UTC hours.
4. **Identifiers.** `site.id`, `device.id`, `tag.key` and `event.kind` are
   `varchar(n) COLLATE Latin1_General_100_BIN2` (case-sensitive, code-point order, same as PG
   equality). `ORDER BY` on identifiers is binary in the contract; PG queries that need identical
   order use `COLLATE "C"`. Free text (`name`) is `nvarchar(n)`.
5. **UUID.** `event.id` is `char(36) COLLATE Latin1_General_100_BIN2`, lowercase, with a CHECK on the
   format. MSSQL `uniqueidentifier` sorts byte groups differently from PG `uuid`; lowercase hex text
   with a binary collation sorts like PG. This keeps the `(time, id)` event cursor order identical.
6. **JSON.** `jsonb` maps to `nvarchar(max)` with `CHECK (ISJSON(col) = 1)`. The value is copied as
   PG's normalised `jsonb::text`. Keys are read with `JSON_VALUE` (same text result as `->>`).
7. **Exact numbers.** `numeric(20,0)` maps to `decimal(20,0)`. Energy sums are exact in both engines.
   `double precision` maps to `float(53)`. Comparing averages across engines uses a relative tolerance
   of 1e-9; counts, min/max and energy are compared exactly.
8. **Generated ids.** `serial`/`bigserial` map to `int`/`bigint` with
   `DEFAULT (NEXT VALUE FOR dbo.<t>_id_seq)`.
   - Hybrid: ids are copied explicitly. A sequence default accepts explicit values without
     `IDENTITY_INSERT` (and so without ALTER permission).
   - Option 3: the default generates ids; the cutover runs `ALTER SEQUENCE ... RESTART WITH max+1`.
9. **Codes.** Quality 0/2/3/4 and energy status 0/1/2/3 have identical meanings, and the CHECK
   constraints are carried over. The PG boolean-equality checks are rewritten as explicit OR forms.
10. **Writes are idempotent by primary key.** PG `ON CONFLICT DO NOTHING` maps to MSSQL
    `INSERT ... WHERE NOT EXISTS` (inside a proc, with `UPDLOCK, HOLDLOCK`). **MERGE is not used**
    because of its known bugs and locking surprises.

### 4.2 Mapping table

| PG object / type | MSSQL canonical | Option 2 population | Option 3 population |
|---|---|---|---|
| `site` (text PK, timezone text) | `dbo.site` (`id varchar(64) BIN2` PK, `name nvarchar(200)`, `timezone varchar(64)`, `created_at datetime2(6)`) | sync meta upsert | collector `Sync` |
| `device` (jsonb meta) | `dbo.device` (`meta nvarchar(max)` ISJSON, `enabled bit`, `unit_id smallint`) | sync meta upsert (never delete) | collector `Sync` |
| `tag` (serial id, UNIQUE(device_id,key)) | `dbo.tag` (`id int DEFAULT NEXT VALUE FOR dbo.tag_id_seq`, `[key] varchar(64) BIN2`, UNIQUE(device_id,[key])) | sync upsert with explicit id | collector `Sync` (sequence) |
| `config_revision` (bigserial) | `dbo.config_revision` (`bigint` sequence default, index (site_id, id DESC)) | sync, insert by id if missing | collector `Sync` |
| `sample` hypertable, 90 d | `dbo.sample` (PK (tag_id,time) clustered, PAGE) | **empty** (not synced) | collector writer; retention proc 90 d |
| `counter_reading` hypertable, forever | `dbo.counter_reading` (`value decimal(20,0)`, PK clustered, PAGE) | append stream | collector writer |
| `event` hypertable, PK (id,time) | `dbo.event` (`id char(36) BIN2`, `detail nvarchar(max)` ISJSON, PK (id,time), IX (device_id, time DESC)) | append stream | collector writer |
| `sample_1m` hypertable, 730 d | `dbo.sample_1m` (PK (tag_id,bucket) clustered, PAGE, all CHECKs) | append stream | collector writer; retention proc |
| CAGG `sample_1h`, `sample_1d` | **tables** `dbo.sample_1h`, `dbo.sample_1d` (PK (tag_id,bucket), same columns incl. `n_minutes`) | range-replace copy of PG CAGG output | `dbo.ems_refresh_sample_rollups(@from,@to)` run by `emsdb jobs` |
| `energy_1m` hypertable + `ems_compute_energy` | `dbo.energy_1m` (`delta decimal(20,0)`, status CHECKs) | range-replace copy | `dbo.ems_compute_energy` T-SQL proc (section 6) |
| CAGG `energy_1h`, `energy_1d` | tables `dbo.energy_1h`, `dbo.energy_1d` | range-replace copy | refreshed **inside** `ems_compute_energy` for the affected hours and days |
| `ems_trend()` plpgsql | `dbo.ems_trend(@tag_id,@from,@to,@max_points)` inline TVF (resolution chosen in a CROSS APPLY, three UNION ALL branches) | not built | built (F2) |
| `ems_energy()` plpgsql | `dbo.ems_energy(@tag_ids nvarchar(max) /*JSON array*/, @from, @to, @grain)` inline TVF; unknown grain raises a conversion error; `now()` maps to `SYSUTCDATETIME()` | not built | built (F2) |
| view `energy_daily_v` | `dbo.energy_daily_v` (same columns) plus `rpt.energy_daily` (local date, kWh, `complete`) | built (H1) | unchanged |
| columnstore policy (7 d) | PAGE compression on the clustered PK. Option: monthly partitions plus a CCI archive tier (F9), see 4.3 | PAGE | not needed (H8: PAGE kept) |
| retention policies | `ops.retention_policy(table_name, keep_days)` plus `ops.apply_retention` (batched DELETE TOP (4000), no lock escalation) | run daily by `emsdb jobs` | same |
| TimescaleDB jobs / user actions | `emsdb jobs` scheduler (Go) plus `ops.job_run` log | retention, maintenance, size check | adds energy (5 min / 2 h, daily / 8 d) and rollup jobs |
| `pg_advisory_xact_lock(297650028545)` | `sp_getapplock @Resource='ems_compute_energy', @LockMode='Exclusive', @LockOwner='Transaction'` | n/a | F1 |
| `schema_migrations` (golang-migrate) | `dbo.schema_migrations(version bigint PK, dirty bit)` (golang-migrate sqlserver layout) | H1 | same |

### 4.3 Compression decision (instead of assuming a clustered columnstore)

A clustered columnstore index (CCI) cannot enforce our primary key by itself. "Skip if exists" writes
(sync now, collector later) need a nonclustered unique index of about 20-25 B per row. At a row width
of about 46 B, that index removes most of the columnstore saving.

- **Default:** clustered rowstore PK `(tag_id, bucket|time)` with `DATA_COMPRESSION = PAGE`. It is
  available in every edition since 2016 SP1, frees space on delete and gives fast single-tag seeks.
- **Archive tier (option 3, F9, only if sizing needs it):**
  - monthly partition function on time;
  - closed months switched into a CCI table `*_archive`;
  - the canonical name becomes a view over hot plus archive.
  This is the true equivalent of "columnstore after 7 days". It is a pure physical migration; the
  contract does not change.
- Task H8 measured PAGE vs CCI+NC-PK vs CCI-only on one synthetic meter-year (section 4.4).
- **Decision (from the H8 numbers): keep PAGE.** On float32-precision analog data a CCI-only `sample_1m` is
  not smaller than PAGE (395 MB vs 376 MB per meter-year), and the unique index that the "skip if exists"
  writes need makes CCI+NC-PK much larger (597 MB). Only `energy_1m` gains from columnstore (63 MB vs 88 MB),
  which is too little to justify a second physical design. The F9 CCI archive tier is **not recommended**
  for size reasons; reopen it only if measurements on real meter data (more repeated values than the
  synthetic noise) show columnstore clearly below PAGE.

### 4.4 Sizing (H8 measured; the original estimates are kept for comparison)

Per PM5500 meter (sized on the original 28-register set, 24 analog + 4 counters; the template now gives 44 tags), at 60 s. Per year: `sample_1m` 12.6 M rows;
`counter_reading` 2.1 M; `energy_1m` 2.1 M; `sample_1h` 0.21 M.

**Method** (`edge/collector/test/mssqlsizing`, build tag `sizing`, run only by `workflow_dispatch` with
`sizing=true` in `mssql-ci.yml`): the full meter-year is generated server-side in the CI SQL Server Express
(2019 CU32 and 2022 CU28) and measured with `sp_spaceused` (data + index). Nothing is extrapolated. Analog
values are a diurnal sine plus a seasonal drift plus noise, rounded to float32 (the meter serves float32
registers), with n_total = 2 per minute and 0.1 % comm_fail buckets; counters are monotonic with a diurnal
rate. The sizes were identical on 2019 and 2022 (to 0.1 MB).

Measured, MB per meter-year:

| Layout | sample_1m | B/row | energy_1m | B/row |
|---|---:|---:|---:|---:|
| (a) clustered PK + PAGE (as migrated) | **376.3** | 31.3 | **87.8** | 43.8 |
| (a0) clustered PK + ROW (reference) | 411.3 | 34.2 | 97.0 | 48.4 |
| (b) CCI + NC unique PK (PAGE), as loaded | 597.3 (CCI 395.5 + NC 201.8) | 49.5 | 98.2 | 48.9 |
| (b) after CCI REBUILD | 595.5 | 49.5 | 97.8 | 48.8 |
| (c) CCI only, as loaded | 395.5 | 32.8 | 62.8 | 31.2 |
| (c) after CCI REBUILD | 393.7 | 32.7 | 62.3 | 31.1 |

Other tables (PAGE): `counter_reading` 36.8; `sample_1h` 6.9; `energy_1h` 0.6; `sample_1d` 0.3;
`energy_1d` below 0.1.

Worst case (first H8 run, analog values as full-entropy doubles instead of float32): `sample_1m` PAGE 490.7,
ROW 525.6, CCI-only 395.5 (393.7 rebuilt), CCI+NC-PK 597.3 (595.5 rebuilt). Real meter data is between the
two runs; the PAGE figure above is the planning number, the worst case is the safety margin.

Comparison with the original estimates (per meter-year):

| Table | ROW est. | PAGE est. | ROW measured | PAGE measured | Retention |
|---|---|---|---|---|---|
| sample_1m | ~750 MB | ~400-500 MB | 411 MB | **376 MB** (491 worst case) | 730 d (Express profile 180 d) |
| energy_1m | ~175 MB | ~100 MB | 97 MB | **88 MB** | forever |
| counter_reading | ~80 MB | ~50 MB | not measured | **37 MB** | forever |
| rollups + events + meta | ~20 MB | ~15 MB | not measured | **8 MB** rollups (events and meta small) | forever |
| sample (option 3 only) | ~110 MB steady | ~70 MB | not measured | not measured | 90 d |

Rule of thumb with PAGE (measured):
`GB ≈ meters × (0.37 × min(years, retention_1m_years) + 0.14 × years)`, where 0.14 GB per meter-year is
`energy_1m` + `counter_reading` + rollups (132 MB) plus about 10 MB for events and meta.

Express 10 GB, keeping 20 % headroom (8 GB usable):
- 730 d `sample_1m`: about 7 meters for 2 years (6 on the worst-case data).
- 180 d profile: about 13 meters for 3 years.
- CCI archive tier (F9): no gain on these numbers (CCI-only `sample_1m` is about the same size as PAGE),
  so the earlier "25+ meters" is withdrawn. Longer horizons need a larger edition, or a shorter
  `sample_1m` retention, not columnstore.

Report-query timings (warm = median of 5 runs, cold = after `DBCC DROPCLEANBUFFERS`). The `rpt` views read
the rollup tables, so they do not depend on the `sample_1m` layout:

| Query on the `rpt` views | rows | 2022 cold / warm | 2019 cold / warm |
|---|---:|---:|---:|
| daily energy, 1 meter (4 tags), 1 year (`rpt.energy_daily`) | 1460 | 21 / 4 ms | 38 / 5 ms |
| hourly trend, 1 tag, 1 month (`rpt.sample_hourly`) | 744 | 134 / 1 ms | 307 / 1 ms |
| daily averages, all 24 tags, 1 month (`rpt.sample_daily`) | 744 | 20 / 5 ms | 32 / 6 ms |

The same questions answered straight from `energy_1m` / `sample_1m` (no rollups), warm ms on 2022 / 2019:

| Query | (a) PAGE | (b) CCI + NC-PK | (c) CCI only |
|---|---:|---:|---:|
| daily energy, 1 meter, 1 year (energy_1m) | 941 / 1135 | 205 / 278 | 205 / 276 |
| hourly trend, 1 tag, 1 month (sample_1m) | 22 / 21 | 8 / 11 | 8 / 12 |
| daily averages, 24 tags, 1 month (sample_1m) | 2050 / 1534 | 677 / 994 | 720 / 824 |

Reading: reports on the rollups are far below any interactive threshold; the rollups, not the
`sample_1m` layout, carry report performance. Columnstore is 2-4x faster only for scans of raw minutes,
which the product does not do on the report path.

Notes:
- The log file does not count toward the 10 GB cap.
- `emsdb` exports `ems_mssql_data_bytes` and warns at 80 % of `max_db_size_gb`.
- Re-run the measurement: `gh workflow run mssql-ci.yml --ref <branch> -f sizing=true`; the tables land in
  the job summary of each SQL Server version.

## 5. Sync design (`emsdb sync`)

### 5.1 Connections and privileges

**Source (PG).**
- Login `ems_sync_reader`: `SELECT` on the 13 tables and continuous aggregates only.
- Session `default_transaction_read_only=on`.
- Each read uses `REPEATABLE READ` so a range is a consistent snapshot.
- Password in `%ProgramData%\QtecEMS\secrets\pg-sync-password.txt`.
- The grants come from a script, `db/scripts/grant-sync-reader.sql`. No migration is needed.

**Target (MSSQL), login `ems_sync`.**
- Preferred on a local or domain host: Windows auth with the virtual account
  `NT SERVICE\QtecEMS-DB` (SSPI, no stored secret).
- Otherwise SQL auth with the password in `%ProgramData%\QtecEMS\secrets\mssql-sync-password.txt`.
  ACL as for `db-password.txt`: inheritance removed, SYSTEM (or the service SID) read,
  Administrators full.
- Permissions: database role `ems_sync_role` with `EXECUTE` on schema `sync` and on its TVP types.
  No table permissions; ownership chaining does the rest.

**Report login `ems_report`.**
- Role `ems_report_role`: `SELECT` on schema `rpt` only.
- Its password is set by the client's DBA and never stored by us.

**Connection setup (`go-mssqldb`).**
- The connector is built programmatically, so the password is never in a DSN string.
- Errors are scrubbed (same pattern as `store.scrub`).
- `encrypt` is true by default. `trust_server_certificate=true` is accepted only for a loopback host
  (config validation).

**Database options (bootstrap script `db/mssql/scripts/bootstrap.sql`, run by an admin).**
- `READ_COMMITTED_SNAPSHOT ON`: Power BI readers never block, and never see half of a range replace.
- `ALLOW_SNAPSHOT_ISOLATION ON`.
- Recovery model `SIMPLE` for the hybrid (the replica can be rebuilt); the DBA chooses for option 3.
- Creates the logins and maps them to the roles.

### 5.2 Streams

Every stream is described by: source query, key, write mode, cadence and window. Sync state lives in
the **target**, `sync.sync_state(stream PK, watermark datetime2(6), cursor nvarchar(200),
updated_at, last_error)`. It is updated **in the same transaction** as the rows, so a resume never
skips or double-applies data.

| Stream | Mode | Window per cycle | Default cadence |
|---|---|---|---|
| `meta` (site, device, tag, config_revision) | upsert (site/device/tag), insert-if-missing (revision by id); never delete | full (small) | every cycle, always first |
| `counter_reading`, `sample_1m`, `event` | append: keyset pages `(time, tag_id) > cursor`, `time >= watermark - overlap`, insert-if-missing | overlap 15 min (event 60 min); upper bound = source `now()` | 60 s |
| `energy_1m` | range-replace by bucket | `[floor(now() - 2h15m), now())` covers PG's 5-minute recompute job | 5 min |
| `sample_1h`, `energy_1h` | range-replace from the PG CAGG (real-time view) | last 3 h | 5 min |
| `sample_1d`, `energy_1d` | range-replace | current and previous Karachi day | 15 min |
| `reconcile` | fingerprint compare, then range-replace the mismatching (table, tag, day) | 2 days hourly; 10 days daily at 02:30 PKT; optional weekly 35 days | as listed |

**Append write.**
- One TVP call (≤ `batch_rows`, default 5,000) to `sync.append_<table>(@rows, @stream, @watermark, @cursor)`.
- One short transaction does the insert-if-missing and advances the watermark.
- Per cycle at most `max_rows_per_cycle` (default 200,000), so catch-up after a long outage is
  progressive and the lag metric stays meaningful.

**Range replace (stage, then apply).**
1. `sync.stage_<table>(@run_id, @rows)` (TVP, many calls) writes into `sync.stage_<table>`.
2. `sync.apply_<table>(@run_id, @from, @to)` runs **one** transaction:
   `DELETE dbo.<t> WHERE bucket >= @from AND bucket < @to [AND tag_id IN stage tags]`, then
   `INSERT FROM stage`, clear the stage, update `sync_state`.

Range replace mirrors any change PG made in that range: updates, deletes from bucket ownership, gaps
filled later. It does not need to know PG's ownership rule. Locks are held only during the apply. Stale
stage rows (crash between stage and apply) are purged at startup and older than 1 h.

**Late data.**
- Collector backfill after a PG outage, manual inserts or recomputes older than the windows above are
  caught by `reconcile`.
- Fingerprint per (tag, Karachi day), computed by equivalent SQL on both sides (PG: Go-embedded
  read-only SQL; MSSQL: `sync.fingerprint_<table>` procs). Only exact, engine-independent aggregates
  are used:
  - `sample_1m`: `count`, `sum(n_good)`, `sum(n_total)`, `sum(quality)`, `min(min)`, `max(max)`;
  - `counter_reading`: `count`, `sum(value)`, `sum(quality)`, `max(time)`;
  - `energy_1m`: `count`, `sum(delta)`, `sum(status)`, `sum(span_minutes)`, `max(cur_time)`;
  - `event`: per day `count`, `max(time)`;
  - rollups: row-wise exact compare of `energy`, `n_*`, `minutes`.
- A mismatch triggers range replace of that day for that tag (all affected tables, including the
  rollup rows of that day and hour range).
- Older than the reconcile window: `emsdb resync --table --from --to` or `emsdb verify` (the same
  code with an explicit range).
- Config validation: the reconcile lookback must be shorter than the smallest retention, otherwise PG
  retention would look like a mismatch.

**Outages.**
- PG down: reads fail and are retried with exponential backoff (max 60 s). Nothing is lost; PG keeps
  everything and the collector buffers.
- MSSQL down: writes fail, the watermark does not move, and the next cycle resumes.
- Alarm if MSSQL lag exceeds `retention_min - 7 d`, because PG retention would then drop rows that
  were never synced.

**Clock.** Every window is computed from the **source** `now()`, the same clock as the PG jobs.
Local time is never used.

**Initial load and full backfill.** The same append and range-replace code runs from an empty
watermark in day-sized chunks (`emsdb backfill`).

### 5.3 Metrics and health (127.0.0.1:9109, loopback only, same rule as the collector)

**Metrics:**
- `ems_sync_lag_seconds{stream}`
- `ems_sync_rows_total{stream,op=insert|delete|replace}`
- `ems_sync_errors_total{stream,kind=source|target|data}`
- `ems_sync_reconcile_mismatch_total{table}`
- `ems_sync_last_success_timestamp{stream}`
- `ems_sync_source_up`
- `ems_sync_target_up`
- `ems_mssql_data_bytes`
- `ems_job_last_run_timestamp{job}`
- `ems_job_failures_total{job}`

**`/healthz`:** returns 200 when both of these hold:
- the lag of every enabled stream is below `max_lag` (default 15 min);
- the last reconcile succeeded within 26 h.

Otherwise it returns 503 with a JSON reason.

**`rpt.data_freshness` view:** built from `sync.sync_state`, so report users see how fresh the data is.

### 5.4 Configuration (`emsdb.yaml`; the password is never in the file, a `password:` key is rejected)

```yaml
source: {engine: postgres, host: localhost, port: 5432, name: ems, user: ems_sync_reader,
         password_file: C:/ProgramData/QtecEMS/secrets/pg-sync-password.txt}
target: {engine: sqlserver, host: localhost, instance: SQLEXPRESS, name: ems, auth: windows,  # or sql
         user: ems_sync, password_file: C:/ProgramData/QtecEMS/secrets/mssql-sync-password.txt,
         encrypt: true, trust_server_certificate: false, max_db_size_gb: 10}
sync:   {interval: 60s, batch_rows: 5000, max_rows_per_cycle: 200000, overlap: 15m,
         streams: {energy_1m: replicate, sample_1m: replicate, ...}}   # replicate|verify|off (option 3 uses verify)
reconcile: {hourly_days: 2, daily_days: 10, daily_at: "02:30"}
jobs:   {retention_at: "03:30", reorganize_weekday: sunday}
health: {listen: 127.0.0.1:9109}
```

## 6. T-SQL equivalents (designed now; built in option 3 unless noted)

### Energy compute: `dbo.ems_compute_energy(@from datetime2(6), @to datetime2(6))`

It has the same semantics as PG 0006, line for line.

1. `@v_from` = the minute floor of `@from`, computed as `DATEADD(minute, DATEDIFF(minute, 0, @from), 0)`.
   Return 0 if `@to <= @v_from`.
2. `BEGIN TRAN`, then
   `EXEC sp_getapplock 'ems_compute_energy', 'Exclusive', 'Transaction', -1`.
3. Build the window (`#win`): `DISTINCT ON` becomes
   `ROW_NUMBER() OVER (PARTITION BY tag_id, slot ORDER BY time DESC) = 1`, over counter tags with
   `quality = 0` and non-NULL value, in `[@v_from, @to)`.
4. Seed: `CROSS APPLY (SELECT TOP 1 ... WHERE time < @v_from ORDER BY time DESC)` for each tag in
   `#win`.
5. Pair readings with `LAG()` over (seed UNION ALL win), partitioned by tag and ordered by slot.
6. Modulus:
   - read with `JSON_VALUE(t.meta, '$.rollover_modulus')`;
   - valid only when the text has length 1-20 and `NOT LIKE '%[^0-9]%'`, then
     `CAST AS decimal(20,0)`.
   - Rollover means all of: `c < p`, `modulus > 0`, `p < modulus`, `c < modulus`,
     `2*(p - c) > modulus`.
   - Integer form of `> modulus/2`, identical for every integer modulus.
7. Delta and status:
   - delta is `c - p` for status 0 and 1, `c + modulus - p` for status 3, NULL for status 2;
   - status is 0 when consecutive slots, 1 when there is a gap; `span_minutes` comes from `DATEDIFF`.
8. Bucket ownership: `DELETE dbo.energy_1m WHERE bucket >= @v_from AND bucket < @to AND cur_time < @to`.
9. Upsert from `#calc`: `UPDATE` matched rows, then `INSERT` missing ones. No MERGE.
10. Refresh `energy_1h` and `energy_1d` (range replace) for the hours and Karachi days touched, from
    the seed bucket to `@to`. Rollups are therefore always consistent; no real-time union is needed.
11. `COMMIT`. Return the row count.

### Other T-SQL objects

- **Sample rollups.** `dbo.ems_refresh_sample_rollups(@from, @to)` range-replaces `sample_1h` and
  `sample_1d`.
  - Weighted average: `SUM(avg*n_good)/NULLIF(SUM(n_good),0)`.
  - It clamps `@from` to the retention cutoff of `sample_1m`, so it never erases rollups of dropped
    data. This fixes PG known limitation 6 by design.
- **Scheduling.** There is no SQL Agent on Express, so `emsdb jobs` replaces it:
  - `ems_energy_recent`: every 5 min over the last 2 h;
  - `ems_energy_backfill`: daily over the last 8 days;
  - `sample_rollup_recent`: every 5 min over the last 3 h;
  - `sample_rollup_policy`: hourly over 35 days, end offset 1 h;
  - `retention`: daily;
  - `index_maintenance`: weekly (`REORGANIZE` and statistics);
  - `size_check`: hourly.

  Each run is logged in `ops.job_run(job, started_at, finished_at, ok, rows, error)` and guarded by
  `sp_getapplock`, so two runners never overlap. Standard edition may use SQL Agent instead; the
  procs are the same.
- **Query layer.** `dbo.ems_trend` and `dbo.ems_energy` as inline TVFs, so the read-only login
  needs `SELECT` only.
  - `ems_energy` month buckets use
    `DATEFROMPARTS` on the local date, then `AT TIME ZONE 'Pakistan Standard Time' AT TIME ZONE 'UTC'`.
  - `complete` follows the PG rules exactly.
- **Retention.** `ops.apply_retention` loops `DELETE TOP (4000)` per table until done, which stays
  under the lock escalation threshold. Defaults mirror PG: `sample` 90 d, `sample_1m` 730 d, others
  forever.
- **Compression.** PAGE on all time-series PKs (4.3). The CCI archive tier is F9.

## 7. Switchability seams

| Seam | Today (PG-specific) | Seam | Build in |
|---|---|---|---|
| Collector storage types | `store.SyncSpec`, `WriteResult`, `Path`, `ErrInvalidBatch` live in `internal/store` (pgx package) | move to neutral `internal/storage` (types + `Backend` interface: `Ping`, `Sync`, `Write`, `LatestCounters`, `Close`, `Classify(err) (transient bool, code string)`) | H9 [O2-seam] |
| Write SQL | `internal/store/write.go`: `unnest($n::type[])`, `ON CONFLICT DO NOTHING`, `RETURNING`, `::jsonb` | becomes `internal/storage/pg` (moved as is). MSSQL: `internal/storage/mssql` calls `ingest.write_batch` procs with TVPs that join tag by (device_id,[key]) and return inserted/unknown counts | pg move H9; mssql F4 |
| Config sync | `sync.go`: `ON CONFLICT`, `<> ALL($2::text[])`, `pgx.ErrNoRows`, `bigserial RETURNING` | backend-specific `Sync`; it returns the tag id map so a secondary can be synced with **the primary's ids** (dual-write) | F4/F5 |
| Error classification | `sink/deadletter.go` `isTransient`/`sqlState` use `pgconn.PgError` and SQLSTATE classes | `Backend.Classify`. MSSQL transient: 1205, -2/timeouts, 4060, 18456 (buffer, not dead-letter), 40613, 233, 10053/10054, network; data errors (547, 515, 2627, 8152, 2628) non-transient; unknown counts as transient (same safe default) | H9 (interface + pg); F4 (mssql) |
| Counter baselines | `counters.go` `CROSS JOIN LATERAL` | `CROSS APPLY TOP 1` in mssql backend | F4 |
| App wiring | `app.go` holds `*store.Store`, calls `store.New`, `a.st.LatestCounters`, `noDB` | `storage.Open(cfg.Database)` switching on `database.engine` (`postgres` default; `sqlserver` rejected until F4) | H9 |
| Config | `config.Database` has `sslmode` | adds `engine`, plus an optional `sqlserver:` block (`instance`, `auth`, `encrypt`, `trust_server_certificate`) | H9 (field only) / F4 |
| Fan-out | n/a | `storage.Fanout`: two independent sinks, each with its own SQLite buffer; primary health drives `/healthz`; secondary lag exported | F5 |
| Test helpers | `testutil/pgtest` | `testutil/mstest` (creates DB `ems_it_<hex>`, applies `db/mssql/migrations`, drops on cleanup; skipped unless `EMS_TEST_MSSQL_DSN`) | H1 |
| API data access | services call `DbService.query` with `$n`, `::casts`, `unnest`, `ANY`, `to_char`, row-value `(time,id) <` | abstract `HistoryRepository` (`listDevices`, `getDevice`, `listTags`, `findTag`, `findTags(pairs)`, `trend`, `energy`, `events(query)`); `PgHistoryRepository` = today's SQL moved; selected by `DB_ENGINE` (postgres only until F6); `MssqlHistoryRepository` uses `mssql`/tedious, `OPENJSON` for lists, cursor `time < @t OR (time = @t AND id < @id)` | H10 / F6 |

Everything in the H9 and H10 rows is a pure refactor: existing tests pass unchanged and runtime
behaviour is identical.

## 8. Conformance suite (`edge/collector/test/conformance`)

The fixtures are generated in Go with a seeded random source; nothing uses `generate_series`, so they
are DB-neutral. A `Backend` interface:
`Seed(meta)`, `InsertCounters`, `InsertSample1m`, `ComputeEnergy(from,to)`, `RefreshRollups(from,to)`,
`EnergyDay(tag, day)`, `Energy1m(tag)`, `Trend(...)`, `EnergyQuery(...)`, `Fingerprint(table, range)`.

| Backend | What it proves | Phase |
|---|---|---|
| `pg` | PG native (reference) | O2 |
| `mssql-replica` | PG computes, `emsdb` syncs once, assertions read MSSQL: the replica matches the contract | O2 |
| `mssql-native` | T-SQL procs compute: the engine matches the contract | O3 |

Tests (identical names for all backends):
- Energy: `TestDailyEnergyEqualsCounterDelta`, `TestResetIsFlaggedNotSpike`,
  `TestGapSingleRowAndBackfill`, `TestRollover` (16/32 bits, plus a 64-bit modulus edge case),
  `TestNonNumericModulusIsReset`, `TestBadQualityIgnored`, `TestIdempotent`.
- Buckets and averages: `TestDailyBucketBoundaryKarachi`, `TestKarachiOffsetEqualsAtTimeZone`
  (2010-2040), `TestWeightedAverage`.
- Query layer (O3 only on MSSQL): `TestTrendResolution`, `TestEnergyDailyMatchesFixture`,
  `TestTrendPerformance` (525,600 rows, < 2 s per query).
- Replica only:
  - `TestRecomputeChangesPropagate`: a gap is filled and energy recomputed in PG; after sync the
    MSSQL rows changed **and** the stale rows were deleted.
  - `TestLateDataReconciled`: rows 5 days old are inserted in PG; reconcile copies them.
  - `TestTargetOutageResume`: the target is killed mid-batch (proxy via `test/tcpproxy`); no gaps,
    no duplicates.
  - `TestSourceOutageResume`.
  - `TestReplayIdempotent`.
  - `TestEventCursorOrder`: identical order in both engines.
  - `TestUnknownGrainErrors`.

PG-specific schema tests (policies, compression, CAGG refresh) stay in `test/dbschema` unchanged.

## 9. Task breakdown

Legend: **[O2]** hybrid scope, **[O2-seam]** hybrid seam prep (can slip into option 3 without rework),
**[O3]** option-3 only. Effort is in developer-days.

### Option 2

| ID | Task | Deps | Effort | Acceptance |
|---|---|---|---|---|
| H0 [O2] | `docs/db-contract.md` (rules of 4.1 and the 4.2 table, codes, function signatures, time and collation rules, retention defaults) plus this plan; `db/README.md` link | - | 0.25 | Reviewed; every PG object of 0001-0006 appears in the mapping; each rule names its conformance test. |
| H1 [O2] | `db/mssql/migrations/0001..0005` (canonical tables, sequences, CHECKs, indexes, `energy_daily_v`, `rpt` views, `ops` tables and `retention_policy` seed, db roles). Appliers: `db/mssql/scripts/apply-migrations.ps1` (sqlcmd, `GO` aware) and Go `internal/mssql/migrate` (splits on `GO`, one transaction per file, `-- ems:no-transaction`, golang-migrate `schema_migrations` state). `bootstrap.sql` (database options, logins). `testutil/mstest`. | H0 draft | 1.0 | up/down/up/no-op up on 2019 and 2022 Express; `migrate -database sqlserver://... version` equals the newest file; constraint tests (quality 1 rejected, avg/n_good coupling, status 2 with delta rejected, ISJSON, BIN2 case-sensitive uniqueness of `device.id`). |
| H2 [O2] | `db/mssql/migrations/0006_sync`: `sync` schema (`sync_state`, stage tables, TVP types, `append_*`, `stage_*`/`apply_*`, `fingerprint_*` procs), grants to `ems_sync_role`/`ems_report_role`. CI job `mssql` (section 10). | H1 | 0.5 | A proc test as login `ems_sync` succeeds, while direct `INSERT dbo.sample_1m` is denied; `ems_report` can read `rpt` only; apply is atomic (an error mid-apply leaves the old range intact). |
| H3 [O2] | `cmd/emsdb` skeleton: config load/validate (no `password:` key; trust_server_certificate only for loopback), secret files, Windows auth, PG and MSSQL connectors with scrubbing, kardianos service `QtecEMS-DB`, `/healthz` `/metrics`, logging (lumberjack), subcommands `validate`, `migrate`, `sync`, `jobs`, `backfill`, `resync`, `verify`, `install`/`uninstall`; stream framework interfaces (`Stream`, `Source`, `Target`). | - | 0.5 | Unit tests: config validation, redaction, healthz states; the password never appears in logs or errors (test with a sentinel password, as `store` does). |
| H4 [O2] | Meta and append streams (`counter_reading`, `sample_1m`, `event`, `config_revision`), keyset paging, watermark in the target transaction, backoff, `max_rows_per_cycle`, initial load = backfill path. | H2, H3 | 1.0 | Integration tests on both service containers: meta first; 100k-row initial load in bounded batches; kill target mid-cycle, then resume with exact row counts and fingerprints; replay causes no duplicates; lag metric correct. |
| H5 [O2] | Range-replace streams (`energy_1m`, four rollups), reconcile (fingerprints PG and MSSQL, scheduler), `resync`/`verify` CLI. | H2, H3 (shares the H4 framework; developed in parallel against the H3 interfaces) | 1.0 | PG recompute that deletes or changes rows is mirrored; reconcile finds and fixes a day changed 5 days back; `verify --from --to` prints a per-table/day report and exit code 0/1. |
| H6 [O2] | `internal/jobs` scheduler (DB-neutral, applock-guarded, `ops.job_run`) running `ops.apply_retention`, weekly `REORGANIZE`/statistics, size check and alarm. | H1, H3 | 0.5 | Retention deletes only rows older than the policy, in batches ≤ 4000 (no lock escalation, checked through `sys.dm_tran_locks` in the test); job runs recorded; size alarm metric fires at the threshold. |
| H7 [O2] | Conformance harness, `pg` and `mssql-replica` backends, the tests of section 8 (minus the O3-only ones). | H4, H5 | 0.75 | Green in CI on both engines; the same test names appear in both backends' output. |
| H8 [O2] | Sizing and perf: synthetic meter-year in the CI MSSQL (`sp_spaceused` for PAGE vs CCI+NC-PK vs CCI-only), report-query timing on the `rpt` views; runbook `docs/sqlserver-hybrid-runbook.md` (install, logins, secrets with ACL steps, Express profile, Power BI connection with Import vs DirectQuery advice, troubleshooting, resync); admin script steps `SyncSecret` and `SyncInstall`. | H1 (sizing), H4-H6 (runbook) | 0.5 | Measured numbers replace the table in 4.4; runbook dry-run on a clean Windows VM or the dev PC (Express) after the soak. |
| H9 [O2-seam] | Collector storage seam (section 7): `internal/storage` types and interface, `Classify`, pg backend moved, `storage.Open` with `engine: postgres`. **Pure refactor.** | - | 0.5 | All existing tests (unit, dbschema, integration, `-race`, Windows) pass unchanged; `git grep pgconn internal/sink` is empty; binary behaviour identical (soak config validates). |
| H10 [O2-seam] | API `HistoryRepository` with `PgHistoryRepository`; `DB_ENGINE` (postgres only); services depend on the repository only. | - | 0.5 | api-ci unit and e2e pass unchanged; services import nothing from `pg`; `openapi.spec` unchanged. |

Core hybrid (H0-H8) is about 6 developer-days, about 3 calendar days with the waves below. The seams
(H9, H10) add 1 developer-day, run in wave 1, and can slip into option 3 without rework.

### Option 3 only

| ID | Task | Deps | Acceptance |
|---|---|---|---|
| F1 [O3] | T-SQL `ems_compute_energy` (applock, bucket ownership, rollover rules, rollup refresh) and `ems_refresh_sample_rollups`; `mssql-native` conformance backend. | H7 | All energy and rollup conformance tests green on `mssql-native`; T-SQL equivalent of `TestConcurrentOverlappingRuns` (no deadlock); `TestStaleRowsRemovedWhenWindowEmpty`. |
| F2 [O3] | `ems_trend`, `ems_energy` inline TVFs. | F1 | `TestTrendResolution`, `TestEnergyDailyMatchesFixture`, `TestTrendPerformance` (< 2 s) on 2019 and 2022 Express. |
| F3 [O3] | `emsdb jobs` registers energy and rollup jobs; per-stream `verify` mode. | F1, H6 | Jobs paused or controlled in tests (like `pgtest`); a job's results equal PG's on the same fixture. |
| F4 [O3] | Collector `internal/storage/mssql` (`ingest.write_batch` TVP procs, `Sync` with explicit ids option, `LatestCounters`, `Classify`); `engine: sqlserver` enabled. | H9, H2 | `test/integration` outage/backfill/energy scenarios parameterised by backend and green on MSSQL; dead-letter bisect works with MSSQL errors. |
| F5 [O3] | `storage.Fanout` dual-write (primary/secondary sinks, own buffers, tag ids from the primary). | F4 | Secondary down for 1 h: primary unaffected, secondary catches up from its buffer; both fingerprints equal. |
| F6 [O3] | API `MssqlHistoryRepository`; api-ci engine matrix. | H10, F2 | e2e suite green for `DB_ENGINE=postgres` and `mssql` with identical JSON (energy strings, timestamps with microseconds, cursor order). |
| F7 [O3] | `emsdb backfill --all` (including raw `sample`, `counter_reading` full history) and `emsdb verify --full`, which also recomputes energy natively in scratch tables and compares it with the copied `energy_1m`; signed report file. | H5, F1 | On a seeded 1-year PG: counts, fingerprints and per-day energy totals equal; report saved. |
| F8 [O3] | Cutover and rollback runbook and a CI rehearsal script (section 11). | F5-F7 | The rehearsal ends with zero mismatches after flip and after rollback flip. |
| F9 [O3, conditional] | Monthly partitioning with a CCI archive tier, if H8 sizing requires it. | H8, F1 | Same conformance results; size reduction measured. |
| F10 [O3] | MSSQL backup/restore without Agent (`BACKUP ... WITH CHECKSUM`, keep 14, verified restore in CI), mirroring `docs/backup-restore.md`. | H6 | Restored DB passes `verify` against the original. |

### Parallel waves (at most 5 workers)

- **Wave 1:** H0, H1, H3, H9, H10.
- **Wave 2:** H2, H6, H8-sizing (needs H1 only).
- **Wave 3:** H4 and H5 (in parallel; agree on the H3 interfaces first).
- **Wave 4:** H7, H8-runbook.
- **Option 3 waves:** {F1, F4, F10} → {F2, F3, F5, F7} → {F6, F9} → F8.

## 10. CI changes

- New workflow `mssql-ci.yml`, triggered on `db/**`, `edge/collector/**` and the workflow file.
  - Job `mssql` (ubuntu) with two service containers:
    `timescale/timescaledb:2.32.1-pg17` and `mcr.microsoft.com/mssql/server:<matrix>`.
  - Matrix: `2019-latest` and `2022-latest`, with `MSSQL_PID=Express` so Express limits are what we
    test.
  - Environment: `ACCEPT_EULA=Y` and a throwaway CI-only SA password, used the same way as the
    existing `POSTGRES_PASSWORD: postgres` (an ephemeral container, not a secret).
  - Health check: `sqlcmd -C -Q "SELECT 1"`.
  - Steps:
    1. install go-sqlcmd;
    2. `bootstrap.sql`;
    3. migrations up/down/up/no-op up;
    4. `migrate -database sqlserver://... version` check;
    5. `go test -race ./internal/mssql/... ./internal/replicate/... ./internal/jobs/... ./test/conformance/...`
       with `EMS_TEST_DSN` and `EMS_TEST_MSSQL_DSN`;
    6. the sizing/perf test, behind `-tags sizing` and run only on `workflow_dispatch`.
- `collector-ci.yml`: build matrix adds `cmd/emsdb` (windows/amd64, linux/amd64). The Windows test job
  runs `go test ./...`; MSSQL tests skip without `EMS_TEST_MSSQL_DSN`.
- `api-ci.yml`: unchanged in option 2. In option 3 (F6) it gains an engine matrix with an MSSQL
  service container.
- `db-ci.yml`: unchanged in option 2. F10 adds an MSSQL backup/restore check.

## 11. Cutover path to option 3 (no data loss, rollback at every step)

1. **Hybrid running.** Option 2 in production; the history accumulates in MSSQL.
2. **Copy the application data once (small).** The `app` schema (users, sessions, audit, hierarchy and
   its revisions, library items, site settings; db-contract.md 3.5) is not carried by the sync
   streams, so in option 2 the MSSQL `app` tables stay empty. At cutover copy `app.*` from PG to MSSQL
   once (a few thousand rows at most), with `emsdb`-independent tooling, and compare row counts per
   table. Reset the identity sequences as in the flip step. Sessions need not be copied (users sign in
   again). Until this step the API's application half may already run on MSSQL (`MssqlAppRepositories`,
   Phase A task A15) against its own database.
3. **Backfill and verify (F7).**
   - `emsdb backfill --all` copies everything older than the hybrid start, including raw `sample`
     (90 d).
   - `emsdb verify --full`: per (table, tag, day) counts and fingerprints, energy totals per day from
     `energy_1d` in both engines, and a native T-SQL energy recompute compared row by row with PG's
     `energy_1m`.
   - The report is archived.
4. **Shadow (F5).**
   - The collector dual-writes, with PG as primary and MSSQL as secondary.
   - `emsdb jobs` computes energy and rollups natively in MSSQL.
   - `emsdb` streams switch from `replicate` to `verify`, so the daily fingerprints compare PG-native
     with MSSQL-native.
   - Run for at least 2 weeks with zero unexplained mismatches.
5. **Flip.**
   - Sequences: `ALTER SEQUENCE ... RESTART WITH max(id)+1`.
   - API `DB_ENGINE=mssql`.
   - The collector primary becomes MSSQL and the secondary PG (rollback path).
   - A stopped collector reads no meters, so readings of the restart are not recorded; meter counters
     keep counting, so energy totals catch up.
6. **Probation, then decommission.**
   - After N weeks: take a final `pg_dump` (archived with checksum), stop writing to PG, and turn off
     the TimescaleDB jobs.
   - `emsdb` keeps only the `jobs` role.

**Rollback.** Before step 6, flip the configuration back (collector primary and API engine). PG has
every row because it was written all along. Derived data in PG is recomputed by its own jobs; for long
probations run the documented `ems_compute_energy` plus CAGG refresh over the probation window. After
step 6, rollback means restoring the final dump plus a reverse `emsdb backfill` (target PG). The
`Source`/`Target` interfaces from H3 make that the same code.

## 12. Risks

| # | Risk | Mitigation |
|---|---|---|
| R1 | Unknown MSSQL version or edition | Baseline 2019 feature set; CI matrix 2019/2022 Express; open question Q1. |
| R2 | Express 10 GB cap | Measured sizing (H8), retention profile, 80 % alarm, F9 archive tier. |
| R3 | Pakistan reintroduces DST, or tz data differs between Windows and IANA | Day logic in one documented expression; `TestKarachiOffsetEqualsAtTimeZone`; contract note to update both engines together. |
| R4 | Late data older than the reconcile window | Weekly 35-day reconcile, `resync`/`verify` CLI, mismatch metric, runbook step after long outages. |
| R5 | Reports read during a sync | RCSI and single-transaction range apply: readers see old or new data, never a mix. |
| R6 | Cross-engine numeric differences | Exact types for energy and counts; averages compared with tolerance; integer form of the rollover threshold. |
| R7 | Collation, case and UUID ordering differences | BIN2 identifiers, `char(36)` event id, `TestEventCursorOrder`. |
| R8 | MERGE bugs and deadlocks | No MERGE; one writer; applock for compute jobs. |
| R9 | golang-migrate sqlserver cannot run `GO` batches | Own applier with golang-migrate-compatible state (the same decision as PG T26); CI checks the CLI version. |
| R10 | Lock escalation from big deletes blocks Power BI | `DELETE TOP (4000)` loops. |
| R11 | Secrets in DSN or logs | Programmatic connector, scrubbing, sentinel-password tests, Windows auth preferred. |
| R12 | Multi-site in one database: `tag.id` (PG serial per site) collides | One database per site (identical schema); cross-site reporting through views in a separate DB. Open question Q5. |
| R13 | Edge PC load (PG + Express + Power BI DirectQuery) | Express caps itself (1.4 GB buffer pool, 4 cores); recommend Power BI Import with scheduled refresh; `emsdb` cadences configurable. |
| R14 | Soak disturbance | `emsdb` is a separate binary; H9/H10 merge to main but ship only with the next collector release, after the soak sign-off. |
| R15 | Long MSSQL outage exceeds PG retention (90 d / 730 d) | Lag alarm at retention minus 7 d; `/healthz` 503 much earlier (15 min lag). |

## 13. Open questions for the client

1. SQL Server version and edition (Express / Standard / Enterprise), and whether it is an existing
   central instance managed by a DBA.
2. Location: on the edge PC or a central server? Network path, firewall and a TLS certificate for the
   SQL endpoint.
3. Who reads it: Power BI (Import or DirectQuery), other report tools, other applications? Do they
   need our API on SQL Server too?
4. Acceptable reporting latency: 1, 5 or 15 minutes.
5. One site or several sites in one SQL Server? Is a database per site acceptable?
6. How long is 1-minute history needed in SQL Server, compared with hourly/daily, which are kept
   forever?
7. Authentication policy: is Windows/AD (gMSA) available, or is SQL authentication allowed? Naming
   rules for logins, schemas and databases?
8. Who owns backups, patching (including Windows time-zone updates) and monitoring of the SQL Server?
9. Is option 3 (SQL Server only) expected, and when? Any HA requirement (Always On, failover cluster)?
10. Required report shapes: local time columns, kWh/kvarh, tariff periods (peak/off-peak), month-end
    meter readings?
11. Server collation and any mandated database options (recovery model, compatibility level).
