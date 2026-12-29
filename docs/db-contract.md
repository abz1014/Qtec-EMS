# Database contract (DB-neutral)

Reference for the canonical Q-Tech EMS schema. It binds PostgreSQL/TimescaleDB (PG, system of record,
migrations `db/migrations/0001..0006`) and Microsoft SQL Server (MSSQL, canonical for option 3,
migrations `db/mssql/migrations`, task H1). Plan: [sqlserver-hybrid-plan.md](sqlserver-hybrid-plan.md)
(section numbers below refer to it). MSSQL baseline: SQL Server 2019 feature set (2019, 2022, 2025 tested).

**SQL Server is frozen at version 15 (OD-09, 2026-12-14).** Everything in this contract about "both engines" describes the objects up to PG 0015 / MSSQL 0015. PostgreSQL objects added after that (new tables, new columns) have no SQL Server twin and are not listed here as mirrors; the parity tests (`TestSchemaParity`, `TestAppSchemaParity`) accept PG-only tables and columns and only fail when a SQL Server table or column is missing in PostgreSQL. Rules R1 and the mapping tables below apply to the frozen set only. When a client pays for SQL Server, the missing migrations are written in one batch and this note is removed.

Conformance tests live in `edge/collector/test/conformance` (plan section 8). Backends: `pg`,
`mssql-replica` (option 2), `mssql-native` (option 3). A rule is conformant when its tests pass on all
backends that exist in the phase. Tests marked `(H1)` are constraint/schema tests of task H1; their names
are proposed here and are the names H1 must use. Names without a mark are listed in plan section 8.

## 1. Rules

| # | Rule | PG | MSSQL | Conformance test |
|---|---|---|---|---|
| R1 | Object and column names identical in both engines. MSSQL always brackets `[key]` (`KEY` is reserved). | native | native | `TestSchemaParity` (H1): compares `information_schema` table/column names of both engines |
| R2 | Every timestamp is UTC, microsecond precision. No `datetimeoffset` in tables. Local time only in `rpt` views. | `timestamptz` | `datetime2(6)` (UTC) | `TestTimestampMicrosecondRoundTrip` (H1) |
| R3 | Reporting day = calendar day in `Asia/Karachi` (fixed +05:00, no DST since 2009; contract valid from 2010). Hour buckets are plain UTC hours. | `time_bucket('1 day', t, 'Asia/Karachi')` | `DATEADD(hour,-5, CAST(CAST(DATEADD(hour,5,t) AS date) AS datetime2(6)))` | `TestKarachiOffsetEqualsAtTimeZone` (every day 2010-2040), `TestDailyBucketBoundaryKarachi` |
| R3a | `AT TIME ZONE 'Pakistan Standard Time'` only where row counts are small (month boundaries, `rpt` local columns). | n/a | `AT TIME ZONE` | `TestKarachiOffsetEqualsAtTimeZone` |
| R4 | Identifiers (`site.id`, `device.id`, `tag.key`, `event.kind`) are case-sensitive, code-point ordered. `ORDER BY` on identifiers is binary; PG queries needing the same order use `COLLATE "C"`. Free text (`name`) is not binary. | `text` | `varchar(n) COLLATE Latin1_General_100_BIN2`; free text `nvarchar(n)` | `TestIdentifierCaseSensitive` (H1: BIN2 case-sensitive uniqueness of `device.id`), `TestEventCursorOrder` |
| R5 | `event.id` is lowercase hex UUID text; MSSQL `uniqueidentifier` is not used (different byte-group sort). Cursor `(time, id)` order identical. | `uuid` | `char(36) COLLATE Latin1_General_100_BIN2` + CHECK on format | `TestEventCursorOrder`, `TestEventIdFormatCheck` (H1) |
| R6 | JSON is stored as PG's normalised `jsonb::text`; keys read as text (`->>` / `JSON_VALUE`). | `jsonb` | `nvarchar(max)` + `CHECK (ISJSON(col) = 1)` | `TestJsonCheckRejectsInvalid` (H1), `TestNonNumericModulusIsReset`, `TestRollover` |
| R7 | Exact numerics for energy and counts; averages compared with relative tolerance 1e-9; counts, min/max, energy compared exactly. | `numeric(20,0)`, `double precision`, `integer` | `decimal(20,0)`, `float(53)`, `int` | `TestDailyEnergyEqualsCounterDelta`, `TestWeightedAverage`, `TestRollover` (64-bit modulus edge) |
| R8 | Generated ids: `serial`/`bigserial` map to `int`/`bigint` with a sequence default (`NEXT VALUE FOR dbo.<t>_id_seq`). Explicit id values are accepted without `IDENTITY_INSERT`. Option 3 cutover: `ALTER SEQUENCE ... RESTART WITH max+1`. | `serial`, `bigserial` | `int`/`bigint` + `SEQUENCE` default | `TestExplicitIdInsertAccepted` (H1), `TestSequenceRestartAfterBackfill` (F8 rehearsal) |
| R9 | Codes: quality 0/1/2/3/4 and energy status 0/1/2/3 mean the same in both engines (section 2). CHECKs carried over; PG boolean-equality checks rewritten as explicit OR forms in MSSQL. | CHECK | CHECK | `TestQualityCheckRejectsStale` (H1: quality 1 rejected), `TestSampleAvgNGoodCoupling` (H1), `TestEnergyStatusDeltaChecks` (H1: status 2 with delta rejected), `TestResetIsFlaggedNotSpike`, `TestBadQualityIgnored` |
| R10 | Writes are idempotent by primary key. No `MERGE`. | `ON CONFLICT DO NOTHING` / `DO UPDATE` | `INSERT ... WHERE NOT EXISTS` (`UPDLOCK, HOLDLOCK`) inside a proc; `UPDATE` then `INSERT` for upserts | `TestIdempotent`, `TestReplayIdempotent` |
| R11 | Energy interval semantics (seed, pairing, status, bucket ownership, rollover, modulus validation) are identical. **Exception since PostgreSQL migration 0021 (C-2, OD-03): a gap is spread per minute on PostgreSQL only; SQL Server is frozen at 0015 and keeps one row per gap, so the two engines now differ for gaps. `n_gap` is a count of estimated minutes on PostgreSQL and of gaps on SQL Server, and report gap-bucket counts rise on PostgreSQL.** | `ems_compute_energy` plpgsql | `ems_compute_energy` T-SQL (option 3) | `TestDailyEnergyEqualsCounterDelta`, `TestResetIsFlaggedNotSpike`, `TestGapSingleRowAndBackfill`, `TestRollover`, `TestNonNumericModulusIsReset`, `TestBadQualityIgnored`, `TestIdempotent`, `TestRecomputeChangesPropagate` (replica), `TestStaleRowsRemovedWhenWindowEmpty` (F1) |
| R12 | Rollups: weighted average `SUM(avg*n_good)/NULLIF(SUM(n_good),0)`; `n_minutes` = number of 1-minute rows. | CAGG | table, filled by sync (option 2) or `ems_refresh_sample_rollups` (option 3) | `TestWeightedAverage`, `TestRecomputeChangesPropagate` |
| R13 | Query layer semantics: resolution choice, grain, `complete` flag, unknown grain raises an error. | plpgsql | inline TVF (option 3) | `TestTrendResolution`, `TestEnergyDailyMatchesFixture`, `TestTrendPerformance` (525,600 rows, < 2 s), `TestUnknownGrainErrors` |
| R14 | Replica fidelity (option 2): after sync, MSSQL equals PG, including deletions and late data. | n/a | `emsdb` | `TestRecomputeChangesPropagate`, `TestLateDataReconciled`, `TestTargetOutageResume`, `TestSourceOutageResume`, `TestReplayIdempotent` |
| R15 | Retention defaults identical (section 6). | policies | `ops.retention_policy` | `TestRetentionBatchesBelowEscalation` (H6: batches <= 4000, rows older than policy only) |

## 2. Codes

Quality (`sample.quality`, `counter_reading.quality`, `sample_1m.quality`):

| Code | Name | Meaning | Stored |
|---|---|---|---|
| 0 | good | value read and passed all checks | yes |
| 1 | stale | exists only in the collector's live cache, computed on read | **never** (CHECK excludes it) |
| 2 | comm_fail | device/connection unreachable; value NULL | yes |
| 3 | bad_value | sentinel / NaN / Inf / out of range; value NULL | yes |
| 4 | config_error | tag could not be read (e.g. rejected register); value NULL | yes |

For `sample_1m.quality`: worst/representative quality of the minute. Stored CHECK: `quality IN (0,2,3,4)`.

Energy status (`energy_1m.status`; hourly/daily `energy` sums status 0, 1, 3 only):

| Code | Name | Meaning | `delta` |
|---|---|---|---|
| 0 | ok | consecutive minute slots, `delta = cur - prev` | not NULL |
| 1 | gap | slots missing in between. PostgreSQL from migration 0021 (OD-03): one row per gap minute, `span_minutes` = 1, the counter difference spread evenly in whole units (rollover and reset gaps excepted); a gap in which the counter did not move is ONE status 0 row over the whole span (measured zero, minutes counted as coverage by `ems_energy`); PostgreSQL before 0021 and SQL Server: whole delta on the first bucket, `span_minutes` = minutes covered | not NULL |
| 2 | reset | counter went backwards, no valid rollover; flagged, no energy (no spike) | NULL |
| 3 | rollover | counter wrapped at `tag.meta.rollover_modulus` (drop > modulus/2): `cur + modulus - prev` | not NULL |

Rollover condition (all): `c < p`, `modulus > 0`, `p < modulus`, `c < modulus`, `2*(p - c) > modulus`
(integer form of `> modulus/2`). Modulus is valid only when the meta text matches `^[0-9]{1,20}$`
(MSSQL: length 1-20 and `NOT LIKE '%[^0-9]%'`); otherwise it counts as "no modulus".
Tests: `TestRollover`, `TestNonNumericModulusIsReset`, `TestResetIsFlaggedNotSpike`.

## 3. Mapping: every PG object of migrations 0001-0006

Type mapping used below (rules R2, R4-R8): `text` id/key -> `varchar(n) BIN2`; free `text` -> `nvarchar(n)`;
`timestamptz` -> `datetime2(6)`; `jsonb` -> `nvarchar(max)` + ISJSON; `boolean` -> `bit`; `smallint` ->
`smallint`; `integer` -> `int`; `double precision` -> `float(53)`; `numeric(20,0)` -> `decimal(20,0)`.
`n` values are the canonical lengths; `varchar(64)` for ids/keys unless stated. "Opt 2" / "Opt 3" =
how the MSSQL object is populated (plan 4.2). Items marked **(added)** are PG objects absent from the
plan's 4.2 table.

### 3.1 Tables

| Migration | PG object | Column / constraint (PG type) | MSSQL canonical | Opt 2 | Opt 3 |
|---|---|---|---|---|---|
| 0001 | `site` | table | `dbo.site` | meta upsert | collector `Sync` |
| | | `id text PK` | `id varchar(64) BIN2 PK` | | |
| | | `name text NOT NULL` | `name nvarchar(200) NOT NULL` | | |
| | | `timezone text NOT NULL DEFAULT 'Asia/Karachi'` | `timezone varchar(64) NOT NULL DEFAULT 'Asia/Karachi'` | | |
| | | `created_at timestamptz NOT NULL DEFAULT now()` | `created_at datetime2(6) NOT NULL DEFAULT SYSUTCDATETIME()` | | |
| 0001 | `device` | table | `dbo.device` | meta upsert, never delete | collector `Sync` |
| | | `id text PK` | `id varchar(64) BIN2 PK` | | |
| | | `site_id text NOT NULL FK site(id)` | `site_id varchar(64) BIN2 NOT NULL FK dbo.site(id)` | | |
| | | `name text NOT NULL` | `name nvarchar(200) NOT NULL` | | |
| | | `template text NOT NULL` | `template varchar(64) NOT NULL` (**added** detail) | | |
| | | `unit_id smallint NOT NULL` | `unit_id smallint NOT NULL` | | |
| | | `connection text NOT NULL` | `connection nvarchar(200) NOT NULL` (**added** detail) | | |
| | | `enabled boolean NOT NULL DEFAULT true` | `enabled bit NOT NULL DEFAULT 1` | | |
| | | `meta jsonb NOT NULL DEFAULT '{}'` | `meta nvarchar(max) NOT NULL DEFAULT '{}'` + `CHECK ISJSON(meta)=1` | | |
| 0001 | `tag` | table | `dbo.tag` | meta upsert, explicit id | collector `Sync` (sequence) |
| | | `id serial PK` | `id int PK DEFAULT NEXT VALUE FOR dbo.tag_id_seq` | | |
| | | `device_id text NOT NULL FK device(id)` | `device_id varchar(64) BIN2 NOT NULL FK dbo.device(id)` | | |
| | | `key text NOT NULL` | `[key] varchar(64) BIN2 NOT NULL` | | |
| | | `unit text` | `unit varchar(32) NULL` | | |
| | | `is_counter boolean NOT NULL DEFAULT false` | `is_counter bit NOT NULL DEFAULT 0` | | |
| | | `meta jsonb NOT NULL DEFAULT '{}'` | `meta nvarchar(max)` + ISJSON | | |
| | | `UNIQUE (device_id, key)` | `UNIQUE (device_id, [key])` | | |
| 0001 | `sample` (hypertable, by_range time) | table | `dbo.sample` | **empty** | collector writer |
| | | `time timestamptz NOT NULL` | `time datetime2(6) NOT NULL` | | |
| | | `tag_id integer NOT NULL FK tag(id)` | `tag_id int NOT NULL FK dbo.tag(id)` | | |
| | | `value double precision` | `value float(53) NULL` | | |
| | | `quality smallint NOT NULL` | `quality smallint NOT NULL` | | |
| | | `PK (tag_id, time)` | `PK CLUSTERED (tag_id, time)`, `DATA_COMPRESSION = PAGE` | | |
| | | `sample_quality_check CHECK quality IN (0,2,3,4)` | same name and CHECK | | |
| 0001 | `counter_reading` (hypertable) | table | `dbo.counter_reading` | append stream | collector writer |
| | | `time timestamptz NOT NULL` | `time datetime2(6) NOT NULL` | | |
| | | `tag_id integer NOT NULL FK tag(id)` | `tag_id int NOT NULL FK dbo.tag(id)` | | |
| | | `value numeric(20,0)` | `value decimal(20,0) NULL` | | |
| | | `quality smallint NOT NULL` | `quality smallint NOT NULL` | | |
| | | `PK (tag_id, time)` | `PK CLUSTERED (tag_id, time)`, PAGE | | |
| | | `counter_reading_quality_check CHECK quality IN (0,2,3,4)` | same | | |
| 0001 | `event` (hypertable) | table | `dbo.event` | append stream | collector writer |
| | | `id uuid NOT NULL` | `id char(36) BIN2 NOT NULL` + CHECK lowercase hex 8-4-4-4-12 | | |
| | | `time timestamptz NOT NULL` | `time datetime2(6) NOT NULL` | | |
| | | `device_id text NULL FK device(id)` | `device_id varchar(64) BIN2 NULL FK dbo.device(id)` | | |
| | | `kind text NOT NULL` | `kind varchar(64) BIN2 NOT NULL` | | |
| | | `detail jsonb NOT NULL DEFAULT '{}'` | `detail nvarchar(max) NOT NULL DEFAULT '{}'` + ISJSON | | |
| | | `PK (id, time)` | `PK (id, time)` | | |
| 0001 **(added)** | index `event_device_time_idx (device_id, time DESC)` | | `IX event_device_time_idx (device_id, time DESC)` | | |
| 0002 | `sample_1m` (hypertable, 7 d chunks) | table | `dbo.sample_1m` | append stream | collector writer; retention proc |
| | | `bucket timestamptz NOT NULL` | `bucket datetime2(6) NOT NULL` | | |
| | | `tag_id integer NOT NULL FK tag(id)` | `tag_id int NOT NULL FK dbo.tag(id)` | | |
| | | `avg`, `min`, `max double precision` | `[avg]`, `[min]`, `[max] float(53) NULL` (bracketed) | | |
| | | `n_good integer NOT NULL`, `n_total integer NOT NULL` | `int NOT NULL` | | |
| | | `quality smallint NOT NULL` | `smallint NOT NULL` | | |
| | | `PK (tag_id, bucket)` | `PK CLUSTERED (tag_id, bucket)`, PAGE | | |
| | | `sample_1m_quality_check` quality IN (0,2,3,4) | same | | |
| | | `sample_1m_counts_check` n_good >= 0 AND n_good <= n_total | same | | |
| | | `sample_1m_avg_null_check` (n_good = 0) = (avg IS NULL) | `((n_good = 0 AND avg IS NULL) OR (n_good <> 0 AND avg IS NOT NULL))` | | |
| | | `sample_1m_minmax_null_check` avg/min/max null together | `((avg IS NULL AND min IS NULL AND max IS NULL) OR (avg IS NOT NULL AND min IS NOT NULL AND max IS NOT NULL))` | | |
| 0002 | CAGG `sample_1h` (`time_bucket('1 hour')`, real-time) | `bucket`, `tag_id`, `avg` (weighted), `min`, `max`, `n_good` (sum), `n_total` (sum), `n_minutes` (count) | table `dbo.sample_1h`, PK `(tag_id, bucket)`, same columns; `n_good`,`n_total` `bigint`, `n_minutes` `bigint` | range-replace copy | `ems_refresh_sample_rollups` |
| 0002 | CAGG `sample_1d` (`time_bucket('1 day', bucket, 'Asia/Karachi')`) | same columns | table `dbo.sample_1d`, bucket by R3 expression | range-replace copy | same |
| 0003 | `energy_1m` (hypertable, 7 d chunks) | table | `dbo.energy_1m` | range-replace copy | `ems_compute_energy` |
| | | `bucket timestamptz NOT NULL` | `bucket datetime2(6) NOT NULL` | | |
| | | `tag_id integer NOT NULL FK tag(id)` | `tag_id int NOT NULL FK dbo.tag(id)` | | |
| | | `delta numeric(20,0)` | `delta decimal(20,0) NULL` | | |
| | | `span_minutes integer NOT NULL` | `int NOT NULL` | | |
| | | `status smallint NOT NULL` | `smallint NOT NULL` | | |
| | | `prev_value`, `cur_value numeric(20,0)` | `decimal(20,0) NULL` | | |
| | | `prev_time`, `cur_time timestamptz` | `datetime2(6) NULL` | | |
| | | `PK (tag_id, bucket)` | `PK CLUSTERED (tag_id, bucket)`, PAGE | | |
| | | `energy_1m_status_check` status IN (0,1,2,3) | same | | |
| | | `energy_1m_reset_null_delta` status <> 2 OR delta IS NULL | `(status <> 2 OR delta IS NULL)` | | |
| | | `energy_1m_delta_present` status = 2 OR delta IS NOT NULL | `(status = 2 OR delta IS NOT NULL)` | | |
| 0003 | CAGG `energy_1h` (`time_bucket('1 hour')`) | `bucket`, `tag_id`, `energy` (sum delta, status 0,1,3), `n_ok`, `n_gap`, `n_reset` (counts of status 0/1/2), `minutes` (sum span_minutes) | table `dbo.energy_1h`, PK `(tag_id, bucket)`; `energy decimal(38,0)`, counts/minutes `bigint` | range-replace copy | refreshed inside `ems_compute_energy` |
| 0003 | CAGG `energy_1d` (Karachi days) | same columns | table `dbo.energy_1d` | range-replace copy | same |
| 0005 | `config_revision` | table | `dbo.config_revision` | sync, insert by id if missing | collector `Sync` |
| | | `id bigserial PK` | `id bigint PK DEFAULT NEXT VALUE FOR dbo.config_revision_id_seq` | | |
| | | `site_id text NOT NULL FK site(id)` | `site_id varchar(64) BIN2 NOT NULL FK dbo.site(id)` | | |
| | | `sha256 text NOT NULL` (not unique) | `sha256 char(64) NOT NULL` (not unique) | | |
| | | `spec jsonb NOT NULL` | `spec nvarchar(max) NOT NULL` + ISJSON | | |
| | | `first_applied_at timestamptz NOT NULL DEFAULT now()` | `first_applied_at datetime2(6) NOT NULL DEFAULT SYSUTCDATETIME()` | | |
| 0005 | index `config_revision_site_idx (site_id, id DESC)` | | `IX config_revision_site_idx (site_id, id DESC)` | | |
| 0001 **(added)** | PG extension `timescaledb` | `CREATE EXTENSION` | not applicable | | |
| T26 (db/README) **(added)** | `schema_migrations` (not in 0001-0006, created by applier) | `version bigint PK, dirty boolean` | `dbo.schema_migrations(version bigint PK, dirty bit NOT NULL)` | H1 | same |

Type notes: `n_good`/`n_total` in the CAGGs are PG `bigint` (sum of integer); the energy sums are PG
`numeric` (unbounded) and map to `decimal(38,0)` (exact, same values). Columns marked "detail" were not in the
plan's table and are fixed here; H1 may adjust only lengths, never types or nullability.

H1 notes: `template`, `unit`, `sha256` carry the BIN2 collation like other identifiers. H1 added the index `event_time_id_idx (time, id)` (keyset cursor of the event stream) and named the other secondary indexes like PostgreSQL (`event_device_time_idx`, `config_revision_site_idx`).

### 3.2 Functions, procedures, views

| Migration | PG object | MSSQL canonical | Opt 2 | Opt 3 |
|---|---|---|---|---|
| 0003/0006 | `ems_compute_energy(p_from timestamptz, p_to timestamptz) returns integer` (0006 body: advisory lock, bucket ownership, modulus validation) | `dbo.ems_compute_energy(@from datetime2(6), @to datetime2(6))` proc returning row count, applock `ems_compute_energy` | not built (PG computes) | built (F1) |
| 0003 **(added)** | `ems_energy_recent_job(job_id integer, config jsonb)` procedure: `ems_compute_energy(now() - 2 h, now())` | `emsdb jobs` entry `ems_energy_recent` (every 5 min, last 2 h), logged in `ops.job_run` | n/a | F3 |
| 0003 **(added)** | `ems_energy_backfill_job(job_id integer, config jsonb)` procedure: `ems_compute_energy(now() - 8 d, now())` | `emsdb jobs` entry `ems_energy_backfill` (daily, last 8 d) | n/a | F3 |
| 0004 | `ems_trend(p_tag_id integer, p_from timestamptz, p_to timestamptz, p_max_points integer DEFAULT 2000)` | `dbo.ems_trend(@tag_id int, @from datetime2(6), @to datetime2(6), @max_points int = 2000)` inline TVF | not built | F2 |
| 0004 | `ems_energy(p_tag_ids integer[], p_from timestamptz, p_to timestamptz, p_grain text)` | `dbo.ems_energy(@tag_ids nvarchar(max) /* JSON array */, @from datetime2(6), @to datetime2(6), @grain varchar(16))` inline TVF | not built | F2 |
| 0004 | view `energy_daily_v` | `dbo.energy_daily_v` (same columns) plus `rpt.energy_daily` | built (H1) | unchanged |
| 0004 **(added)** | `COMMENT ON FUNCTION ems_trend`, `ems_energy`; `COMMENT ON VIEW energy_daily_v` | `MS_Description` extended properties (optional) | optional | optional |

Signatures (return columns, in order; same names and meaning in both engines):

| Function | Returns |
|---|---|
| `ems_trend` | `ts` (datetime2(6)), `avg` float(53), `min` float(53), `max` float(53), `n_good` bigint, `resolution` text (`'1m'`, `'1h'` or `'1d'`) |
| `ems_energy` | `tag_id` int, `ts`, `energy` decimal, `n_ok` bigint, `n_gap` bigint, `n_reset` bigint, `minutes` bigint, `expected_minutes` bigint, `complete` bit/boolean |
| `energy_daily_v` | `tag_id`, `tag_key`, `unit`, `device_id`, `device_name`, `day`, `energy`, `energy_kwh` (PostgreSQL: `ems_counter_to_kwh(unit, energy)`, so unit `Wh`: energy/1000, `kWh`: energy, `MWh`: energy x 1000, any other unit NULL; the frozen SQL Server view stays Wh-only, so kWh and MWh meters give NULL there), `energy_kvarh` (unit `VARh`: energy/1000), `n_ok`, `n_gap`, `n_reset`, `minutes` |

Semantics (tests: `TestTrendResolution`, `TestEnergyDailyMatchesFixture`, `TestUnknownGrainErrors`):
- `ems_trend`: span <= 2 d -> `1m`; <= 60 d -> `1h`; else `1d`. Steps up to the next coarser resolution while
  `span / unit > max_points` (`max_points` NULL -> 2000, minimum 1). Span <= 0 returns no rows. Lower bound floored
  to the resolution (Karachi day for `1d`), upper bound exclusive. Ordered by `ts`.
- `ems_energy`: grain `hour` (`energy_1h`), `day` (`energy_1d`), `month` (`energy_1d` summed per Karachi month); any
  other grain raises an error (PG `invalid_parameter_value`; MSSQL conversion error). `complete` = no reset, no gap
  and `minutes = expected_minutes`, where expected = whole minutes of the bucket clipped to `[from, to]` and to now
  (`now()` -> `SYSUTCDATETIME()`), minimum 0. Buckets without energy rows are not returned.
- Rollover threshold, ownership and seed rules: section 2 and plan section 6.

### 3.3 Policies, jobs, locks

| Migration | PG object | Setting | MSSQL canonical | Opt 2 | Opt 3 |
|---|---|---|---|---|---|
| 0002 | CAGG policy `sample_1h` | start 35 d, end 1 h, every 15 min | `emsdb` stream (range-replace, last 3 h, 5 min) / job `sample_rollup_recent` | replicate | job (hourly 35 d `sample_rollup_policy`) |
| 0002 | CAGG policy `sample_1d` | start 35 d, end 1 h, every 1 h | stream (current + previous Karachi day, 15 min) | replicate | same job |
| 0002 | columnstore policy `sample` | after 7 d; segmentby `tag_id`, orderby `time DESC` | PAGE compression on clustered PK (plan 4.3); CCI archive tier = F9 | PAGE | F9 if needed |
| 0002 | columnstore policy `sample_1m` | after 7 d; segmentby `tag_id`, orderby `bucket DESC` | PAGE | PAGE | F9 |
| 0002 | retention `sample` | 90 d | `ops.retention_policy('sample', 90)` | table empty | `ops.apply_retention` |
| 0002 | retention `sample_1m` | 730 d | `ops.retention_policy('sample_1m', 730)` (Express profile 180) | daily by `emsdb jobs` | same |
| 0003 | job `ems_energy_recent_job` | every 5 min | see 3.2 | n/a | F3 |
| 0003 | job `ems_energy_backfill_job` | every 1 day | see 3.2 | n/a | F3 |
| 0003 | CAGG policy `energy_1h` | start 35 d, end 1 h, every 15 min | stream (last 3 h, 5 min) | replicate | inside `ems_compute_energy` |
| 0003 | CAGG policy `energy_1d` | start 35 d, end 1 h, every 1 h | stream (2 Karachi days, 15 min) | replicate | inside `ems_compute_energy` |
| 0003 | columnstore policy `counter_reading` | after 7 d; segmentby `tag_id`, orderby `time DESC` | PAGE | PAGE | F9 |
| 0003 | columnstore policy `energy_1m` | after 7 d; segmentby `tag_id`, orderby `bucket DESC` | PAGE | PAGE | F9 |
| 0003 | no retention for `counter_reading`, `energy_1m`, `energy_1h`, `energy_1d` | forever | `ops.retention_policy` rows absent or `keep_days = NULL` | - | - |
| 0006 | `pg_advisory_xact_lock(297650028545)` (0x454D530001) in `ems_compute_energy` | serialises runs | `sp_getapplock @Resource='ems_compute_energy', @LockMode='Exclusive', @LockOwner='Transaction'` | n/a | F1 |
| 0006 **(added)** | bucket ownership rule: run over `[p_from, p_to)` owns `energy_1m` rows with `floor(p_from) <= bucket < p_to AND cur_time < p_to` (all tags): deleted and regenerated; seed row before `floor(p_from)` and a last row ending beyond `p_to` are not owned | | same rule | n/a | F1 (`TestStaleRowsRemovedWhenWindowEmpty`) |

PG-only objects with no MSSQL counterpart: hypertable chunking (`create_hypertable`), `timescaledb` extension,
`add_job`. They are covered by `test/dbschema` and are not part of the contract.

### 3.4 Objects added by MSSQL only (not PG)

`sync.*` (state, stage, TVP types, procs), `rpt.*` (report views), `ops.*` (`job_run`, `retention_policy`,
`apply_retention`): see plan sections 4.2, 5 and 6. They carry no PG equivalent.

### 3.5 app schema mapping (migrations PG 0007 / MSSQL 0008)

API-owned tables in schema `app` (EMS-DOC-003 AD-A1 to AD-A4). The collector never writes them. In hybrid option 2 the
MSSQL `app` tables stay empty (sync streams do not carry them); at the option 3 cutover `app.*` is copied once (small).
`down` drops the whole schema and its data. Hierarchy `kind` is structural only: no load-type enums. SQL never reads
inside the JSON columns. Test: `TestAppSchemaColumnTypes`, `TestAppSchemaConstraints`, `TestAppRolePermissions`,
`TestAppSchemaParity` (`edge/collector/test/mssqlschema`).

| PG (`app.`) | MSSQL (`app.`) |
|---|---|
| `app_user`: `id uuid PK`, `username text UNIQUE`, `display_name text`, `role text CHECK IN (viewer, operator, engineer, admin)`, `password_hash text`, `disabled boolean`, `failed_count integer`, `locked_until`, `password_changed_at`, `created_at timestamptz` | `id char(36) BIN2` + lowercase-hex CHECK, `username varchar(64) BIN2 UNIQUE`, `display_name nvarchar(200)`, `role varchar(16) BIN2` + same CHECK, `password_hash varchar(255)`, `disabled bit`, `failed_count int`, the three times `datetime2(6)` |
| `user_session`: `id uuid PK`, `user_id uuid FK app_user ON DELETE CASCADE`, `token_hash char(64) UNIQUE` (lowercase hex sha256), `created_at`, `last_seen_at`, `expires_at timestamptz`, `ip`, `user_agent text` | `id`, `user_id char(36) BIN2`, `token_hash char(64) BIN2 UNIQUE` + hex CHECK, `datetime2(6)`, `ip varchar(64)`, `user_agent nvarchar(400)` |
| `audit_event`: `id bigserial`, `time timestamptz`, `actor_id uuid` (no FK), `actor_name`, `action`, `target_type`, `target_id`, `ip text`, `detail jsonb`; index `(time DESC)` | `id bigint DEFAULT NEXT VALUE FOR app.audit_event_id_seq`, `[time] datetime2(6)`, `actor_id char(36)`, `varchar BIN2` / `nvarchar(200)` text columns, `detail nvarchar(max)` + ISJSON |
| `hierarchy_node`: `PK (site_id, id)`, `parent_id` (composite self FK), `kind CHECK IN (site, area, feeder, meter)` (widened by `supply`, `transformer` in 3.7), `device_id FK device`, `CHECK ((kind='meter') = (device_id IS NOT NULL))`, `CHECK ((kind='site') = (parent_id IS NULL))`, `is_total boolean` (meters only), `sort_order`, `path` (<= 850), `depth`; `UNIQUE (site_id, path)`, `UNIQUE (device_id) WHERE device_id IS NOT NULL`, index `(site_id, path)` | same names; `varchar(n) BIN2` identifiers, `path varchar(850) BIN2`, `is_total bit`; the two boolean-equality CHECKs rewritten as OR forms (R9); filtered unique index on `device_id` |
| `hierarchy_revision`: `id bigserial`, `site_id FK`, `sha256 text`, `doc jsonb`, `created_by text`, `created_at`; index `(site_id, id DESC)` | `id bigint` sequence default (`app.hierarchy_revision_id_seq`), `sha256 char(64) BIN2`, `doc nvarchar(max)` + ISJSON, `created_by nvarchar(200)` |
| `library_item`: `id uuid PK`, `kind CHECK IN (dashboard, trend, report, alarm_view)`, `scope CHECK IN (shared, private)`, `owner_id uuid FK app_user`, `site_id FK`, `name`, `folder`, `doc jsonb`, `schema_version smallint`, `revision integer >= 1`, `created_at`, `updated_at`, `deleted_at`; index `(kind, site_id, scope, owner_id)` | `id`, `owner_id char(36) BIN2`, `kind varchar(32)`, `scope varchar(16)`, `name`/`folder nvarchar(200)`, `doc nvarchar(max)` + ISJSON, `smallint`, `int`, `datetime2(6)` |
| `site_setting`: `PK (site_id, key)`, `value jsonb CHECK object or array`, `updated_at` (`contract_mdi_kw`, `emission_factor_kg_per_kwh`) | `[key] varchar(64) BIN2`, `value nvarchar(max)` + ISJSON (a bare scalar such as `1500` is not valid for ISJSON, so values are objects like `{"v": 1500}`) |
| `alarm_rule`: `id uuid PK`, `site_id FK`, `kind CHECK IN (voltage_ln, frequency, power_factor, demand_mdi, comm_loss)`, `scope_node_id text ''` (whole site), `enabled`, `priority CHECK IN (high, medium, low)`, `params jsonb`, `raise_delay_s`, `clear_delay_s`, `updated_at`; `UNIQUE (site_id, kind, scope_node_id)`. `alarm`: `id uuid PK`, `site_id FK`, `rule_id` (no FK), `kind`, `device_id text ''`, `priority`, `state CHECK IN (active, cleared)`, `started_at`, `cleared_at`, `peak_value`, `last_value`, `threshold double precision`, `unit`, `tag_key`, `direction CHECK IN (low, high, lost)`, `detail jsonb`, `acknowledged_at`, `acknowledged_by`, `ack_note`; indexes `(site_id, started_at DESC, id DESC)`, `(site_id, state)`, unique `(site_id, kind, device_id) WHERE state = 'active'` (PG 0008 / MSSQL 0009) | same names; `id`/`rule_id char(36) BIN2` + hex CHECK, identifiers `varchar BIN2`, `enabled bit`, `params`/`detail nvarchar(max)` + ISJSON, `float` values, `datetime2(6)`, `acknowledged_by nvarchar(200)`, `ack_note nvarchar(500)`; filtered unique index; the schema-level grant of 0008 covers both tables |
| NOLOGIN role `ems_app_rw`: DML on `app.*` and its sequences, SELECT on the history tables and views, EXECUTE on `ems_trend`, `ems_energy`. Created if missing (cluster-wide, survives `down`, which revokes everything). No login or password in migrations: deployment grants the role to the API login. | database role `ems_app_role`: DML on schema `app`, UPDATE on its two sequences, SELECT on the `dbo` history objects (not `schema_migrations`, `sync.*`, `ops.*`). Dropped by `down`. Deployment adds the API user to it. |

Portable SQL for the app repositories: no `ON CONFLICT`, no arrays (pass lists as JSON), ids generated by the API.

### 3.6 Alarm model v2 (migrations PG 0009 / MSSQL 0010, plan rev 3 AD-B13)

Extends the W5 tables in place; additive, forward-only in production (the `down` files document data loss). SQL never reads
inside JSON, so W5 rows get no `doc` (the API synthesises it from `params`). Mirrors apply to both dialects with the usual type
mapping (3.5). Test: `TestAppSchemaColumnTypes`, `TestAppSchemaConstraints`, `TestAppSchemaParity`.

| Object | Change |
|---|---|
| `alarm_rule` | add `name`, `category` (CHECK power_quality, energy, asset, diagnostics, system_health, general), `doc` (JSON, NULL for W5 rows), `is_system_override`, `revision`, `created_by`, `created_at`, `deleted_at`. `kind` CHECK widened by threshold, rate_of_change, stale, data_health, counter_reset, system, pf_min, derived_threshold; `priority` CHECK widened by `info`. Unique `(site_id, kind, scope_node_id)` replaced by a partial unique index `alarm_rule_legacy_scope_key` that applies only to doc-less rows (`doc IS NULL AND deleted_at IS NULL`), so W5 behaviour (409 on a duplicate) is kept; index `(site_id, enabled)` |
| `alarm` | add `level` (`''`, hihi, hi, lo, lolo), `category`, `rule_revision`, **`extreme_value`**, `extreme_at`, **`extreme_phase`** (L1, L2, L3 or NULL), `last_pickup_at`, `shelved_until`, `shelved_by`, `shelve_note`, `suppressed`, `incident_id` (no FK), `chattering`, `revision`; same `kind`/`priority` widening. Backfill: `extreme_value = peak_value`, `last_pickup_at = started_at`, `category` by kind. `alarm_active_key` becomes unique `(rule_id, device_id, level) WHERE state = 'active'`; new indexes `(site_id, state, acknowledged_at, priority)` and `(last_pickup_at DESC)`. `peak_value` stays (W5 code still writes it) |
| `alarm_transition` (new) | `id` bigserial / sequence `app.alarm_transition_id_seq`, `alarm_id` FK `alarm` ON DELETE CASCADE, `site_id` FK, `time`, `kind` (pickup, dropout, ack, shelve, unshelve, extreme, suppress, unsuppress), `value`, `actor_id` (no FK), `actor_name`, `note` (<= 500); indexes `(time DESC)`, `(alarm_id, time DESC)`, `(site_id, time DESC)` |
| `incident` (new) | `id` uuid, `site_id` FK, `signature`, `category`, `title`, `started_at`, `ended_at`, `max_priority`, `alarm_count`, `device_count`; indexes `(site_id, started_at DESC)`, `(ended_at)` |
| `system_setting` (new) | `key` PK, `value` JSON (object or array, e.g. `{"v": 730}`), `updated_by`, `updated_at` |
| `audit_event` | new indexes `(action, time DESC)`, `(actor_name, time DESC)` |

Checklist: every new column and table above has a type test (MSSQL) and a CHECK or unique test; the PG and MSSQL column names match
(`TestAppSchemaParity`, now 12 app tables); `ems_app_rw` / `ems_app_role` cover the new tables and the new sequence.

### 3.7 Hierarchy diagram nodes (migrations PG 0010 / MSSQL 0011, task A2a)

Stores the one-line-diagram additions of the hierarchy document (contracts `hierarchy.ts`). Additive; `up` is safe on existing data.
Mirrors apply to both dialects with the usual type mapping (3.5). Tests: `TestAppSchemaColumnTypes`, `TestAppSchemaConstraints`,
`TestAppSchemaParity`; API e2e `apps/api/test/hierarchy.e2e-spec.ts`.

| Object | Change |
|---|---|
| `hierarchy_node.kind` | CHECK widened by `supply` and `transformer` (non-metered: `device_id` stays NULL through the existing meter/device CHECK; energy, balance and counting code ignores them) |
| `hierarchy_node.icon` | new, nullable (`text` / `varchar(16) BIN2`), CHECK in `motor, process, fan, pump, lighting, building, generic`; any kind |
| `hierarchy_node.rating_kv` | new, nullable `double precision` / `float`; CHECK `> 0` and kind in `supply, transformer` (`hierarchy_node_rating_kv_check`) |
| `hierarchy_node.rating_kva` | new, nullable `double precision` / `float`; CHECK `> 0` and kind = `transformer` (`hierarchy_node_rating_kva_check`) |

Nesting (contracts `ALLOWED_CHILD_KINDS`, validator): `supply` only under the site, `transformer` only under a `supply`, and areas, feeders and meters may hang under a transformer (site -> supply -> transformer -> incomer, areas). The storage needs no extra constraint (self FK + the validator). Aggregation looks through supply and transformer levels: a node under them belongs to its nearest metered ancestor and is counted once.

`hierarchy_revision.doc` stores the new fields only when present, so the sha256 of documents without them is unchanged.
Down: refuses (clear error, nothing changed) while any `supply` or `transformer` node exists; otherwise it drops the three columns
(documented data loss: every icon and rating) and restores the old kind CHECK. Plan B migration numbers shift by one (db/README.md).

Breaker names and transformer windings (migration PG 0037; **PostgreSQL only**, there is no MSSQL twin because SQL Server is frozen at 15):
`hierarchy_node.breaker_name` (`text`, nullable, 1 to 16 characters, no outer blanks), `primary_winding` and `secondary_winding`
(`text`, nullable, `delta` or `star`, kind = `transformer`). NULL = not entered. The SQL Server repository refuses a save that
carries any of the three (422) before writing, so nothing is dropped silently. Test: `apps/api/test/migration-0037.e2e-spec.ts`.

### 3.8 Audit list filters (task B1.5)

`AuditRepository.list(filter)` passes the action filter as JSON: PG `jsonb_array_elements_text($n::jsonb)`, MSSQL
`OPENJSON(@n) WITH (a varchar(64) '$')`. **MSSQL needs database compatibility level 130 or higher for `OPENJSON`**
(SQL Server 2016+ at level 130). The MSSQL list query uses `OPTION (RECOMPILE)` so the optional-filter predicates are
specialised per call.

`actor`, `targetType` and `targetId` are exact matches. `actor_name` is `nvarchar` on MSSQL, so the match follows the
database default collation (usually case-insensitive); on PG it is case-sensitive. The two engines can therefore return
different rows for an `actor` that differs only by case. `action`, `target_type`, `target_id` are BIN2 (case-sensitive) on MSSQL.

Index idea for later, if audit filters get slow on large logs: `(action, id DESC)` and `(actor_name, id DESC)`, which match
the keyset order better than the current `(action, time DESC)` and `(actor_name, time DESC)`.

### 3.9 Max kW guard and job limit (migration PG 0029; PostgreSQL only)

SQL Server is frozen at version 15, so there is no twin.

| Object | Rule |
|---|---|
| `app.device_setting` keys `max_kw`, `ct_primary_a`, `line_voltage_v` | per meter, `{"v": n}` with n > 0. Limit = `max_kw` if entered; else `sqrt(3) x line_voltage_v x ct_primary_a / 1000` when both are entered (line-to-line volts); else 5000 kW. `nominal_voltage_v` is never used |
| `app.site_setting` key `energy_guard_tolerance` | `{"v": n}`; default 1.5. A value in a wrong form (not a number, or not above 0) is taken as 1.5, without an error. Written by `PUT /settings/site/:id` (administrators, 1 to 10, audited, refused with 409 when made from a value that is no longer stored); a change applies to readings from the moment it is saved, through `energy_guard_limit` |
| `energy_guard_limit` | limit per meter over time (`entered`, `derived`, `default`), written by triggers on the two settings tables (deferred to the commit, so it starts when the save commits) and on `device`; writers are serialised by advisory lock 297650028546; a meter's first row holds from the beginning. It records when a limit started, not who set it: the name is in the API's audit log, and a change made directly in SQL leaves no name |
| `energy_guard_setting` | one row: the guard start; an interval ending before it is never judged |
| `ems_compute_energy_tag` | held when `ems_counter_to_kilo(unit, delta) * 3600 > max_kw * tolerance * max(seconds between the readings, 60)`, with the limit in force at the end reading; before gap spreading and the 7-day rule; rollovers included; a jump of no more than one register step (0034, `ems_counter_step`) that is not already in `energy_held` is not held; a zero jump, a reset and units other than Wh, VARh, VAh (any k or M prefix) are not judged; the same limit number applies to kWh, kvarh and kVAh. A reading rejected by a review is ignored |
| `ems_counter_step(meta)` (0034) | one register step in the stored unit: `meta.counter_factor` (absent = 1, at least 1 stored unit, rounded up) when `meta.type` is a whole-number register type (`int16`, `uint16`, `int32`, `uint32`, `int64`); 0 otherwise. The collector accepts only whole-number registers as counters; anything else would have no step. |
| `ems_guard_holds(unit, delta, seconds, max_kw, tolerance, step)` (0034) | the hold rule itself, used by `ems_compute_energy_tag` and `ems_check_counter_unit_0030`; a jump already in `energy_held` (same tag and reading times) is given step 0; a late reading that changes one of its two times makes it a new jump, which gets the allowance |
| `energy_held` | one row per held interval (tag, previous and current reading, values, jump, limit used); nothing for it in `energy_1m`, `energy_unallocated` or `energy_zero_stretch` |
| `energy_held_open` (view) | the review list: held rows with no review; `jump_unit` (kWh, kvarh or kVAh) is the unit of `jump_kwh`, and `limit_kw` is in kW, kvar or kVA to match |
| `energy_guard_review` | one row per review (`accept`, `reject`, `meter_replaced`), with who, when, note, `held_at` (when the jump was first held), `unit` (the counter's unit then, which the stored values are in; it can be corrected later) and `limit_source`; `unit` and `limit_source` are nullable; updates and deletes refused; kept by `down` |
| `ems_energy_review(tag, prev_time, decision, rejected_time, by, note)` | records a review and queues the recount in `ems_late_range`; returns `(review_id, recount_from, recount_to)`; errors `P0002` not held, `23505` already reviewed, `22023` bad argument, `23514` empty name or note. Rights are checked by the API. It takes the energy lock, so it can wait behind the daily job (about 70 to 102 s with 200 to 300 meters). The API cancels a statement after 10 s; nothing is saved then, and the API has to say "busy, try again" |
| `ems_late_range`, `ems_recount_log` | `ems_app_rw` may read them: a row in `ems_late_range` for the tag means its recount is still waiting |
| `energy_zero_stretch`, `energy_unallocated` (0021) | `ems_app_rw` may read them (`ems_energy` and `ems_energy_unallocated` run with the caller's rights) |
| `ems_late_data_job` | replaces 0020's: the good readings on either side of the late rows are looked for without rejected ones, and the window ends with a whole minute |
| `ems_energy_recent_job`, `ems_energy_backfill_job` | set `timescaledb.max_tuples_decompressed_per_dml_transaction = 0` for their own transaction |

### 3.10 One-off counter unit correction (PostgreSQL migration 0030, F-5)

PostgreSQL only; SQL Server has no counterpart (frozen at 0015) and the admin command refuses it.

| Object | Contract |
|---|---|
| `ems_unit_correction` | one row per correction: tag, old and new unit, factor, reason, who, row counts, refresh range, `completed_at` (null = rollups not yet refreshed; at most one such row per tag). Kept by the down migration |
| `ems_unit_switch_time(tag, factor)` | first good reading that is about `factor` times the one before it, or where the one before it is about `factor` times it (factors >= 100 or <= 0.01, the smaller reading of the test at least 100); null when none |
| `ems_check_counter_unit(tag, factor)` | read only (STABLE, no row or advisory lock): raises every refusal known without writing (not held, unfinished correction, wrong factor when one is given, a counter row waiting in `ems_late_range` or (0033) in `ems_shift_late`, history in two units, a reading too large after multiplying, a "meter replaced" jump that would now be counted or become a counter reset). Called by the dry run and by `ems_correct_counter_unit` |
| `ems_correct_counter_unit(tag, factor, reason, by)` | only for a held tag (`meta.pending_unit`, `meta.pending_factor`; `meta.counter_factor` absent = 1). One transaction, under the energy advisory lock, decompression limit lifted for this transaction only: `factor` must equal pending / saved factor; multiplies all `counter_reading.value`, `energy_1m` and `energy_unallocated` of the tag (rounded half away from zero; a spread gap is spread again from the corrected difference), sets `unit` and `meta.counter_factor` (the `pending_factor` text, absent when "1"), sets `meta.rollover_modulus` to `meta.pending_rollover_modulus` or removes it, removes the pending keys (a factor of 1, for a counter that had no unit, is allowed), judges held jumps (0029) again and copies their reviews to the new values (with `unit` = the new unit and the old `limit_source`), writes the log row. Refuses: not held, unfinished correction, wrong factor, a history that already jumps by the factor (up or down), a reading too large to store after multiplying, a "meter replaced" jump that would now be counted. `energy_guard_limit` is in kW and is not touched |
| `ems_finish_unit_correction(id)` | sets `completed_at` and writes the one `app.audit_event` row (`counter_unit_correction`); false when already done |

Way back (developer only): a wrong correction with a factor of 1 or more on a history that was all in one unit can be undone exactly, by holding the counter with the old unit and factor and correcting again. With a factor below 1 values were rounded, and a mixed history cannot be told apart: restore the backup.

Reading rule: after a correction all rows of the counter are in one unit; `energy_1h` and `energy_1d` show the old values until the command has refreshed them. `ems_recount_log` keeps the values as they were recorded.

## 4. Retention defaults

| Table | Default | Express profile | Notes |
|---|---|---|---|
| `sample` | 90 d | 90 d | filled from option 3 only |
| `sample_1m` | 730 d | 180 d | |
| `sample_1h`, `sample_1d` | forever | forever | `ems_refresh_sample_rollups` clamps `@from` to the `sample_1m` retention cutoff (fixes PG limitation 6) |
| `counter_reading`, `energy_1m`, `energy_1h`, `energy_1d`, `event`, `config_revision` | forever | forever | |

MSSQL retention deletes in `DELETE TOP (4000)` batches (below lock escalation). Reconcile lookback must be shorter
than the smallest retention. Test: `TestRetentionBatchesBelowEscalation` (H6).

## 5. Coverage checklist (migrations 0001-0006, PG 0007 / MSSQL 0008)

| Migration | Objects | All mapped |
|---|---|---|
| 0001 | extension, `site`, `device`, `tag`, `sample`, `counter_reading`, `event`, `event_device_time_idx`, 3 hypertables | yes (3.1) |
| 0002 | `sample_1m` + 4 CHECKs, CAGG `sample_1h`, `sample_1d`, 2 CAGG policies, 2 columnstore, 2 retention | yes (3.1, 3.3) |
| 0003 | `energy_1m` + 3 CHECKs, `ems_compute_energy`, 2 job procedures, 2 jobs, CAGG `energy_1h`, `energy_1d` + 2 policies, 2 columnstore | yes (3.1-3.3) |
| 0004 | `ems_trend`, `ems_energy`, `energy_daily_v`, comments | yes (3.2) |
| 0005 | `config_revision`, `config_revision_site_idx` | yes (3.1) |
| 0006 | `ems_compute_energy` replacement (advisory lock, ownership, modulus) | yes (3.2, 3.3) |
| PG 0007 / MSSQL 0008 | schema `app`; `app_user`, `user_session`, `audit_event`, `hierarchy_node`, `hierarchy_revision`, `library_item`, `site_setting`; 7 CHECK groups; 5 indexes plus the unique ones; role `ems_app_rw` / `ems_app_role` | yes (3.5) |

| PG 0008 / MSSQL 0009 | `app.alarm_rule`, `app.alarm`; 6 CHECK groups; 2 indexes plus the unique ones | yes (3.5) |
| PG 0009 / MSSQL 0010 | alarm v2: 8 + 14 new columns, `alarm_transition`, `incident`, `system_setting`, 11 new indexes | yes (3.6) |
| PG 0010 / MSSQL 0011 | hierarchy diagram: kind CHECK widened, `icon`, `rating_kv`, `rating_kva` with 3 CHECKs | yes, refuses while supply/transformer nodes exist (3.7) |

Down-migrations drop the same objects and add none.
