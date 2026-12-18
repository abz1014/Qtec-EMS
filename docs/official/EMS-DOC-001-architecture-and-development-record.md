# EMS-DOC-001: Architecture and Development Record

**Q-Tech Energy Management System (EMS)**

## 0. Document control

| Field | Value |
|---|---|
| Document ID | EMS-DOC-001 |
| Title | Architecture and Development Record (first official development documentation) |
| Version | 1.0 |
| Date | 2 December 2026 |
| Status | Released (first issue). Describes the system as of `origin/main` at commit `1ce39a9` (PR #44, merged 17:31 PKT on 2 December 2026); the repository moves on, this document does not. |
| Owner | Q-Tech EMS team |
| Audience | Q-Tech engineers, managers and future team members |
| Source of truth | This file in the repository: `docs/official/EMS-DOC-001-architecture-and-development-record.md`. A Word copy (`EMS-DOC-001.docx`) is generated from it for sharing. If the two differ, the repository wins. |
| Evidence base | Git history and pull requests of `abz1014/Qtec-EMS`, CI runs, the design documents under `docs/`, live captures from the running showcase environment on 2 December 2026, and the orchestrator's session record (marked as such where the repository cannot show a fact). |
| Classification | Internal. Contains no passwords, keys or personal data. |

### Change log

| Version | Date | Author | Change |
|---|---|---|---|
| 1.0 | 2026-12-02 | Q-Tech EMS team | First issue. |
| 1.1 | 2026-12-03 | Q-Tech EMS team | Phase A cutover (task A22): sections 3.3 and 3.4 describe the new API modules and web structure, P-31 and P-33 are Implemented, D-04 narrowed. Section 1.1 is unchanged and will be revised separately. |

### How to read this document

- Section 1 to 4 explain what the system is and how it is organised (architecture, layers, hierarchy).
- Section 5 and 6 are the development record: what was built, in which order, and how the plan was followed.
- Section 7 lists the protections that exist and those that are planned.
- Section 8 and 9 give the timeline and explain how the work is done, so a newcomer can reproduce it.
- Section 10 lists open decisions, risks and next steps. The appendices hold the figure index, the API list, the tag list, the quality codes and the repository map.
- Decisions are written in one format: **Decision / Reason / Alternatives considered / Status**.
- Times are Pakistan Standard Time (PKT, UTC+5) unless a "Z" is shown. Figures are numbered in order of appearance.

### Executive summary

The Q-Tech EMS reads electrical measurements from Schneider PM5500-series power meters, stores them reliably, turns them into energy figures and shows them on a web dashboard. It is built as an edge-first system: a small Go service next to the meters keeps working and keeps data even when the database or network is down.

In two days (1 and 2 December 2026) the team went from an approved plan to a working end-to-end system:

- **Edge collector (Phase 2a, with 2b code paths):** reads meters read-only over Modbus TCP, RS-485 RTU and RTU-over-TCP, decodes and quality-tags every value, buffers to SQLite and writes idempotently to PostgreSQL. Validated against simulators; an 8-hour soak test of the release candidate `phase2a-rc1` started at 13:05:41 on 2 December and is still running at the time of writing.
- **Data layer (Phase 3, exit criteria proven):** 1-minute aggregates, hourly and daily rollups, interval energy per Pakistan local day with reset, rollover and gap handling, a query layer, retention, compression, and backup and restore with CI verification. A one-year trend query returns in 5.5 to 8.8 ms in CI against a 2-second requirement.
- **API and web (Phase 4):** a read-only NestJS API and a React web application with four screens (Overview, Meters, Energy, Events), built on the same day as a permanent foundation, not a throw-away demo.
- **Safety and reliability (Phase 7 item):** a stall watchdog that restarts the collector if polling hangs.
- **SQL Server hybrid path:** waves 1 and 2 of the plan are built (canonical schema, sync schema, jobs, sizing); waves 3 and 4 and the final switch to SQL Server are pending client answers.

The work was done by one product owner directing an orchestrating AI engineer that plans, reviews and merges, a planner agent, and up to five parallel worker agents, each in its own git worktree. 45 pull requests were merged between 02:56 on 2 December and the time of writing (26 in the overnight run, 19 later on 2 December, counting #44 and #45). Every change went through a pull request and CI.

Nothing in the system has yet been verified against a physical meter. Phase 2b hardware tests, authentication, TLS, the alarm engine and cloud connectivity are planned and listed in sections 7 and 10.

![Figure 1: The Overview screen of the web application, captured from the running showcase environment (simulated meters).](images/001/screens/s01-overview.jpg)

*Figure 1: Overview screen (site load, energy today, meters online, one card per meter). The dimmed card is the Modbus Slave meter, which had not connected at the time of the capture. Real data from the live showcase stack, not a mock-up.*

### Glossary

| Term | Meaning |
|---|---|
| EMS | Energy management system. |
| PM5500 | Schneider Electric PM5500 series power and energy meters. |
| Modbus | Industrial register-read protocol. FC3 = read holding registers, FC4 = read input registers. The EMS uses only these two. |
| Modbus TCP | Modbus over Ethernet. |
| RTU / RS-485 | Modbus over a serial bus. RTU-over-TCP is serial framing carried through a TCP gateway. |
| Gateway | Device that connects several serial meters to Ethernet. One TCP connection, many meters. |
| Unit ID | Modbus address of one meter behind a connection (1 to 247; 255 for some direct-Ethernet meters). |
| Tag | One measurement of one meter (for example `p_total`, active power). |
| Counter | A tag that only increases (energy in Wh). Energy over a period is the difference of counters. |
| Collector | The Go service that polls meters and writes to the database. |
| emssim | Our own Go Modbus simulator that behaves like PM5500 meters, including load profiles and fault injection. |
| Modbus Slave | Third-party Windows tool used as an independent Modbus device for proof tests. The trial version stops after about 10 minutes. |
| SQLite buffer | Local queue on the edge PC that holds readings while the database is unreachable. |
| Backfill | Replaying buffered readings into the database after an outage, oldest first. |
| Idempotent | Writing the same row twice has the same effect as writing it once. |
| Dead-letter | Place for rows the database permanently rejects, so one bad row cannot block all others. |
| TimescaleDB | PostgreSQL extension for time-series: hypertables (partitioned tables), continuous aggregates (CAGGs, incremental rollups), compression and retention policies. |
| CAGG | Continuous aggregate, a TimescaleDB materialised rollup that refreshes by policy. |
| SSE | Server-Sent Events, a one-way live stream from server to browser over HTTP. |
| Soak test | Long run (here 8 hours) with scripted disruptions to prove the service does not crash, leak or lose data. |
| Worktree | Extra checkout of the same git repository in a different folder, so several branches can be worked on at once. |
| PR / CI | Pull request / continuous integration (automatic build and test on GitHub Actions). |
| PKT | Pakistan Standard Time, UTC+5, no daylight saving. |
| Hybrid / option 2 | TimescaleDB on the edge stays the system of record; a sync service copies results to SQL Server for reporting. |
| Option 3 | SQL Server as the only database (prepared by seams, not built). |
| RBAC | Role-based access control. |
| OT / IT | Operational technology (meters, plant network) / information technology. |

---

## 1. Product scope and goals

### 1.1 What the EMS is for

An EMS lets a site operator see how much electrical power and energy each part of a plant uses, now and over time, and be told when something is wrong. The first target is a site with several Schneider PM5500-series meters, for example main incomer, HVAC, production line and lighting.

### 1.2 Goals

1. **Never write to the plant.** The EMS only reads from meters (read-only Modbus).
2. **Never lose data.** An outage of the database, network or PC must delay data, not drop it.
3. **Trustworthy numbers.** Every value carries a quality code; a bad or missing value is never shown as zero. Energy per Pakistan local day equals the difference of the meter's counters.
4. **Works at the edge.** The collector runs on a Windows or Linux PC (or small ARM gateway) at the site without cloud connectivity.
5. **Open to growth.** New meter types are templates, not code. Databases and the API data source are behind seams so SQL Server or a cloud copy can be added without a rewrite.
6. **Operable.** Health endpoints, metrics, structured logs, service auto-restart, tested backups.

### 1.3 Non-goals for the current phases

Control or write commands to meters, tariff billing, multi-tenant cloud, mobile apps, and anything that needs authentication before the open decisions in section 10 are closed.

### 1.4 Phases

The master plan defines eight phases. The repository documents phases 1 to 4 and 7 in detail (`docs/phase2a-plan.md`, `docs/phase3-design.md`, `docs/collector-design.md`); the content of phases 5, 6 and 8 is defined in the master plan outside the repository and is shown here only as far as the repository refers to it.

| Phase | Content | Status at 2 Dec 2026 |
|---|---|---|
| 1 | Setup and specification (Phase 1/2 setup document, register research, initial schema) | Done (the specification itself is outside this repository) |
| 2a | Edge collector validated on simulators (Modbus TCP) | Code done and merged; 8-hour soak of `phase2a-rc1` running (started 13:05:41, ends about 21:05) |
| 2b | Real meters, RTU on a serial port, config-block reads and drift detection | RTU and RTU-over-TCP code paths done and tested against simulators; no hardware test yet; `config_drift` deferred |
| 3 | Aggregates, interval energy, query layer, retention, compression, backup | Done; exit criteria proven by automated evidence (`docs/phase3-exit.md`) |
| 4 | API and live data | API done (REST, SSE relay, static web serving); read-only, no authentication yet |
| 5 | Defined in the master plan, which is not stored in this repository. The repository only records that the alarm engine is a pending item (edge or server). | Not started |
| 6 | Defined in the master plan (not in this repository). The repository records MQTT broker and cloud copy as open decisions. | Not started |
| 7 | Hardening and operations (stall watchdog, off-machine backup copy, restore drills; runbooks planned) | Watchdog done; the rest planned |
| 8 | Defined in the master plan (not in this repository). | Not started |

Two items are additions to the original plan and are tracked separately: the **SQL Server hybrid path** (waves 1 and 2 done, waves 3 and 4 pending) and the **web UI foundation** (done, brought forward for the 19:00 showcase on 2 December).

---

## 2. Standard architecture

### 2.1 End-to-end view

Figure 2 shows the complete data path from meter to browser, plus the SQL Server reporting branch. The same diagram exists as a PNG for readers whose viewer does not render Mermaid.

<!-- docx-image: images/001/diagrams/01-architecture.png -->
```mermaid
flowchart TD
  subgraph FIELD["FIELD (read-only)"]
    M1["PM5500 meters"]
    GW["Modbus gateway<br/>TCP to RS-485 RTU"]
    M2["Direct Ethernet meter"]
  end
  subgraph EDGE["EDGE PC: Go collector (Windows service)"]
    POLL["Poller<br/>one worker per connection"]
    DEC["Decode + quality"]
    CACHE["Live cache"]
    AGG["Aggregator 1 min + sampler 60 s"]
    SINK["Sink"]
    BUF[("SQLite buffer")]
    DL["Backfill + dead-letter"]
    WD["Stall watchdog + clock watch"]
    HEALTH["Health server loopback<br/>healthz, metrics, live, live/stream"]
  end
  subgraph DB["PostgreSQL 17 + TimescaleDB (system of record)"]
    RAW["Hypertables: sample, sample_1m,<br/>counter_reading, event"]
    CAGG["CAGGs: sample_1h/1d, energy_1h/1d"]
    EN["energy_1m + ems_compute_energy"]
    Q["Query layer: ems_trend, ems_energy"]
  end
  subgraph API["API: NestJS 11 on Fastify (loopback)"]
    REST["REST /api/v1<br/>HistoryRepository"]
    RELAY["Live SSE relay"]
    STATIC["Serves web build"]
  end
  WEB["React web app<br/>Overview, Meters, Energy, Events"]
  SYNC["emsdb sync service"]
  MSSQL[("SQL Server 'ems'<br/>dbo, sync, ops, rpt")]
  PBI["Power BI / reports"]

  M1 --> GW
  GW -->|"Modbus FC3/FC4"| POLL
  M2 -->|"Modbus TCP FC3/FC4"| POLL
  POLL --> DEC --> CACHE
  DEC --> AGG --> SINK
  SINK --> BUF
  BUF --> DL
  SINK -->|"idempotent writes"| RAW
  DL -->|"backfill"| RAW
  CACHE --> HEALTH
  RAW --> EN --> CAGG
  RAW --> CAGG
  CAGG --> Q
  EN --> Q
  Q -->|"read-only sessions"| REST
  HEALTH -->|"live/stream"| RELAY
  REST --> WEB
  RELAY --> WEB
  STATIC --> WEB
  Q -.->|"SELECT, ems_sync_reader"| SYNC
  SYNC -.->|"TVP, EXECUTE only"| MSSQL
  MSSQL -.->|"rpt views only"| PBI
```

*Figure 2: End-to-end architecture. Solid arrows are built and running; dashed arrows are the SQL Server hybrid path (built in waves 1 and 2, not yet connected to a client server). The collector never needs the database to be up, because the SQLite buffer sits between the sink and the database.*

### 2.2 Components and their responsibilities

| Component | Responsibility | Technology | Where it lives |
|---|---|---|---|
| Meters and gateways | Provide measurements as Modbus registers. | Schneider PM5500, Modbus gateways | Field |
| Collector | Poll, decode, quality-tag, aggregate, buffer, deliver, expose health. Never writes to meters. | Go 1.27, `simonvetter/modbus`, SQLite (pure Go driver), `pgx`, `kardianos/service` | `edge/collector` |
| emssim | Behaves like PM5500 meters for tests and showcases (load profiles, faults, counters). | Go | `edge/collector/cmd/emssim` |
| Database | System of record: store, roll up, compute energy, retain, compress, serve queries. | PostgreSQL 17, TimescaleDB 2.32.1 | `db/migrations` |
| emsdb | Copy results to SQL Server and run jobs there (retention, maintenance). Separate process and service. | Go (`go-mssqldb`) | `edge/collector/cmd/emsdb` |
| SQL Server | Reporting database for Power BI (hybrid path). | SQL Server 2019+ (2019, 2022 tested in CI) | `db/mssql` |
| API | Read-only HTTP access to history, latest values, overview; relay of the live stream; serves the web build. | NestJS 11, Fastify, TypeScript, `pg` | `apps/api` |
| Web app | Operator screens. | React 18, Vite, TypeScript strict, Tailwind, TanStack Query, Apache ECharts, Zustand | `apps/web` |
| CI | Build, test and gate every change. | GitHub Actions (5 workflows) | `.github/workflows` |

### 2.3 Architecture decisions

**AD-01 Edge-first collector with local buffer**

- Decision: the collector runs at the site, writes to the database through a sink, and buffers every row to a local SQLite file when the database is unreachable. It has no dependency on the PostgreSQL service.
- Reason: plant networks and databases fail; the requirement is to delay, never drop, data. A replay after a crash is a no-op because writes are idempotent.
- Alternatives considered: write directly to the database and drop on failure (rejected: data loss); a message broker on the edge (rejected for now: extra moving part; MQTT is planned for the cloud copy).
- Status: implemented and tested (outage, restart and backfill scenarios in CI; soak running).

**AD-02 Read-only by construction**

- Decision: the driver interface has no write method; only function codes 3 and 4 can be constructed, parsed or accepted by config validation, and a test scans the driver code for any `Write*` call.
- Reason: the EMS must be safe to connect to a live plant. Four independent layers mean one mistake cannot enable a write.
- Alternatives considered: rely on documentation and review only (rejected).
- Status: implemented (section 7.1).

**AD-03 One worker per connection, one request in flight**

- Decision: each connection (gateway, serial port, direct TCP) has one goroutine, strictly one outstanding request, a configurable inter-request delay and a min-heap scheduler for fast (2 s) and slow (60 s) blocks.
- Reason: Modbus gateways and serial buses cannot take parallel requests. Parallelism then follows from the configuration with no special modes. A late tick skips ahead instead of bursting.
- Alternatives considered: one goroutine per device (rejected: overloads shared buses).
- Status: implemented.

**AD-04 PostgreSQL + TimescaleDB as the system of record**

- Decision: store all history in PostgreSQL 17 with TimescaleDB hypertables, continuous aggregates, compression and retention policies.
- Reason: time-series scale with simple operations; the specification asked for it; native Windows build was confirmed on the dev PC; SQL remains standard so the contract (`docs/db-contract.md`) can be mirrored elsewhere.
- Alternatives considered: SQL Server only (see AD-05); InfluxDB or similar (rejected: another query language and no SQL reporting path).
- Status: implemented; migrations 0001 to 0006.

**AD-05 Hybrid: SQL Server as a reporting copy, switch-ready**

- Decision: keep TimescaleDB as the system of record and add SQL Server as a reporting database fed by a separate sync service (`emsdb`). Prepare seams so SQL Server could become the only database later (option 3).
- Reason: the client may require SQL Server and Power BI. A separate service isolates the soak-tested collector from MSSQL failures, can be switched off by stopping one service, and keeps all work reusable for option 3. Details in `docs/sqlserver-hybrid-plan.md`.
- Alternatives considered: SQL Server only now (rejected: re-validates everything, no time-series features, discards soak evidence); SSIS, linked servers or SQL Agent (rejected: not available on Express, configured inside the client's server, cannot be tested in our CI); sync inside the collector (rejected: couples two failure domains).
- Status: waves 1 and 2 built (canonical schema, sync schema, procedures, jobs, sizing). Waves 3 and 4 wait for the client answers listed in section 10.

**AD-06 Energy computed from raw counters in the database**

- Decision: the collector stores raw counters; `ems_compute_energy()` derives interval energy with status flags (0 ok, 1 gap, 2 counter reset, 3 rollover). Reset is flagged, never turned into a spike.
- Reason: raw counters are the record of truth; energy logic can be fixed and recomputed without losing data. The function is idempotent, protected by an advisory lock and uses bucket ownership so overlapping runs do not corrupt each other.
- Alternatives considered: compute in the collector (rejected: cannot be recomputed, depends on edge uptime).
- Status: implemented (migrations 0003 and 0006).

**AD-07 API is a thin, read-only layer with a repository seam**

- Decision: the NestJS API holds no domain logic. Controllers validate input, services call one database function each, and a `HistoryRepository` interface hides the engine (`DB_ENGINE`, only `postgres` today). Database sessions are read-only.
- Reason: calculations belong in one place (the database); a second engine can be added without touching controllers.
- Alternatives considered: ORM with entities (rejected: duplicates the schema and the query contract).
- Status: implemented.

**AD-08 Live data by Server-Sent Events**

- Decision: the collector publishes `/live/stream` (SSE, a once-per-second diff of the live cache); the API keeps one upstream connection and fans it out to browsers; the web app falls back to polling the overview every 5 s if SSE is down.
- Reason: dashboards need pushes without each browser hitting the collector; SSE is simple, one-way and proxy-friendly.
- Alternatives considered: WebSockets (rejected: bidirectional features not needed), polling only (rejected: lag and load).
- Status: implemented.

**AD-09 Web app as a permanent foundation**

- Decision: build the web UI with React 18, Vite and strict TypeScript, with a typed API client, a live store, shared components, theme tokens, a mock mode and CI gates, even though the first use is a showcase.
- Reason: a demo that must be rewritten is waste; strict structure from day one keeps later screens cheap.
- Alternatives considered: quick static prototype (rejected); server-rendered pages (rejected: live updates and charts).
- Status: implemented (four screens).

**AD-10 Pull request per task, CI-gated, merged by rule**

- Decision: every change is a pull request from its own branch and worktree; merge only when all checks are green and the branch is up to date with `main`; squash merge; never force-push `main`.
- Reason: many parallel workers need a uniform, mechanical quality bar and a releasable `main`.
- Alternatives considered: direct commits (used only for the first Phase 2a build before the PR process was introduced).
- Status: in force since PR #1. GitHub branch protection is not yet enabled (section 7).


---

## 3. Standard layers

The system has four tiers (edge, data, API, web). Each tier is split into layers with one job each. A layer may call only the layer below it (or a leaf package such as `model` or `metrics`). Figure 3 gives the overview; the following sections go through each tier and show the real folder trees.

![Figure 3: The four tiers and their layers.](images/001/diagrams/03-tiers.png)

*Figure 3: Tiers and layers. Edge: acquisition, decode and quality, buffering and delivery, aggregation, observability. Data: raw, 1-minute, rollups, energy compute, query layer, reporting. API: controllers, services, repository, database. Web: app shell, features, shared api/live/ui/lib, theme tokens.*

### 3.1 Edge tier (Go collector)

Five layers, shown in Figure 4. The rule behind them: data flows downward from acquisition to delivery; observability and control observe every layer but never sit in the data path.

![Figure 4: Collector layers and packages.](images/001/diagrams/02-collector-layers.png)

*Figure 4: Collector layers L1 to L5 and the packages in each (`edge/collector/internal/`).*

| Layer | Packages | Responsibility | Key rules |
|---|---|---|---|
| L1 Acquisition | `config`, `registry`, `driver`, `poller` | Load strict YAML config and templates; resolve devices and templates into block read plans; read registers; schedule reads per connection. | Strict YAML (unknown keys rejected, no `password:` key). Driver interface has only `ReadRegisters` and `Close`. One worker and one request in flight per connection. Exception 02 triggers a bisecting block split. A recovered meter's slow blocks are re-read immediately (PR #43). |
| L2 Decode and quality | `decode`, `quality`, `live` | Words to value: word order, type, sentinel, NaN/Inf, scale, power factor 4Q transform, range check; per-tag quality; device state machine; counter-reset detection; live cache. | Pure functions in decode (table-driven tests). A DB CHECK allows quality 0, 2, 3, 4 only; `stale` (1) is computed when reading the cache and never stored. |
| L3 Buffering and delivery | `sink`, `buffer`, `storage` (+ `storage/pg`), `model` | Queue batches, flush, route to the database or SQLite on outage, backfill oldest first, isolate poison rows. | `Enqueue` never blocks. Writes use `unnest` and `ON CONFLICT DO NOTHING`. Timestamps are UTC, truncated to the millisecond, so replay keys are bit-identical. Backend is an interface (`storage.Backend`). |
| L4 Aggregation | `agg`, `sampler` | One-minute avg/min/max/n_good per analog tag; 60 s analog snapshots from the live cache. | Counters are never aggregated. First partial minute skipped, late reads dropped, partial bucket flushed on stop. |
| L5 Observability and control | `health`, `metrics`, `clockwatch`, `app` (watchdog), `jobs`, `emsdb/*` | `/healthz`, `/metrics`, `/live`, `/live/stream`; Prometheus counters; clock-jump events; stall watchdog; scheduled jobs for the SQL Server side. | Listeners must bind loopback or configuration is rejected. A hung poller makes the process exit so the Windows service restarts it. |

Folder tree (`edge/collector`, abridged to what matters):

```
edge/collector/
  go.mod  .golangci.yml  README.md
  cmd/
    collector/         main, Windows service wrapper, logging
    emssim/            PM5500 simulator: profiles, fault injection, control port
    emsdb/             SQL Server sync service (hybrid path)
  internal/
    config/ registry/ driver/ poller/        L1 acquisition
    decode/ quality/ live/                   L2 decode and quality
    sink/ buffer/ storage/(pg, backends)/    L3 buffering and delivery
    agg/ sampler/                            L4 aggregation
    health/ metrics/ clockwatch/ app/ jobs/  L5 observability and control
    model/                                   shared leaf types (no imports of siblings)
    emsdb/ mssql/ replicate/                 hybrid path: config, connectors, schema applier, streams
    testutil/ (pgtest, mstest)               throwaway database helpers for tests
  templates/schneider_pm5500.yaml            register map of the meter
  config/    site.*.yaml examples (dev, emssim, direct, rtu, rtu-over-tcp), emsdb.example.yaml
  scripts/   build.ps1, build.sh             cross builds, version injected
  test/
    simserver/ tcpproxy/ rtubridge/          test doubles (Modbus server, outage proxy, RTU bridge)
    dbschema/ (analog, energy, query)        database tests (need TimescaleDB)
    integration/                             end-to-end scenarios (comm, decode, outage, aggregate, energy, rtu)
    mssqlschema/ mssqlsync/ mssqlsizing/     SQL Server tests
```

### 3.2 Data tier (PostgreSQL 17 + TimescaleDB)

Six layers. Figure 5 shows how raw readings become reports. Retention values are defaults awaiting owner confirmation (section 10).

![Figure 5: Data layers.](images/001/diagrams/04-data-layers.png)

*Figure 5: Data layers from raw readings to reporting, with retention and notes.*

| Layer | Objects | Notes |
|---|---|---|
| 1 Raw | `sample` (60 s analog snapshots), `counter_reading`, `event` hypertables | Raw `sample` kept 90 days; counters and events are the record of truth and are kept. |
| 2 One minute | `sample_1m` (collector-written avg/min/max, `n_good`), `energy_1m` (interval deltas with status flags) | `sample_1m` kept 730 days. CHECK constraints tie NULL-ness of avg/min/max to `n_good = 0`. |
| 3 Rollups | CAGGs `sample_1h`, `sample_1d` (Asia/Karachi days, weighted by `n_good`), `energy_1h`, `energy_1d` | Kept forever; 35-day refresh window; `materialized_only = false` so the newest hour is live. |
| 4 Energy compute | `ems_compute_energy(from, to)` and jobs (every 5 minutes for the last 2 hours; daily for the last 8 days) | Advisory lock, bucket ownership, rollover and reset rules, modulus validation (migration 0006). |
| 5 Query layer | `ems_trend()`, `ems_energy()`, view `energy_daily_v` | `ems_trend` chooses 1m, 1h or 1d from the requested span. One contract used by the API. |
| 6 Reporting | SQL Server `rpt` views fed by `emsdb` | Hybrid path; waves 1 and 2 built. |

Compression: columnstore after 7 days, segmented by `tag_id`. Config tables (`site`, `device`, `tag`, `config_revision`) sit beside the layers. Migrations are numbered `NNNN_name.up.sql` and `.down.sql`, applied by our scripts, with golang-migrate's `schema_migrations` state table:

```
db/
  migrations/  0001_init  0002_analog_aggregates  0003_interval_energy
               0004_query_layer  0005_config_revision  0006_energy_compute_hardening
  mssql/migrations/  0001_core_meta ... 0007_ops_jobs      (T-SQL, GO-separated)
  scripts/     apply-migrations.ps1|sh  backup.ps1|sh  restore.ps1|sh  dev-bootstrap.sql  soak_check.sql
  tests/       test-apply-migrations-notice.ps1
```

**Decision DL-01 Day boundaries in Asia/Karachi.** Reason: reports are per Pakistan local day; Karachi has no daylight saving, so hourly buckets equal UTC hours and daily buckets are `time_bucket('1 day', ..., 'Asia/Karachi')`. Alternatives: UTC days (rejected: wrong day totals for operators). Status: implemented.

**Decision DL-02 Collector writes the 1-minute aggregates.** Reason: the database only receives 60 s snapshots, so true min and max over 2 s polls cannot be derived there. Alternatives: continuous aggregate over raw `sample` (rejected: loses min/max). Status: implemented (PRs #1, #5, #6, #12, #16, #19).

### 3.3 API tier (NestJS)

Four layers: controllers parse and validate; services run one database call per use case; the repository seam hides the engine; the database service owns the pool (at most 5 connections, sessions `default_transaction_read_only=on`, parameterised queries only). Phase A (EMS-DOC-003) adds a second pool, `AppDbService`, that writes only to the `app` schema (users, sessions, audit, site hierarchy, site settings), behind abstract repositories with a PostgreSQL implementation (SQL Server implementation in task A15). The API requires a session on every route except `/health` and `/auth/login` (`AUTH=on` by default); the role matrix is defined once in `packages/contracts/src/permissions.ts`.

```
apps/api/
  openapi.yaml  README.md  package.json  jest.config.js  jest.e2e.config.js
  src/
    main.ts  app.module.ts  app.factory.ts  config.ts  version.ts
    common/     all-exceptions.filter.ts  cors.ts  query-reader.ts
    db/         db.module.ts  db.service.ts            DB layer (pool, read-only sessions)
    devices/    controller, service, id.pipe           /devices, /devices/:id, /tags
    history/    controller, trend/energy/events services, dto.ts (validation),
                history.repository.ts (interface), pg-history.repository.ts (Postgres SQL)
    overview/   controller, service                    /overview (all meters, latest values, today kWh)
    live/       controller, live-relay.service, sse.ts, normalize.ts   /live (SSE relay)
    health/     controller                             /health
    app-db/     app-db.service, app.repositories (abstract), pg-app.repositories   `app` schema access
    auth/       login, sessions, password hashing, guards, @Requires(permission), startup checks
    users/      controller, service                    /users, /audit (admin)
    hierarchy/  controller, service, balance           /sites, /hierarchy, /hierarchy/revisions, /nodes/:id/energy-balance
    settings/   controller, service                    /settings/site/:id
    library/    controller, service, system/           /library (System / Shared / My items, e.g. dashboards)
    cli/        run.ts                                 users add|list|set-password|unlock, hierarchy import
  test/         e2e specs against a throwaway TimescaleDB
```

### 3.4 Web tier (React)

Five layers plus design tokens (v2.1; light theme by default, dark by toggle). The structure is a convention, written down in `apps/web/README.md`:

```
apps/web/src/
  app/       routes.tsx  Shell.tsx (nav, header)  auth/ (login, session, role gating)  theme.tsx (light/dark)
  design/    tokens.css (the one place for colours and surfaces)  primitives/  charts/  quality/
  features/  dashboards/ diagrams/ energy/ events/ reports/ setup/ account/    one folder per screen
  shared/
    api/       client.ts (typed fetch)  types.ts  queries.ts (react-query hooks)  mock/ (VITE_MOCK=1 only)
    live/      store.ts (zustand)  connection.ts (SSE + reconnect)  meterRows.ts  useLive.ts
    hierarchy/ hierarchy hooks, sources picker and resolver     site/  active site
    lib/       format.ts  quality.ts  time.ts
    ui/        StatusDot LiveIndicator Clock
```

Conventions that carry design decisions:

- All HTTP goes through `shared/api/client.ts`; response shapes live only in `types.ts`.
- A value with quality other than good (0) or stale (1), or `null`, is never rendered as a number; the UI shows a dash and the reason (`isDisplayable`, `qualityInfo`). Missing data is blank, never zero.
- Colour is never the only signal (text or glyph pairs with it). Amber means energy, cyan means live.
- Site time zone is Asia/Karachi everywhere on screen.

The pre-Phase-A `features/overview` and `features/meters` screens were replaced by Plant Summary and the Device page; `/`, `/meters`, `/meters/:id`, `/energy` and `/events` remain as redirects. Figure 6 shows the earlier Meter Detail screen that sat on these layers, and Figure 7 the Data quality table that exposes the quality model to the operator.

![Figure 6: Meter Detail screen for the HVAC Plant meter.](images/001/screens/s02-meter-detail.jpg)

*Figure 6: Meter Detail (HVAC Plant, unit 11): power with phase bars and imbalance, frequency gauge, trend with min/max band, voltage, current and energy counters. Captured from the running showcase stack with simulated meters.*

![Figure 7: Data quality table with every tag of one meter.](images/001/screens/s03-data-quality.jpg)

*Figure 7: Data quality (44 tags per meter, each with value, unit, quality badge and update time). This is the operator-facing view of the quality codes in Appendix D.*

**Decision UI-01 Quality-first display.** Decision: show a dash plus the reason for any value that is not good. Reason: a zero on an energy screen is a lie that looks like data. Alternatives: show last value greyed (rejected: easy to misread). Status: implemented and unit tested.

---

## 4. Hierarchy

Four hierarchies matter: how plant data is organised, how the repository is organised, how people and agents are organised, and how environments are organised.

### 4.1 Data hierarchy: site, connection, device, tag

Figure 8 shows the levels. A **site** has one or more **connections** (a gateway, a serial port, or a direct Ethernet link); a connection serves one or more **devices** (meters, identified by a Modbus unit ID); a device has **tags** (one per measurement). A device points at a **template** that defines its tags and read blocks.

![Figure 8: Data hierarchy and meter template.](images/001/diagrams/05-data-hierarchy.png)

*Figure 8: Site, connection, device and tag, with the PM5500 template blocks. In the showcase there are four simulated meters behind `sim-gw` (units 10 to 13) and one Modbus Slave meter (`ms-10`, unit 10) behind `mbslave-gw`.*

```mermaid
flowchart LR
  S["Site"] --> C1["Connection sim-gw"]
  S --> C2["Connection mbslave-gw"]
  C1 --> D1["mtr-10 Main Incomer, unit 10"]
  C1 --> D2["mtr-11 HVAC Plant, unit 11"]
  C1 --> D3["mtr-12 Production Line, unit 12"]
  C1 --> D4["mtr-13 Lighting and Office, unit 13"]
  C2 --> D5["ms-10 Modbus Slave Meter, unit 10"]
  D2 --> T["44 tags: 43 register tags + pf_total_lead"]
  TPL["Template schneider_pm5500<br/>blocks basic, energy, demand"] -.-> D2
```

Rules of the hierarchy:

- 44 tags per PM5500: 43 register tags (5 currents, 4 line-to-line and 4 line-to-neutral voltages, 4 powers, reactive, apparent, power factor, frequency, 4 active and reactive energy counters, 4 apparent energy counters, 2 demand, 12 THD) plus the derived `pf_total_lead` (1 = leading, 0 = lagging or unity). The full list is in Appendix C.
- Three read blocks per meter: `basic` (registers 3000 to 3111, fast, 2 s configured), `energy` (3204 to 3227, slow, 60 s) and `demand` (3764 to 3771, slow). The showcase configuration uses a 5 s sample interval.
- Config is synced from YAML to the database (`site`, `device`, `tag`) at first connection. Devices removed from YAML are disabled, never deleted, so history survives.
- Unit IDs 1 to 247 are valid on any transport; 255 only on Modbus TCP (direct Ethernet).

**Decision DH-01 Templates define meters.** Reason: a new meter type should be a new YAML file, not new code; the registry resolves device and template into read plans and wire addresses. Alternatives: hard-coded PM5500 decoding (rejected). Status: implemented; the tag count was first fixed at 28 at plan approval (decision recorded in `docs/phase2a-plan.md`) and is now 44 after the apparent energy and THD additions, `p_dmd_last` and `p_dmd_predicted` can be added later as a template-only change.

### 4.2 Repository (code) hierarchy

One monorepo, `abz1014/Qtec-EMS`, branch `main`. Top level:

```
Qtec-EMS/
  README.md  package.json  pnpm-workspace.yaml  pnpm-lock.yaml  .nvmrc (Node 22)  .npmrc
  .github/workflows/   collector-ci  db-ci  api-ci  web-ci  mssql-ci
  apps/
    api/               NestJS API (pnpm package @qtech-ems/api)
    web/               React web app (@qtech-ems/web)
  db/                  PostgreSQL migrations, SQL Server migrations, backup/restore scripts
  docs/                plans, design notes, guides; docs/official/ = numbered official documents (this one)
  edge/collector/      Go module: collector, emssim, emsdb
  tools/               dev PC admin setup and soak scripts (PowerShell)
```

The Go module (`github.com/abz1014/Qtec-EMS/edge/collector`) and the two pnpm packages are independent builds; CI workflows trigger only on their own paths. The complete map, including the `docs/` inventory, is in Appendix E.

### 4.3 Development and organisation hierarchy

Figure 9 shows who does what. The **user** is the product owner: sets goals and makes decisions. The **orchestrator** (Claude Opus) plans the waves, reviews every pull request against its acceptance criteria, runs audits on risky areas and merges by rule. A **planner agent** (Claude Opus) turns a goal into numbered tasks with dependencies and acceptance criteria. Up to **five worker agents** (Claude Sonnet) run in parallel, each in its own git worktree and branch, build and test a task and open a pull request.

![Figure 9: Development organisation, from product owner to merged code.](images/001/diagrams/06-org-hierarchy.png)

*Figure 9: Organisation hierarchy and the path of a change.*

```mermaid
flowchart TD
  U["User (product owner)"] --> O["Orchestrator (Claude Opus)<br/>plans, reviews, audits, merges by rule"]
  O <--> P["Planner agent (Claude Opus)"]
  O --> W1["Worker 1 (Sonnet)<br/>own worktree + branch"]
  O --> W2["Worker 2"]
  O --> W3["Worker 3"]
  O --> W4["Worker 4"]
  O --> W5["Worker 5"]
  W1 --> PR["Pull request per task"]
  W2 --> PR
  W3 --> PR
  W4 --> PR
  W5 --> PR
  PR --> CI["CI: 5 workflows"]
  CI --> M["Squash merge to main"]
```

**Decision OH-01 One orchestrator, a planner, and at most five parallel workers.** Reason: parallel workers cut calendar time (26 pull requests overnight); one reviewer keeps the quality bar uniform; more than five workers makes dependency and review load unmanageable. Alternatives: a single sequential agent (rejected: too slow for the schedule); unreviewed parallel merges (rejected). Status: in use.

### 4.4 Environment hierarchy

Figure 10 shows where things run. The dev PC hosts three separate environments that must not disturb each other: the frozen **soak** environment, the **showcase** environment and the **test** database cluster, plus the per-task worktrees. **CI** on GitHub Actions is the neutral gate. Site and cloud installations are future.

![Figure 10: Environment hierarchy.](images/001/diagrams/07-environments.png)

*Figure 10: Dev PC environments, CI and future environments.*

| Environment | Location | Purpose | Rule |
|---|---|---|---|
| Soak (frozen) | `D:\Qtec-EMS` at tag `phase2a-rc1`; service `QtechEmsCollector`; PostgreSQL 17 on port 5432 (`ems_dev`); collector health 9108; emssim on 5020/5021; `C:\ProgramData\QtecEMS` | Prove the Phase 2a release candidate for 8 hours | Never checked out, edited, built or committed in until the soak ends (about 21:05) |
| Showcase | `D:\Qtec-EMS-wt\demo-run` and `demo-main`; collector 9118; API and web 3118; DB on 5433 (`ems_demo`); simulator `demosim` on 5030/5031; Modbus Slave on 502 | Run the current `main` for demos | Scripts `start-demo`, `stop-demo`, `status`, `update-ui`, `set-load`, `unit` |
| Test DB cluster | User-mode PostgreSQL 17 + TimescaleDB on 5433 | Throwaway databases for Go and API tests | Used by workers; never holds production data |
| Worktrees | `D:\Qtec-EMS-wt\<task>` | One per task | Branch from `origin/main`; removed after merge |
| CI | GitHub Actions | Gate for every PR | Must be green to merge |
| Site / cloud (future) | Edge PC at a site; cloud copy | Production | Planned; see section 10 |

**Decision EH-01 Freeze the soak checkout.** Reason: the soak proves a specific build; a stray pull or rebuild would invalidate eight hours of evidence. Alternatives: copy the checkout (rejected: easy to drift). Status: in force; all work uses worktrees.

---

## 5. Steps completed

### 5.1 Overview of the build

| Stage | When (PKT) | How it was merged | Content |
|---|---|---|---|
| Planning and setup | 1 Dec (day) | Not code | Discussion, decisions, plan approval, dev PC setup including a PostgreSQL reinstall |
| Phase 2a build | 1 Dec 22:42 to 2 Dec 02:02 | 34 direct commits to `main` (before the pull-request process was introduced) | Repository skeleton, collector, database 0001, simulator, soak driver, CI; tag `phase2a-rc1` at 02:02 |
| Overnight run | 2 Dec 02:56 to 05:28 | Pull requests #1 to #26 | Phase 3 (aggregates, energy, query layer, backup), Phase 2b RTU, Phase 4 API, Phase 7 watchdog, documentation |
| SQL Server hybrid, waves 1 and 2 | 2 Dec 13:39 to 15:06 (plus fixes) | #27 to #36 | Plan and contract, seams, canonical schema, sync schema, jobs, sizing; fixes #32 and #33 |
| Showcase foundation | 2 Dec 15:13 to 16:23 | #37 to #43 | Simulator load profiles, API additions, web app with four screens, real-data fixes, a real collector bug |
| Test stability | 2 Dec 17:25 and 17:31 | #45 and #44 | Root-cause fixes for flaky tests and a migration race |

Repository size at `origin/main` `0731450` (after #45): 78 commits, 371 tracked files, about 28,900 lines of Go (including tests), about 6,900 lines of web source and about 3,300 lines of documentation under `docs/`. The Go tree has about 408 test functions and the API and web packages about 184 test cases (counted from source; subtests are not counted separately).

### 5.2 Phase status

| Phase / item | Status | Evidence | Not yet done |
|---|---|---|---|
| 2a Edge collector (simulator) | Code done and merged. Soak of `phase2a-rc1` running since 13:05:41. | Integration scenarios 1 to 14 in CI; admin setup verified 12:58; first disruption (meter outage at 13:35) passed | Sign-off after the soak ends (about 21:05) and the reboot check; results file `soak-results-2a-<date>.md` |
| 2b RTU and real meters | RTU and RTU-over-TCP code done, read-only | `rtubridge` tests, integration scenario with `emssim -rtu-over-tcp` | Test on a real COM port and a real PM5500; `config_drift` event; real counter behaviour |
| 3 Data layer | Done, exit criteria proven | `docs/phase3-exit.md`: daily kWh equals meter delta; reset is flagged, not a spike; one-year trend in 5.5 to 8.8 ms (limit 2 s) | One Karachi day of real `energy_kwh` against a meter display |
| 4 API | Done (REST, SSE relay, static serving, read-only) | `api-ci` unit and e2e tests; `apps/api/openapi.yaml` | Authentication and roles |
| Web UI foundation | Done (Overview, Meters, Energy, Events) | `web-ci` lint, typecheck, tests, build; live captures in this document | Alarms screen, settings, authentication, more meter types |
| SQL Server hybrid | Waves 1 and 2 done (H0, H1, H2, H3, H6, H8 sizing, H9, H10) | `mssql-ci` on SQL Server 2019 and 2022 | Waves 3 and 4 (H4, H5, H7, H8 runbook); option 3 tasks F1 to F10; client answers |
| 7 Hardening | Stall watchdog done (#23) | Unit tests and integration | Off-machine backups, restore drills, runbooks, edge PC hardening |
| 5, 6, 8 | Not started | n/a | See section 10 |

### 5.3 Pull requests

The table lists every merged pull request, in number order, with the time it was merged on 2 December (PKT, from the GitHub merge timestamp) and the area. PR numbers are not strictly time ordered because workers finished in parallel; Figure 11 shows the actual order. #44 and #45 are the root-cause fixes for CI flakes described in section 6.4. #46 was a throw-away experiment PR (baseline repeat of a flaky test, never to be merged) and was closed.

| PR | Merged (PKT) | Area | What it delivered |
|---|---|---|---|
| #1 | 2026-12-02 02:56 | 2a/3 | Collector model for 1-minute aggregates (avg/min/max/n_good) and their metrics |
| #2 | 2026-12-02 03:04 | 3 | Versioned DB migrations: golang-migrate file format and state table, applied by our scripts |
| #3 | 2026-12-02 03:07 | 2b | Read-only Modbus RTU and RTU-over-TCP transports |
| #4 | 2026-12-02 03:08 | 3 | Migration 0003: interval energy from raw counters, hourly and daily rollups |
| #5 | 2026-12-02 03:03 | 3 | 1-minute per-tag aggregator and live-cache observer |
| #6 | 2026-12-02 03:09 | 3 | SQLite buffer stores aggregates; schema upgrade to v1 |
| #7 | 2026-12-02 03:25 | 3 | Migration 0002: sample_1m, sample_1h, sample_1d, retention, columnstore |
| #8 | 2026-12-02 03:27 | 3/7 | Backup and restore scripts with CI restore verification |
| #9 | 2026-12-02 03:58 | 2b | RTU end to end: serial settings, RTU-over-TCP integration test, emssim -rtu-over-tcp |
| #10 | 2026-12-02 03:44 | 4 | /live/stream Server-Sent Events endpoint on the collector health server |
| #11 | 2026-12-02 03:32 | test | Two flaky tests fixed (DB outage backfill accounting, pacer timing) |
| #12 | 2026-12-02 03:38 | 3 | Store writes aggregates to sample_1m; test helper pauses Timescale jobs |
| #13 | 2026-12-02 03:53 | 3 | config_revision table and config_changed event on config sync |
| #14 | 2026-12-02 03:52 | 3 | Query layer: ems_trend, ems_energy, energy_daily_v (migration 0004) |
| #15 | 2026-12-02 03:46 | ci | CI refreshes continuous aggregates discovered from the catalog |
| #16 | 2026-12-02 03:53 | 3 | Sink carries 1-minute aggregates end to end, with outage backfill |
| #17 | 2026-12-02 03:58 | 4 | pnpm monorepo and read-only NestJS/Fastify API skeleton |
| #18 | 2026-12-02 04:11 | 4 | API history endpoints: trend, energy, events |
| #19 | 2026-12-02 04:37 | 3 | App wires the aggregator in; Phase 3 integration scenarios 12 to 14 |
| #20 | 2026-12-02 04:30 | 3 | Migration 0006: harden ems_compute_energy (advisory lock, bucket ownership, modulus validation) |
| #21 | 2026-12-02 04:52 | 2a | Driver: single open handle after an abandoned read |
| #22 | 2026-12-02 04:45 | 3 | Optional rollover_bits template field for counter rollover |
| #23 | 2026-12-02 05:00 | 7 | Stall watchdog: collector restarts itself when polling hangs |
| #24 | 2026-12-02 05:16 | chore | go.mod hygiene; pgtest helpers in the 0005 test |
| #25 | 2026-12-02 05:07 | docs | Phase 3 design, exit evidence, morning handoff |
| #26 | 2026-12-02 05:28 | docs | Corrected Phase 3 exit evidence and final CI status |
| #27 | 2026-12-02 13:39 | hybrid | SQL Server hybrid plan and DB-neutral contract (task H0) |
| #28 | 2026-12-02 13:46 | hybrid | API HistoryRepository seam and DB_ENGINE (H10) |
| #29 | 2026-12-02 14:16 | hybrid | Collector storage.Backend seam, Postgres moved behind it (H9) |
| #30 | 2026-12-02 13:56 | hybrid | cmd/emsdb skeleton: config, connectors, health, stream interfaces (H3) |
| #31 | 2026-12-02 14:25 | hybrid | Canonical SQL Server schema, appliers, tests, CI job (H1) |
| #32 | 2026-12-02 14:07 | fix | PowerShell 5.1: psql NOTICE no longer aborts apply-migrations.ps1; new Windows CI job |
| #33 | 2026-12-02 14:51 | test | Root cause of TestRestartWhileDBDown flake: interrupted shutdown write, test accounting fixed |
| #34 | 2026-12-02 14:40 | hybrid | SQL Server sync schema, procedures, grants, rpt.data_freshness (H2) |
| #35 | 2026-12-02 14:58 | hybrid | SQL Server ops jobs (migration 0007) and job scheduler (H6) |
| #36 | 2026-12-02 15:06 | hybrid | SQL Server sizing measurement and measured sizing figures (H8) |
| #37 | 2026-12-02 15:29 | showcase | emssim: realistic time-of-day load profiles and live load override |
| #38 | 2026-12-02 15:13 | 4 | API: latest values, overview, live SSE relay, static web serving, dev CORS |
| #39 | 2026-12-02 15:22 | web | Frontend foundation and Overview screen (React, Vite, TypeScript) |
| #40 | 2026-12-02 15:40 | web | Overview sparklines backfilled from trend API; hero axis fixed on real data |
| #41 | 2026-12-02 15:59 | web | Energy and Events pages |
| #42 | 2026-12-02 15:47 | web | Meter Detail page |
| #43 | 2026-12-02 16:23 | fix | Collector: re-read slow blocks right after a meter recovers; Never connected label; readable offline duration |
| #44 | 2026-12-02 17:31 | fix | Down-migrations pause TimescaleDB jobs and wait for idle workers before dropping (root cause: deadlock and server segfault from dropping objects under running job workers) |
| #45 | 2026-12-02 17:25 | fix | Sink Close finishes the in-flight write (root cause of flaky TestSmokeWithDatabase: service_stop diverted to the buffer) |

![Figure 11: Merge time of every pull request by area.](images/001/diagrams/09-pr-timeline.png)

*Figure 11: Pull request merge times (2 December, PKT), by area. Dense overnight cluster (#1 to #26), a gap while the soak was set up and the hybrid plan was made, then the hybrid waves and the web foundation.*

![Figure 12: GitHub CLI listing of merged pull requests.](images/001/evidence/e03-github-prs.jpg)

*Figure 12: Evidence from the GitHub CLI: the newest merged pull requests with merge timestamps (UTC, shown with a Z). Add 5 hours for PKT.*

### 5.4 Test and CI evidence

Five GitHub Actions workflows gate every change:

| Workflow | Runs on | What it checks |
|---|---|---|
| `collector-ci` | Linux (TimescaleDB 2.32.1-pg17 service) and Windows | gofmt, `go vet`, golangci-lint, migrations up, down, up and no-op up, `go test -race -v ./...`; on Windows `go vet` and `go test`; cross builds (windows/amd64, linux/amd64, linux/arm64) |
| `db-ci` | Linux and Windows | Backup and restore of a seeded database with row counts and content hashes compared; PowerShell 5.1 migration applier regression test |
| `api-ci` | Linux (TimescaleDB service) | `pnpm install --frozen-lockfile`, lint, unit tests, build, e2e tests against a throwaway database |
| `web-ci` | Linux, Node 22 | lint, typecheck, tests, build |
| `mssql-ci` | Linux, SQL Server 2019 and 2022 containers beside TimescaleDB | PostgreSQL migrations, MSSQL migrations up and down, schema, sync, jobs and sizing tests |

Latest runs on `main` at the time of writing: `collector-ci`, `api-ci` and `web-ci` were green on `4eca70b` (#43). `mssql-ci` was red on the 2022 container in the step "PostgreSQL migrations up, down, up"; the SQL Server 2019 leg was green. The cause was a race between down-migrations and the TimescaleDB job workers, fixed by PR #44 (merged 17:31; see 6.4); `mssql-ci` was green on the next run (`1ce39a9`). This is stated openly because it is the kind of defect the process exists to catch.

![Figure 13: Latest CI runs on main.](images/001/evidence/e04-ci-runs.jpg)

*Figure 13: Evidence from the GitHub CLI: workflow conclusions per commit on `main`, including the red `mssql-ci` run on the 2022 container.*

### 5.5 What the user can see today

The following screens were captured from the running showcase stack (simulated PM5500 meters plus one Modbus Slave meter). They are real data, not mock-ups.

![Figure 14: Energy page, hourly grain.](images/001/screens/s04-energy-hour.jpg)

*Figure 14: Energy, hour grain. Stacked bars per meter; hatched bars are partial buckets (data does not cover the whole period); a warning marker flags a gap or counter reset. Breakdown table and share donut below.*

![Figure 15: Energy page, daily grain.](images/001/screens/s05-energy-day.jpg)

*Figure 15: Energy, day grain (Asia/Karachi day). The whole bar is hatched because the day is still in progress.*

![Figure 16: Events timeline.](images/001/screens/s06-events.jpg)

*Figure 16: Events. Newest first, grouped by Karachi day: communication lost and restored per meter, service started. These rows are the audit trail written by the collector.*

![Figure 17: Meter Detail for a meter that never connected.](images/001/screens/s07-meter-offline.jpg)

*Figure 17: A meter that has never produced a reading shows dashes and "Offline, never connected", not zeros. Captured while the Modbus Slave meter was not yet connected.*

---

## 6. Planning and how it was followed

### 6.1 Planning documents

| Document | Purpose |
|---|---|
| Phase 1/2 setup specification (outside the repository) | The master specification: requirements, Modbus register research, phases |
| `docs/phase2a-plan.md` | Approved Phase 2a plan (1 Dec 2026): repository layout, design choices with reasons, tasks T0 to T22 with acceptance criteria, waves W0 to W8, risks, exit checklist |
| `docs/collector-design.md` | Design notes: why the collector behaves as it does, including a Phase 3 summary |
| `docs/phase3-design.md` | Phase 3 decisions: aggregates, retention, interval energy, query layer, migration format, config revisions, backup, RTU, SSE, API layering, CI, known limitations |
| `docs/phase3-exit.md` | Phase 3 exit criteria, each with the test that proves it |
| `docs/soak-test-2a.md`, `docs/admin-steps-2a.md` | Soak procedure (timeline, SQL checks, sign-off template) and the one-script admin setup |
| `docs/modbus-slave-setup.md`, `docs/dev-setup-windows.md`, `docs/backup-restore.md` | Setup and operations guides |
| `docs/sqlserver-hybrid-plan.md`, `docs/db-contract.md` | Hybrid plan with tasks H0 to H10 and F1 to F10, waves, risks, open client questions; DB-neutral contract that maps every PostgreSQL object to its SQL Server equivalent |
| `docs/MORNING-HANDOFF.md` | State of `main`, frozen items, ordered morning steps, open decisions and known limitations after the overnight run |
| `D:\Qtec-EMS-wt\demo-run\PRESENTER-SCRIPT.md` (outside the repository) | Script for the 19:00 showcase |

### 6.2 The method

1. **Plan before code.** A plan lists tasks with Goal, Files, Depends and Acceptance. Acceptance is something a test or command can prove.
2. **Waves.** Tasks are grouped into waves of independent tasks (at most five at a time) so workers do not collide on files. The critical path is named (for Phase 2a: T0, T1, T3/T4, T11, T16, T18, T19, T21, T22).
3. **Worker builds, orchestrator verifies.** The worker builds in its own worktree, runs the tests, and opens a pull request. The orchestrator reviews against the acceptance text and runs `go build ./... && go test ./...` (or the package equivalent) at wave boundaries.
4. **Audits on risky areas.** The Phase 3 energy function and the driver were audited after the first implementation (the known-limitations list is "audit-derived"). Audit findings produced real changes: migration 0006 hardening (advisory lock, bucket ownership, modulus validation, #20), single open handle after an abandoned read (#21), the corrected exit evidence (#26), and the "known limitations" list in `docs/phase3-design.md` section 13.
5. **Merge by rule** (section 9.3).
6. **Evidence is written down.** Exit criteria are mapped to named tests in `docs/phase3-exit.md`; the handoff document records what is not proven.

### 6.3 Plan versus outcome

**Phase 2a** (tasks T0 to T22, waves W0 to W8): T0 to T21 are merged as code (34 commits between 22:42 on 1 December and 02:02 on 2 December: environment, skeleton, config, decode, driver, quality, buffer, sink, poller, store, health, simulator, service wrapper, integration suite, soak procedure, CI; the release candidate tag is at 02:02). T22 (the 8-hour soak) is running. The Phase 2a exit checklist lives in `docs/phase2a-plan.md` section F; items other than the soak are covered by automated tests in CI, and the soak items are pending sign-off.

**Phase 3, 2b, 4, 7 items** (tasks T23 to T41 in the overnight session) all merged; the mapping is in the PR table (for example T25 = #4, T26 = #2, T27 = #3, T28 = #6, T29 = #12, T30 = #5, T31 = #14, T32 = #8, T33 = #16, T34 = #13, T35 = #9, T36 = #10, T37 = #19, T38 = #17, T39 = #23, T40 = #18, T41 = #25).

**SQL Server hybrid** (`docs/sqlserver-hybrid-plan.md`, section 9):

| Task | Content | Wave | Status | PR |
|---|---|---|---|---|
| H0 | Plan and DB-neutral contract | 1 | Done | #27 |
| H1 | Canonical SQL Server schema, appliers, CI | 1 | Done | #31 |
| H3 | `emsdb` skeleton: config, connectors, health | 1 | Done | #30 |
| H9 | Collector `storage.Backend` seam (pure refactor) | 1 | Done | #29 |
| H10 | API `HistoryRepository` seam and `DB_ENGINE` | 1 | Done | #28 |
| H2 | Sync schema, procedures, grants | 2 | Done | #34 |
| H6 | Ops jobs (retention, maintenance) and scheduler | 2 | Done | #35 |
| H8 | Sizing measurement (runbook part pending) | 2 | Sizing done | #36 |
| H4 | Meta and append streams | 3 | Pending | |
| H5 | Range-replace streams, reconcile, verify | 3 | Pending | |
| H7 | Conformance harness on both engines | 4 | Pending | |
| H8 (runbook) | Install, logins, secrets, Power BI | 4 | Pending | |
| F1 to F10 | Option 3 (SQL Server only): T-SQL energy and query, ingest backend, fan-out, API repository, cutover | later | Pending client decision | |

Measured sizing (H8, SQL Server Express 2019 and 2022, identical): per meter per year about 376 MB for `sample_1m` and 88 MB for `energy_1m` with the chosen layout (clustered primary key with PAGE compression), plus about 37 MB for `counter_reading`. The Express 10 GB limit is therefore a real constraint for many meters or long retention, which is why the plan has an Express profile (180 days of 1-minute data).

**Web foundation and showcase**: not in the original plan; added on 2 December (6.4 item 3).

### 6.4 Deviations and how they were handled

Each deviation is recorded as Decision / Reason / Alternatives / Status.

**1. TimescaleDB versus SQL Server leads to a hybrid plan**

- Decision: keep TimescaleDB as the system of record and add SQL Server as a reporting copy, with seams to allow SQL Server only later (AD-05).
- Reason: the overnight handoff (open decision 1) asked for confirmation of TimescaleDB; on 2 December a discussion of TimescaleDB versus SQL Server took place (the client may use SQL Server and Power BI; the open client questions are in section 10). A planner agent (Opus) produced the plan in the same session; waves 1 and 2 were built immediately because they are seams and a separate service that do not change collector behaviour or the soak baseline.
- Alternatives considered: switch to SQL Server now (rejected); ignore SQL Server (rejected: risk of rework).
- Status: waves 1 and 2 done; client answers pending (section 10).

**2. Soak baseline is `phase2a-rc1`, not current `main`**

- Decision: the 8-hour soak runs on the frozen release candidate; the aggregator, SSE and RTU code have CI evidence only.
- Reason: the soak must run against a fixed build while development continues in worktrees.
- Alternatives considered: soak current `main` (rejected: moving target). Open decision 2 in the handoff asks whether a second soak on newer `main` is required before field use.
- Status: soak running; second soak is an open decision.

**3. UI brought forward for the 19:00 showcase, as a permanent foundation**

- Decision: after the Modbus Slave proof at about 14:04, build backend additions and the frontend (React, Vite, TypeScript, "as polished as possible", all four screens) for the 19:00 showcase, using emssim and Modbus Slave, and treat it as the permanent foundation rather than a throw-away demo.
- Reason: the showcase needed something concrete to show; rewriting later would be waste.
- Alternatives considered: a static slide deck or a quick prototype (rejected).
- Status: done (#37 to #43). Authentication is not included (API and web are loopback only).

**4. Flaky tests are investigated to root cause, not re-run**

- Decision: a failing CI run is never simply re-run. Each flake gets a reproduction and a root cause.
- Reason: a flake is either a test bug or a real race; re-running hides both.
- Cases so far:
  - #11 (overnight): shutdown accounting and pacer timing.
  - #33: `TestRestartWhileDBDown`. The second instance was stopped about 0.4 s after start; a live flush in flight was diverted to the SQLite buffer. No data lost, but the test's accounting was wrong. Test fixed.
  - #45: `TestSmokeWithDatabase`. `Sink.Close` cancelled the run loop before flushing, so the final `service_stop` event could go to the buffer instead of the database. This is a product defect, not only a test defect: Close now completes the in-flight write. Merged at 17:25. Regression test `TestCloseLetsInFlightWriteFinish` fails before the fix.
  - #44: the original CI failure was `tuple concurrently deleted` in a down-migration. Stress runs showed the same class of fault more severely: TimescaleDB runs the jobs these migrations remove in background workers, and dropping objects under a running worker produced deadlocks (5 of 40 down runs on unfixed code) and once a server crash. The migration applier now pauses the jobs, waits for idle workers and resumes them afterwards; merged 17:31, and `mssql-ci` was green on the next run. #46 was a throw-away baseline-repeat PR (closed, never merged) used to measure the #45 flake before fixing it.
- Status: ongoing.

**5. Modbus Slave trial limit leads to emssim**

- Decision: use the Modbus Slave tool as an independent device for end-to-end proof, and use our own `emssim` for long runs and showcases.
- Reason: the end-to-end proof at about 14:04 read values from Modbus Slave into the EMS database, and also found that the trial version stops communicating after about 10 minutes (it needs a restart for a fresh 10). That makes it unusable for an 8-hour soak or a long demo. Static values also never exercise counters.
- Alternatives considered: buy a licence (not decided); rely on `emssim` only (rejected: loses the independent-device check).
- Status: `emssim` with realistic time-of-day load profiles (office, HVAC, production, lighting, site), smooth noise, consistent three-phase values and a live `load <unit> <kW>|auto` command (#37). Modbus Slave remains the "real Modbus device" moment of the showcase.

**6. A real collector bug found while preparing the showcase**

- Decision and finding: while building the Meter Detail page the demand tags showed "Meter is not responding" although the meter was online. Root cause in the poller (#43): after a communication blip, a slow block (demand, counters) was only re-read at its next aligned 60 s tick, so those tags stayed `comm_fail` for up to a minute while fast tags were good. The poller now re-reads a recovered device's slow blocks immediately. Regression test `TestSlowTagsRefreshedOnRecovery` fails without the fix.
- Reason this matters: it was found by looking at real data in the UI, which the CI tests had not covered. Building the UI has improved the collector.
- Status: fixed and merged.

**7. Windows PowerShell 5.1 and psql NOTICE**

- Finding: the migration script aborted on the dev PC because Windows PowerShell 5.1 treats native stderr (a psql `NOTICE`) as a terminating error (#32).
- Fix: the script decides success only by exit code and lowers `client_min_messages`; a Windows CI job reproduces the case.
- Status: fixed; found because the script was run on the real dev PC, not only in Linux CI.

**8. Go module path renamed**

- The placeholder `qtech-ems/edge/collector` was renamed to `github.com/abz1014/Qtec-EMS/edge/collector` before the first push (risk E6 in the plan), as the plan intended.

**9. Process change: pull requests from #1**

- The first Phase 2a build used 34 direct commits to `main` (single author, empty repository). From the overnight run onward every change is a pull request. The plan's approved change "after orchestrator review, a worker commits per task" was kept, with the pull request added as the merge vehicle.

---

## 7. Protections: current and planned

### 7.1 Principle

Protection is layered (Figure 18). Outer layers keep problems away from inner ones; inner layers still hold if an outer one fails. The innermost layer, never writing to the plant, is the most important and has the most independent enforcement. Status values: **Implemented** (in `main` and covered by tests or by a documented setup), **Dev PC only** (done on the development machine by a script or a manual step, not yet a product feature), **Planned (phase)**, or **Open** (waiting for a decision).

![Figure 18: Layers of protection.](images/001/diagrams/10-protections.png)

*Figure 18: Defence in depth. Layers 1 to 6 exist today; the dashed box lists what is planned and not yet implemented.*

```mermaid
flowchart TB
  A["1 Process and supply chain<br/>PR, CI gates, pinned versions, merge rule"]
  B["2 Network exposure<br/>loopback only, firewall, CORS"]
  C["3 Host and secrets<br/>locked password files, redaction"]
  D["4 Database<br/>least privilege, read-only sessions, backups"]
  E["5 Data integrity and reliability<br/>quality, idempotency, buffer, watchdog"]
  F["6 OT safety<br/>read-only Modbus FC3/FC4"]
  A --> B --> C --> D --> E --> F
```

### 7.2 Protection register

| # | Area | Protection | Status | Where / evidence |
|---|---|---|---|---|
| P-01 | OT safety | Driver interface has no write method; only FC3 and FC4 constructors exist | Implemented | `internal/driver`; collector-design section 4 |
| P-02 | OT safety | `ParseFunctionCode` and config validation reject any function code other than 3 and 4 | Implemented | `internal/driver`, `internal/config` tests |
| P-03 | OT safety | Run-time guard rejects a forged function code (for example 6) before any I/O | Implemented | driver unit test |
| P-04 | OT safety | AST test scans the driver package for `Write*` calls; integration tests assert the test server saw zero write attempts | Implemented | driver test, integration scenario 11 |
| P-05 | Network | Collector health server (`/healthz`, `/metrics`, `/live`, `/live/stream`) binds loopback only; a non-loopback address makes config validation fail | Implemented | `collector validate`; unit tests |
| P-06 | Network | API binds `127.0.0.1` by default and refuses a non-loopback `API_HOST` unless `API_ALLOW_REMOTE=1` (which logs a warning) | Implemented | `apps/api/src/config.ts`, `config.spec.ts` |
| P-07 | Network | PostgreSQL listens on localhost only; the inbound "PostgreSQL Server" firewall rules (TCP and UDP, any port, Public profile) are disabled, not deleted | Dev PC only | `tools/dev-admin-setup.ps1` step Firewall; `docs/admin-steps-2a.md` |
| P-08 | Network | API CORS limited to `http://localhost:5173` and `http://127.0.0.1:5173` (Vite dev); production is same-origin | Implemented | `apps/api/src/common/cors.ts` |
| P-09 | Secrets | Database password comes from an environment variable or a password file; a `password:` key in YAML is rejected by strict decoding | Implemented | `internal/config` |
| P-10 | Secrets | Service secret file under `C:\ProgramData\QtecEMS\secrets` with inheritance removed (SYSTEM read, Administrators full) | Dev PC only | admin setup step ServiceSecret; backup guide uses the same ACL pattern |
| P-11 | Secrets | Config type redacts secrets in logs (`LogValue()`); a sentinel test asserts the password never appears in logs or `%v` output; `emsdb` rejects a `password:` key and scrubs connection errors | Implemented | `internal/config`, `internal/emsdb/redact` tests |
| P-12 | Secrets | No secrets in the repository, DSNs or logs; scripts read secrets into process variables only and never print them | Implemented (process) | admin and demo scripts; review |
| P-13 | Data integrity | Quality codes on every value (0 good, 2 comm_fail, 3 bad_value, 4 config_error; 1 stale is cache-only); database CHECK allows 0, 2, 3, 4 only | Implemented | migration 0001; Appendix D |
| P-14 | Data integrity | Idempotent writes (`ON CONFLICT DO NOTHING`), UTC timestamps truncated to the millisecond, so replay after an outage or crash cannot duplicate | Implemented | `internal/store`/`storage/pg`; integration tests |
| P-15 | Data integrity | SQLite buffer (WAL, `synchronous=FULL`, size cap with defined eviction order), backfill oldest first, dead-letter for poison rows | Implemented | `internal/buffer`, `internal/sink` |
| P-16 | Data integrity | Energy: counter reset is flagged (status 2), rollover handled with a validated modulus (status 3), gaps flagged (status 1); never a spike | Implemented | migrations 0003, 0006; `docs/phase3-exit.md` |
| P-17 | Data integrity | Advisory lock and bucket ownership make overlapping `ems_compute_energy` runs safe | Implemented | migration 0006; `TestConcurrentOverlappingRuns` |
| P-18 | Data integrity | UI never shows a bad or missing value as a number or as zero | Implemented | `apps/web` quality helpers and tests |
| P-19 | Reliability | Windows service `QtechEmsCollector`, automatic start, restart on failure; no dependency on the PostgreSQL service | Implemented | `cmd/collector`; admin setup |
| P-20 | Reliability | Stall watchdog restarts the collector when polling hangs (default 10 x fast interval for 30 s) | Implemented | PR #23 |
| P-21 | Reliability | Clock-jump detection (`clock_jump` events); Windows time sync configured with NTP peers | Implemented (events), Dev PC only (time sync) | `internal/clockwatch`; admin step TimeSync |
| P-22 | Reliability | 8-hour soak test with scripted outages (meter, database, restart, reboot, kill) | In progress | `docs/soak-test-2a.md`; running since 13:05:41 |
| P-23 | Database | Roles: collector writes the history and config tables; API uses a read-only role with SELECT and EXECUTE on `ems_trend` and `ems_energy`; sessions set `default_transaction_read_only=on`; at most 5 pooled connections; parameterised queries only | Implemented (API side); role creation is a deployment step | `apps/api/src/db/db.service.ts`; `db/README.md` |
| P-24 | Database | SQL Server: `ems_sync` login can only EXECUTE the `sync.*` procedures; `ems_report` login has SELECT on `rpt` only; Windows authentication supported; trust-server-certificate only for loopback | Implemented (schema and roles); not deployed | `db/mssql/migrations` 0005, 0006; `emsdb` config rules |
| P-25 | Database | Retention in batches of at most 4000 rows (no lock escalation) on SQL Server; TimescaleDB policies on PostgreSQL | Implemented | `ops.apply_retention`; migration 0002 |
| P-26 | Database | Backup (`pg_dump -Fc` with checksum, newest 14 kept) and restore into a new database; CI restores a seeded database and compares row counts and content hashes | Implemented (scripts, CI). Scheduling is a dev PC step | `db/scripts`, `db-ci`; `docs/backup-restore.md` |
| P-27 | Supply chain and process | Pinned versions: lockfile with `--frozen-lockfile`, exact dependency versions in the API, pinned golangci-lint, pinned TimescaleDB and SQL Server images | Implemented | `pnpm-lock.yaml`, workflows |
| P-28 | Supply chain and process | CI gates: gofmt, vet, golangci-lint, `go test -race`, migrations up/down/up, Windows and Linux builds, lint, typecheck and tests for API and web | Implemented | five workflows |
| P-29 | Supply chain and process | Pull request per task; merge only when green and up to date with `main`; squash merge; never force-push `main` | Implemented (by rule) | section 9.3 |
| P-30 | Supply chain and process | GitHub branch protection on `main` | **Planned**; not enabled (verified 2 Dec: API reports "Branch not protected"). The repository is public, so this is also a visibility risk | section 10 |
| P-31 | Access | Authentication and roles (RBAC) for API and web | **Implemented (Phase A)**: local users with opaque server-side sessions (HttpOnly, SameSite=Strict cookie, CSRF header, lockout after 5 failures), four roles (viewer, operator, engineer, admin) enforced in API and UI; `AUTH=off` only on loopback. OIDC / Active Directory remains open | decision D-04 (local scheme chosen), EMS-DOC-003 AD-A3 |
| P-32 | Access | TLS / HTTPS for API and web | Planned (with authentication, before exposure) | |
| P-33 | Access | Audit log of user actions | **Implemented (Phase A)**: `app.audit_event` records logins, logouts, session, user and hierarchy changes (never secrets); admins read it through `GET /audit` | EMS-DOC-003 |
| P-34 | Operations | Alarm engine and notifications | Planned (Phase 5); edge or server is open | open decision D-06 |
| P-35 | Operations | MQTT and cloud copy with mutual TLS (mTLS) | Planned (Phase 6); broker and scope open | open decision D-07 |
| P-36 | Supply chain and process | Dependency scanning: Dependabot and CodeQL | Planned | |
| P-37 | Operations | Backup schedule on every site, off-machine copy, quarterly restore drill | Planned (Phase 7) | `docs/backup-restore.md` |
| P-38 | Database | SQL Server TLS (`encrypt=strict` with a valid certificate when not loopback) | Planned (when the client server is known) | hybrid plan section 2 |
| P-39 | Operations | Hardening of the edge PC (service account, local firewall profile, disk encryption, update policy) | Planned (Phase 7) | |
| P-40 | Operations | Incident and recovery runbook | Planned (Phase 7) | |

### 7.3 Decisions still open with the client

These protections depend on answers that only the client can give: the authentication scheme (token, OIDC, Active Directory), TLS certificate source, the SQL Server edition, location and authentication policy, who owns backups and patching, and whether the cloud copy is in scope. They are collected in section 10.

---

## 8. Timeline

All times are PKT (UTC+5). "Z" marks UTC. Times marked "about" come from the orchestrator's session record and are not logged in git.

### 8.1 Monday 1 December: discussion, decisions and setup

| Time | Event | Source |
|---|---|---|
| Day | Discussion of scope and the master specification; decisions on tag count (27 + 1 derived), migration format, simulator strategy, loopback-only rule | `docs/phase2a-plan.md` "approved changes" |
| Day | Phase 2a plan approved (dated 2026-12-01) | plan header |
| Day | Dev PC set up: Go, Git, PostgreSQL 17 (reinstalled) and the TimescaleDB Windows build; time sync checked (last successful sync 19:14:36 recorded in `docs/dev-setup-windows.md`) | `docs/dev-setup-windows.md`; session record |
| 22:42 | First commit: plan and Windows setup guide | git |
| 22:45 to 02:02 | Phase 2a build by parallel workers (34 direct commits): skeleton, decode, driver, quality, buffer, sink, poller, store, health, simulator, integration suite, service wrapper | git |

### 8.2 Overnight, 1 to 2 December

| Time | Event | Source |
|---|---|---|
| 00:31 | Collector command with Windows service, validate and rotating logs | git |
| 00:57 | Dev PC admin setup script and checklist | git |
| 01:40 | Automated soak driver | git |
| 02:02 | Release candidate tag `phase2a-rc1` (last direct commit) | git tag |
| 02:56 to 05:28 | Pull requests #1 to #26: Phase 3 data layer (aggregates, interval energy, query layer, backup), Phase 2b RTU, Phase 4 API skeleton and history endpoints, Phase 7 stall watchdog, hardening migration 0006, documentation and handoff | GitHub |
| 05:28 | Last overnight merge (#26); handoff written (`docs/MORNING-HANDOFF.md`) | GitHub |

### 8.3 Wednesday 2 December: detailed timeline

Figure 19 shows the day as a Gantt chart, followed by the table. Solid facts come from GitHub merge timestamps and the orchestrator's record. Items without a logged time are labelled "about" and drawn faded.

![Figure 19: Gantt chart of 2 December.](images/001/diagrams/08-gantt-today.png)

*Figure 19: The day on 2 December (PKT). Bars with a diamond are single events.*

```mermaid
gantt
  title 2 December 2026 (PKT)
  dateFormat HH:mm
  axisFormat %H:%M
  section Dev PC
  Admin setup (dry run, done, verified)     :done, a1, 12:56, 2m
  Phase 2a soak (8 h)                       :active, s1, 13:05, 480m
  section SQL Server hybrid
  DB discussion and hybrid plan (about)     :b1, 13:15, 24m
  Wave 1 (H0 H1 H3 H9 H10, fixes)           :done, w1, 13:39, 46m
  Wave 2 (H2 H6 H8)                         :done, w2, 14:25, 41m
  section Proofs
  Modbus Slave end-to-end proof (about)     :milestone, m1, 14:04, 0m
  Team briefing document (about)            :b2, 14:30, 30m
  section Showcase foundation
  Decision for 19:00 showcase (about)       :b3, 14:15, 20m
  API, simulator and web (#37 to #43)       :done, u1, 14:35, 108m
  Final run-through                         :milestone, m2, 16:27, 0m
  section Documentation
  EMS-DOC-001                               :d1, 17:16, 84m
  section Evening
  Live presentation                         :crit, p1, 19:00, 45m
  Soak ends, reboot check                   :s2, 21:05, 30m
```

| Time | Event | Source |
|---|---|---|
| 12:56 | Admin setup dry run (`dev-admin-setup.ps1 -DryRun`) | orchestrator record |
| 12:58 | Admin setup completed and verified (TimescaleDB, migrations, firewall, time sync, service secret, service install) | orchestrator record |
| 13:05:41 | Soak started (08:05:41Z): emssim and the service `QtechEmsCollector` on `phase2a-rc1` | orchestrator record |
| 13:35 | First scripted disruption (Modbus outage, T+0:30) passed | orchestrator record |
| about 13:05 to 13:39 | Disk scan and 23.5 GB cleanup; discussion TimescaleDB versus SQL Server; Opus planner produces the hybrid plan (exact times not logged; order from the session record) | orchestrator record |
| 13:39 | #27 SQL Server hybrid plan and DB contract (H0) merged | GitHub |
| 13:46 | #28 API `HistoryRepository` seam (H10) | GitHub |
| 13:56 | #30 `emsdb` skeleton (H3) | GitHub |
| about 14:04 | Modbus Slave end-to-end proof: values typed into Modbus Slave appear in the EMS database; trial version found to stop after about 10 minutes | orchestrator record |
| 14:07 | #32 migration script fix for Windows PowerShell 5.1 | GitHub |
| 14:16 | #29 collector `storage.Backend` seam (H9) | GitHub |
| 14:25 | #31 canonical SQL Server schema (H1) | GitHub |
| about 14:15 to 14:35 | Decision: build backend and frontend for the 19:00 showcase as the permanent foundation (React, Vite, TypeScript, polished, four screens, using emssim and Modbus Slave) | orchestrator record |
| about 14:30 to 15:00 | Team briefing Word document written | orchestrator record |
| 14:40 | #34 sync schema, procedures, grants (H2) | GitHub |
| 14:51 | #33 flaky `TestRestartWhileDBDown` root-caused and fixed | GitHub |
| 14:58 | #35 SQL Server ops jobs and scheduler (H6) | GitHub |
| 15:06 | #36 SQL Server sizing (H8) | GitHub |
| 15:13 | #38 API: latest, overview, live SSE relay, web serving | GitHub |
| 15:22 | #39 web foundation and Overview screen | GitHub |
| 15:29 | #37 emssim realistic load profiles and live load override | GitHub |
| 15:40 | #40 real-data fixes (sparkline backfill, hero axis) | GitHub |
| 15:47 | #42 Meter Detail page | GitHub |
| 15:59 | #41 Energy and Events pages | GitHub |
| 16:23 | #43 presentation polish including the real collector bug (slow blocks not re-read after recovery) | GitHub |
| about 16:27 | Final run-through of the showcase (screenshots in this document were taken from this stack) | orchestrator record; screenshot timestamps |
| 17:16 | Documentation worktree created, EMS-DOC-001 started | git worktree |
| 17:25 | #45 sink Close fix merged | GitHub |
| 17:31 | #44 down-migration job race fix merged | GitHub |
| 18:40 | Start of quiet period: no heavy work on the dev PC | schedule |
| 19:00 to 19:45 | Live presentation on the dev PC | schedule |
| about 21:05 | Soak ends (T+8:00); then reboot, restart of emssim and `soak-post-reboot-check.ps1` | `docs/soak-test-2a.md`, `docs/MORNING-HANDOFF.md` |

Soak schedule derived from the procedure (start 13:05:41): meter outage 13:35 (T+0:30, 5 minutes); PostgreSQL outage 14:05 (T+1:00, 30 minutes); service restart 15:05 (T+2:00); reboot 15:35 (T+2:30, deferred by the script, which does not reboot the PC; done by hand at the end); power factor lead test 16:05; block-split test 16:35; kill and restart test 17:35; idle to 21:05. Only the first disruption is reported as passed in this document. The driver writes the outcomes to `results.md` under `C:\ProgramData\QtecEMS\soak\`, which was not read for this document.

---

## 9. How we built it

### 9.1 The working loop

1. The product owner states a goal. The orchestrator asks the planner agent for a plan (tasks, dependencies, acceptance).
2. The orchestrator creates a worktree per worker, from `origin/main`: `git worktree add D:\Qtec-EMS-wt\<task> -b <type>/<name> origin/main`.
3. Each worker implements its task in its worktree and runs the local checks: `go vet`, `go test` (with `-race` for concurrency changes) in `edge/collector`, or `pnpm -r lint`, `test` and `build` for the apps.
4. The worker commits using conventional commit messages (`feat(...)`, `fix(...)`, `test(...)`, `docs`, `refactor`, `chore`, `ci`) and opens a pull request that explains the change, the root cause for a fix, and the tests.
5. CI runs (Figure 20). The orchestrator reviews the diff against the acceptance text and audits risky areas.
6. Merge by rule (9.3). The branch is deleted and the worktree removed.

![Figure 20: From task to main.](images/001/diagrams/11-pr-flow.png)

*Figure 20: The pull request flow and the merge rule.*

```mermaid
flowchart LR
  T["Task spec"] --> W["Worker in own worktree"] --> PR["Pull request"] --> CI["CI"] --> R["Review"]
  R --> U{"Up to date with main<br/>and all checks green?"}
  U -- "no: rebase, force-with-lease, wait CI" --> CI
  U -- yes --> M["gh pr merge --squash --delete-branch"]
```

### 9.2 Worktrees

A worktree is another working folder of the same repository on its own branch. Benefits: five workers can build at once without stepping on each other; half-finished work never appears in the soak checkout; a worktree is cheap to delete. Folder layout under `D:\Qtec-EMS-wt\`: one folder per task, plus `demo-run` and `demo-main` for the showcase and `TESTDB.md` (instructions for the test cluster). `D:\Qtec-EMS` itself is the soak checkout and stays frozen until the soak ends.

### 9.3 The merge rule

1. `git fetch origin`, then, as a separate command, `git rev-list --count HEAD..origin/main`.
2. If the count is not zero: rebase onto `origin/main`, `git push --force-with-lease` to the feature branch, and wait for CI again.
3. When the count is zero and every check is green: `gh pr merge <number> --squash --delete-branch` as a standalone command.
4. Never force-push `main`. Never merge on red. Remove the worktree after the merge.

Reason for keeping steps 1 and 3 as separate commands: the merge decision is then made on the actual, visible output of the check, not on an assumption inside a chained command.

### 9.4 Running locally

Collector and simulator (no admin rights needed; see `edge/collector/README.md`):

```powershell
cd edge\collector
.\scripts\build.ps1                                   # cross builds into dist\
.\dist\emssim-windows-amd64.exe                       # simulator on 127.0.0.1:5020, units 10 to 13
.\dist\collector-windows-amd64.exe validate -config config\site.emssim.yaml
.\dist\collector-windows-amd64.exe run -config config\site.emssim.yaml
Invoke-RestMethod http://127.0.0.1:9108/healthz       # health; also /metrics, /live
```

API and web (Node 22, pnpm 10):

```powershell
pnpm install
pnpm --filter @qtech-ems/api build
$env:DATABASE_URL = "<read-only role DSN>"            # never commit this
pnpm --filter @qtech-ems/api start                    # 127.0.0.1:3000 by default
pnpm --filter @qtech-ems/web dev                      # http://localhost:5173, /api proxied to the API
pnpm --filter @qtech-ems/web dev:mock                 # simulated API and live stream, no backend needed
pnpm -r lint; pnpm -r test; pnpm -r build             # the same checks CI runs
```

Checks before a pull request: `gofmt -l .` (no output), `go vet ./...`, `go test -race ./...` (database tests need `EMS_TEST_DSN` pointing at a TimescaleDB, otherwise they skip), and for the apps `pnpm -r lint`, `test`, `build`.

Showcase scripts in `D:\Qtec-EMS-wt\demo-run` (these are outside the repository, read from the working folder):

| Script | Purpose |
|---|---|
| `start-demo.ps1` | Start the simulator (`demosim`, 127.0.0.1:5030, control port 5031), the collector (health 9118) and the API (3118); safe to re-run |
| `stop-demo.ps1` | Stop only the processes recorded in the folder's pid files |
| `status.ps1` | Process state, collector health, API status codes, latest kW per meter and its age |
| `update-ui.ps1` | Rebuild API and web from the latest `origin/main` and restart the API only (about one minute; the presenter script says not to run it after 18:15) |
| `set-load.ps1 <unit> <kW>\|auto` | Override a simulated meter's load live, for example `set-load.ps1 11 75` |
| `unit.ps1 <unit>\|all on\|off` | Take a simulated meter offline or online to show comm-fail and recovery |

![Figure 21: API health and device list.](images/001/evidence/e01-api-health.jpg)

*Figure 21: Live capture of the API: `/api/v1/health` reports `db: up` and `live: up`; `/api/v1/devices` lists the five configured meters.*

![Figure 22: Collector health and metrics.](images/001/evidence/e02-collector-health.jpg)

*Figure 22: Live capture of the showcase collector: `/healthz` is OK; metrics show database up, empty buffers, four meters online, the Modbus Slave meter (ms-10) offline with 115 connection errors, since no Modbus Slave was connected at the time, and the rows written so far.*

### 9.5 Reviewing and auditing

Review checks the diff against the task's acceptance criteria, then the tests, then the surrounding behaviour. Audits go further on areas where a silent error costs real money or data: energy calculation, the sink and buffer, the migration applier, read-only enforcement. Audit results become tests and entries in `docs/phase3-design.md` section 13 (known limitations).

---

## 10. Open decisions, risks and next steps

### 10.1 Open decisions

| ID | Decision | State | Who |
|---|---|---|---|
| D-01 | Soak sign-off for Phase 2a, and whether a second soak on newer `main` is required before field use (the aggregator, SSE and RTU paths have CI evidence only) | Soak ends about 21:05 | Product owner |
| D-02 | SQL Server answers from the client: version and edition, location, readers (Power BI Import or DirectQuery), latency, sites per database, retention in SQL Server, authentication, backup and patch ownership, option 3 timing, report shapes, collation. Full list: `docs/sqlserver-hybrid-plan.md` section 13 | Pending; blocks hybrid waves 3 and 4 and option 3 | Client |
| D-03 | Retention sign-off: defaults are raw `sample` 90 days, `sample_1m` 730 days, everything else forever (Express profile: 180 days of 1-minute data) | Defaults in place; owner to confirm | Product owner |
| D-04 | API and web authentication and roles (token, OIDC, Active Directory) and TLS | Local users, sessions and roles are implemented (Phase A). TLS is supported (`TLS_CERT_FILE`/`TLS_KEY_FILE` or `TLS_OFFLOAD=1`; a remote bind requires it). Still open: whether to add OIDC or Active Directory, and the production certificate | Product owner, client |
| D-05 | Node 22 versus 24 | CI, `.nvmrc` and `engines` use 22 (LTS); switch if preferred | Engineering |
| D-06 | Alarm engine location: edge (works offline) or server (sees all sites) | Not decided | Product owner |
| D-07 | MQTT broker choice and whether a cloud copy is in scope | Not decided | Product owner, client |
| D-08 | Power factor averaging: arithmetic minute average today; alternatives are energy-weighted or min/max only | Open; check on real loads | Engineering |
| D-09 | Migration tool: golang-migrate format with our appliers is in place; decide before the first cloud deployment whether to adopt a tool | Open, low urgency | Engineering |

### 10.2 Risks

| ID | Risk | Mitigation | Status |
|---|---|---|---|
| R-01 | No test yet on a physical meter or a real RS-485 line (counter behaviour, PF sign, timing) | Phase 2b bench test: one PM5500 on a USB-RS485 adapter, hours of clean polling, one Karachi day of kWh against the meter display | Open |
| R-02 | CI flakes hide or mimic real races | Root-cause every flake (6.4 item 4); #44 and #45 merged | Active |
| R-03 | The repository is public and `main` is not protected | Enable branch protection; confirm no secrets in history (none known); decide on visibility | Open |
| R-04 | No authentication: anyone who can reach the API port can read data | Loopback-only defaults; authentication before exposure | Mitigated by default, not solved |
| R-05 | Backups are on the same machine | Off-machine copy and restore drill (Phase 7) | Open |
| R-06 | Energy recompute window is 2 hours (every 5 minutes) and 8 days (daily); older late data needed a manual recompute | Migration 0020 (C-9, DB-H6): late rows are noted and the late meter is recounted by a job every 15 minutes; manual `ems_recompute_energy_range` remains | Closed by C-9 (pending merge) |
| R-07 | SQL Server Express 10 GB limit with many meters or long retention | Express profile (180 days), sizing measured, partitioning task F9 if needed | Planned |
| R-08 | The Modbus Slave trial stops after about 10 minutes, so it cannot support long demonstrations | Use `emssim` for long runs; restart for a fresh 10 minutes | Accepted |
| R-09 | Windows serial (`modbus_rtu`) is untested on hardware; only RTU-over-TCP is tested | Phase 2b hardware test | Open |
| R-10 | `ems_energy` returns whole buckets for partial ranges (flagged `complete = false`) | UI shows "partial"; documented | Known limitation |

### 10.3 Next steps

1. Finish the soak, run the reboot check, write `soak-results-2a-<date>.md`, and decide whether to move `D:\Qtec-EMS` to `main` (take a backup first; migrations 0002 to 0006 are pending on `ems_dev`).
2. Confirm that all five workflows stay green on `main` after #44 and #45 (collector-ci was still running on `1ce39a9` when this was written).
3. Obtain the client answers (D-02) and build hybrid waves 3 and 4 (streams, reconcile, conformance, runbook).
4. Phase 2b hardware test of RTU and counters (R-01, R-09).
5. Decide whether OIDC or Active Directory is needed on top of the Phase A local authentication (D-04), and provision the TLS certificate before network exposure.
6. Decide the alarm engine location (D-06) and build alarms.
7. Enable branch protection, Dependabot and CodeQL (P-30, P-36).
8. Off-machine backups, restore drill and runbooks (Phase 7).
9. Next official document: EMS-DOC-002 (see `docs/official/README.md`).

---

## Appendix A: Figure index and screenshot gallery

| Figure | File | What it shows |
|---|---|---|
| 1 | `images/001/screens/s01-overview.jpg` | Overview screen with live data |
| 2 | Mermaid in section 2.1; `images/001/diagrams/01-architecture.png` | End-to-end architecture |
| 3 | `images/001/diagrams/03-tiers.png` | Tiers and layers |
| 4 | `images/001/diagrams/02-collector-layers.png` | Collector layers |
| 5 | `images/001/diagrams/04-data-layers.png` | Data layers |
| 6 | `images/001/screens/s02-meter-detail.jpg` | Meter Detail, HVAC Plant |
| 7 | `images/001/screens/s03-data-quality.jpg` | Data quality table (44 tags) |
| 8 | `images/001/diagrams/05-data-hierarchy.png` | Site, connection, device, tag, template |
| 9 | `images/001/diagrams/06-org-hierarchy.png` | Development organisation |
| 10 | `images/001/diagrams/07-environments.png` | Environments |
| 11 | `images/001/diagrams/09-pr-timeline.png` | Pull request merge timeline |
| 12 | `images/001/evidence/e03-github-prs.jpg` | GitHub CLI: merged PRs |
| 13 | `images/001/evidence/e04-ci-runs.jpg` | GitHub CLI: CI runs on main |
| 14 | `images/001/screens/s04-energy-hour.jpg` | Energy, hour grain |
| 15 | `images/001/screens/s05-energy-day.jpg` | Energy, day grain |
| 16 | `images/001/screens/s06-events.jpg` | Events timeline |
| 17 | `images/001/screens/s07-meter-offline.jpg` | Meter that never connected |
| 18 | `images/001/diagrams/10-protections.png` | Layers of protection |
| 19 | `images/001/diagrams/08-gantt-today.png` | Gantt, 2 December |
| 20 | `images/001/diagrams/11-pr-flow.png` | Pull request flow |
| 21 | `images/001/evidence/e01-api-health.jpg` | API health capture |
| 22 | `images/001/evidence/e02-collector-health.jpg` | Collector health capture |
| 23 | `images/001/screens/s08-overview-1366.jpg` | Overview at 1366 px width (laptop) |

![Figure 23: Overview at laptop width (1366 px).](images/001/screens/s08-overview-1366.jpg)

*Figure 23: The same Overview screen at 1366 px width. The layout adapts to smaller screens.*

Diagram sources: the Mermaid blocks in this document are the editable sources of Figures 2, 8, 9, 18, 19 and 20. The PNG renderings were produced with a small script from the same content (Figures 2 to 5, 8 to 11, 18 to 20) and are stored with the document for viewers that do not render Mermaid and for the Word copy. Screenshots are JPEG, about 85 percent quality, at most 1600 pixels wide.

## Appendix B: API endpoints

Prefix `/api/v1`. Source: `apps/api/openapi.yaml` and `apps/api/README.md`. All endpoints are `GET`; the API has no write endpoints by design. Errors are JSON `{statusCode, error, message}` with no stack traces; a database outage on data endpoints returns 503.

| Path | Purpose | Key parameters |
|---|---|---|
| `/health` | `{status, db, live, version}`; `db` and `live` are `up` or `down` (HTTP 503 only when `db` is down) | none |
| `/devices` | List devices: `id, name, template, unit_id, connection, enabled` | none |
| `/devices/{id}` | One device (404 if missing) | `id` matching `^[A-Za-z0-9_.-]{1,64}$` |
| `/devices/{id}/tags` | Tags of a device: `key, unit, is_counter, meta` | `id` |
| `/devices/{id}/latest` | Newest stored value per tag (last 3 days) with quality and time | `id` |
| `/overview` | All devices with online state, latest values and today's energy (`today_kwh`, `today_complete`) | none |
| `/live` | Server-Sent Events relay of the collector live stream (max 50 clients, 503 beyond). Events: `snapshot`, `update`, `device`, `ping` | none |
| `/devices/{id}/tags/{key}/trend` | Analog trend with automatic resolution (1m, 1h, 1d): `ts, avg, min, max, nGood` | `from`, `to` (ISO 8601 with offset, span at most 5 years), `maxPoints` 10 to 5000 (default 2000) |
| `/energy` | Interval energy per counter tag; energy as string, `energyKwh` for Wh tags, `nOk`, `nGap`, `nReset`, `complete` | `deviceId`, `tagKey` (repeat or comma list, at most 50 combinations), `from`, `to`, `grain=hour|day|month` |
| `/events` | Events newest first with cursor paging | optional `deviceId`, `kind`, `from`, `to`; `limit` 1 to 500 (default 100); `cursor` |

Environment variables: `DATABASE_URL` (required), `API_HOST` (default `127.0.0.1`), `API_PORT` (default 3000), `API_ALLOW_REMOTE`, `DB_ENGINE` (only `postgres`), `LIVE_URL` (default collector `/live/stream`), `ONLINE_THRESHOLD_S` (default 15), `WEB_DIST`.

## Appendix C: Tag list (PM5500 template)

Source: `edge/collector/templates/schneider_pm5500.yaml`. Registers are PM5500 Modbus addresses (Base-1 wire addresses are derived by the registry). 43 register tags plus the derived `pf_total_lead`.

| Group | Tag keys | Registers | Type | Unit | Block |
|---|---|---|---|---|---|
| Current | `i_a`, `i_b`, `i_c`, `i_n`, `i_avg` | 3000, 3002, 3004, 3006, 3010 | float32 | A | basic |
| Voltage L-L | `v_ab`, `v_bc`, `v_ca`, `v_ll_avg` | 3020, 3022, 3024, 3026 | float32 | V | basic |
| Voltage L-N | `v_an`, `v_bn`, `v_cn`, `v_ln_avg` | 3028, 3030, 3032, 3036 | float32 | V | basic |
| Active power | `p_a`, `p_b`, `p_c`, `p_total` | 3054, 3056, 3058, 3060 | float32 | kW | basic |
| Reactive power | `q_total` | 3068 | float32 | kVAR | basic |
| Apparent power | `s_total` | 3076 | float32 | kVA | basic |
| Power factor | `pf_total` (plus derived `pf_total_lead`) | 3084 | pf4q | none | basic |
| Frequency | `freq` | 3110 | float32 | Hz | basic |
| Energy counters | `e_act_del`, `e_act_rec` | 3204, 3208 | int64 | Wh | energy |
| Energy counters | `e_react_del`, `e_react_rec` | 3220, 3224 | int64 | VARh | energy |
| Apparent energy | `e_app_del`, `e_app_rec`, `e_app_sum`, `e_app_net` | 3236, 3240, 3244, 3248 | int64 | VAh | energy |
| Demand | `p_dmd_present`, `p_dmd_peak` | 3766, 3770 | float32 | kW | demand |
| THD current | `thd_i_a`, `thd_i_b`, `thd_i_c`, `thd_i_n` | 21300, 21302, 21304, 21306 | float32 | % | thd |
| THD voltage | `thd_v_ab`, `thd_v_bc`, `thd_v_ca`, `thd_v_ll`, `thd_v_an`, `thd_v_bn`, `thd_v_cn`, `thd_v_ln` | 21322, 21324, 21326, 21328, 21330, 21332, 21334, 21338 | float32 | % | thd |

Power factor convention: `pf_total` keeps the decoded sign (IEC: follows the active power direction); `pf_total_lead` = 1 for leading, 0 for lagging or unity. Planned template additions: `p_dmd_last` (3764) and `p_dmd_predicted` (3768).

## Appendix D: Quality codes

| Code | Name | Meaning | Stored? |
|---|---|---|---|
| 0 | good | Valid reading | Yes |
| 1 | stale | Good value older than 3 times the tag's block interval; computed when the live cache is read | No (cache only) |
| 2 | comm_fail | The device could not be read (timeout, connection error or gateway exception after retries); value NULL | Yes |
| 3 | bad_value | Sentinel, NaN or Inf, or outside the configured range | Yes |
| 4 | config_error | Register or block configuration problem (for example a register the meter rejects after block split) | Yes |

Energy interval status codes (table `energy_1m`): 0 ok, 1 gap, 2 counter reset (delta NULL, flagged), 3 rollover (positive delta with the configured modulus).

Event kinds: `service_start`, `service_stop`, `comm_fail`, `comm_restored`, `counter_reset`, `block_split`, `clock_jump`, `buffer_eviction`, `config_error`, `config_changed`, `watchdog_restart`.

## Appendix E: Repository map

```
Qtec-EMS/
  README.md                          entry point and layout
  package.json, pnpm-workspace.yaml  monorepo (Node >= 22, pnpm 10)
  .github/workflows/                 collector-ci, db-ci, api-ci, web-ci, mssql-ci
  apps/api/                          NestJS API   (README.md, openapi.yaml, src/, test/)
  apps/web/                          React app    (README.md, src/ app, theme, features, shared)
  db/migrations/                     PostgreSQL 0001 to 0006
  db/mssql/                          SQL Server migrations 0001 to 0007 and scripts
  db/scripts/                        apply-migrations, backup, restore, soak_check.sql
  docs/                              plans, design, guides (inventory below)
  docs/official/                     numbered official documents (EMS-DOC-NNN) and images
  edge/collector/                    Go module: cmd/collector, cmd/emssim, cmd/emsdb, internal/, test/
  tools/                             dev-admin-setup.ps1, soak-run.ps1, soak-post-reboot-check.ps1
```

Document inventory under `docs/`:

| File | Content |
|---|---|
| `phase2a-plan.md` | Approved Phase 2a plan, tasks, waves, risks, exit checklist |
| `collector-design.md` | Collector design notes (decisions with reasons) |
| `phase3-design.md`, `phase3-exit.md` | Phase 3 design and exit evidence |
| `soak-test-2a.md`, `admin-steps-2a.md` | Soak procedure; admin setup |
| `modbus-slave-setup.md`, `dev-setup-windows.md`, `backup-restore.md` | Setup and operations guides |
| `sqlserver-hybrid-plan.md`, `db-contract.md` | Hybrid plan; DB-neutral contract |
| `MORNING-HANDOFF.md` | Handoff after the overnight run |
| `official/` | Official numbered documents (this one is EMS-DOC-001) |

*End of EMS-DOC-001 version 1.0.*
