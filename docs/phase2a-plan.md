# Phase 2a Execution Plan — Q-Tech EMS Edge Collector (simulator-validated)

Status: Approved 2026-12-01. Source spec: EMS_Phase1_Phase2_Setup.md v0.1.

**Approved changes:**
- Tag count is final: 27 register tags + 1 derived tag (`pf_total_lead`) = 28 per meter. `p_dmd_last` (3764) and `p_dmd_predicted` (3768) can be added later as a template-only change.
- Commits: after orchestrator review, a worker commits per task using conventional commits. Implementation workers still do not commit on their own.
- T1 acceptance wording for `scripts/build.ps1` is corrected.
- The "Sources read" line is replaced by a register research reference.

Register research: extracted from PM556x_PublicModbusRegisterList_10th_August-23.xlsx. `D:\Qtec-EMS` is currently empty (not yet a git repo).

**Two things to settle before work starts:**
- **Tag count (decided).** Decision 9 says 29 tags per meter, but the enumerated list has 27 register tags: 5 I, 4 V L-L, 4 V L-N, 4 P, kVAR, kVA, PF, Hz, 4 counters, 2 demand. The final decision is 27 register tags plus 1 derived tag (`pf_total_lead`) = 28 per meter. Last Demand (3764) and Predicted Demand (3768) can be added later as a template-only change (see E1).
- **Migration file format.** Plain `NNNN_name.up.sql` / `NNNN_name.down.sql` files work with golang-migrate as is. dbmate needs one file per migration with `-- migrate:up` / `-- migrate:down` markers, so choosing dbmate later means a mechanical merge. Both tools run the same SQL. See E2.

---

## A. Final repo layout (2a)

```
D:\Qtec-EMS\                         (monorepo root = "qtech-ems")
├── .gitignore  .gitattributes  .editorconfig  README.md
├── .github/workflows/collector-ci.yml
├── db/
│   ├── migrations/0001_init.up.sql, 0001_init.down.sql
│   ├── scripts/apply-migrations.ps1, apply-migrations.sh, dev-bootstrap.sql, soak_check.sql
│   └── README.md
├── docs/
│   ├── dev-setup-windows.md
│   ├── modbus-slave-setup.md
│   ├── soak-test-2a.md
│   └── collector-design.md          (decisions in section B, incl. PF convention)
└── edge/collector/                  module: github.com/abz1014/Qtec-EMS/edge/collector
    ├── go.mod go.sum .golangci.yml README.md
    ├── cmd/collector/               main.go, service.go, logging.go
    ├── cmd/emssim/                  main.go (optional standalone Go simulator, fallback for soak)
    ├── internal/
    │   ├── model/       shared row/event/quality/data-type types (leaf)
    │   ├── metrics/     all Prometheus collectors (leaf)
    │   ├── deps/        tools.go (//go:build tools, blank imports to pin deps)
    │   ├── config/      site.yaml + template loading, strict validation, path resolution
    │   ├── registry/    resolved devices × templates, block plans, wire addresses
    │   ├── decode/      word order, types, sentinels, scale, pf4q
    │   ├── driver/      read-only Reader interface, modbus_tcp impl, error classes
    │   ├── quality/     device state machine, range checks, counter-reset detector
    │   ├── live/        latest-value cache (+stale computed on read)
    │   ├── poller/      block reader + split, scheduler, per-connection worker
    │   ├── store/       Postgres writer (unnest + ON CONFLICT), config sync
    │   ├── buffer/      SQLite queue, size cap, eviction
    │   ├── sink/        flush loop, outage routing, backfill loop
    │   ├── sampler/     60 s analog snapshots from live cache
    │   ├── clockwatch/  wall-vs-monotonic jump detector
    │   ├── health/      /healthz /metrics /live on 127.0.0.1
    │   ├── app/         wiring: New(cfg) / Run(ctx)
    │   └── testutil/pgtest/  create temp DB, apply db/migrations/*.up.sql
    ├── templates/schneider_pm5500.yaml
    ├── config/site.example.yaml, site.dev.yaml (127.0.0.1:502, units 10–13), site.direct.example.yaml
    ├── scripts/build.ps1, build.sh
    └── test/
        ├── simserver/   minimal Go Modbus TCP server (simonvetter server mode)
        ├── tcpproxy/    toggleable TCP proxy to simulate DB outage
        └── integration/ end-to-end tests (env-gated by EMS_TEST_DSN)
```
Compared with the spec doc: `docker-compose.dev.yml` is removed, and empty `apps/` and `packages/` directories are not created yet.

---

## B. Key design choices (one line of reasoning each)

**Shared types (`internal/model`, created in T1 so parallel tasks compile):**
```go
type Quality uint8 // 0 good, 1 stale (cache only), 2 comm_fail, 3 bad_value, 4 config_error
type DataType string // int16 uint16 int32 uint32 int64 float32 pf4q ; Words() int
type WordOrder string // big_endian (ABCD), word_swap (CDAB), byte_swap (BADC), word_byte_swap (DCBA)
type Sample struct{ Time time.Time; DeviceID, TagKey string; Value *float64; Quality Quality }
type CounterReading struct{ Time time.Time; DeviceID, TagKey string; Value *int64; Quality Quality }
type Event struct{ ID uuid.UUID; Time time.Time; DeviceID *string; Kind string; Detail map[string]any }
type Batch struct{ Samples []Sample; Counters []CounterReading; Events []Event }
func NewEvent(kind string, dev *string, detail map[string]any) Event // uuid v7, UTC, ms-truncated
```
All timestamps are UTC and truncated to the millisecond at creation. This keeps keys bit-identical across the SQLite to Postgres replay, which is what makes it idempotent.

**Main choices:**
- **Driver interface.** `driver.Reader{ ReadRegisters(ctx, unit uint8, fc FunctionCode, wireAddr, count uint16) ([]uint16, error); Close() error }`. `FunctionCode` only has constructors for 3 and 4. `driver.New(Options)` switches on `type`: `modbus_tcp` is implemented, while `modbus_rtu` and `modbus_rtu_over_tcp` return "not supported until 2b". Adding RTU in 2b is then one new file plus removing a validation guard.
- **Read-only enforcement, four layers.** The interface has no write method. `ParseFunctionCode` rejects everything except 3 and 4. A run-time guard rejects a forged `FunctionCode(6)` before any I/O. A unit test uses `go/ast` to scan `internal/driver` for `Write*` calls. Config validation also rejects `function ∉ {3,4}`. This matches doc 3.9 at compile time, run time and in tests.
- **Error classes.** Errors map to `ErrTimeout`, `ErrConnection`, `*ExceptionError{Code}` with `IsIllegalAddress()` (02) and `IsGatewayFailure()` (0x0A/0x0B). The poller only decides on classes, never on library error strings.
- **Worker model.** One goroutine per connection, strictly one request in flight, `inter_request_delay` between requests. A gateway is just a connection shared by several devices, and a direct-Ethernet meter is a connection with one device, so parallelism follows from the config with no special modes.
- **Scheduler.** Each worker has a min-heap of (device, block, nextDue). Fast blocks run at `polling.fast` (2 s) and slow blocks at `polling.slow` (60 s, aligned to the wall-clock minute). A late tick skips ahead (no burst catch-up) and increments `ems_poll_overrun_total`. This is deterministic, cannot overload the bus, and minute alignment helps Phase 3.
- **Offline device handling.** After a failure with retries, an offline device gets only one probe per fast cycle, with no retries, on its first block. This protects bus time for the healthy meters on a gateway.
- **Block split.** On exception 02, recursive bisection at tag boundaries, trimming non-tag registers at the edges of each half. Only failing halves are subdivided. The resulting span plan is cached per device and block for the process lifetime. A single tag that still fails gets `config_error`. This needs few probe reads and finds the minimal read set without knowing in advance which gaps the firmware rejects. The split emits a `block_split` event and increments `ems_block_split_total`.
- **Block reader output.** `BlockData{Words []uint16; Valid []bool; Time}`, always at full block length. Decoding uses block offsets whether or not the block was split. A tag with any invalid register gets `config_error`.
- **Decode pipeline.** Pure functions, in order: words, word order, raw type, sentinel check (`bad_value`), NaN/Inf check (`bad_value`), scale, pf4q transform, range check (`bad_value`). Pure functions make table-driven tests trivial, and no I/O happens in decode.
- **PF convention (decision).** `pf_total` stores the decoded value from the file's pseudo-code. Its sign is therefore the IEC sign, which follows the active power direction: Q1 and Q4 positive, Q2 and Q3 negative. A derived tag `pf_total_lead` stores 1 for leading and 0 for lagging or unity, and has the same quality as `pf_total`. IEEE and IEC sign conventions conflict, so overloading the sign with lead/lag would be ambiguous. Two explicit numeric columns lose no quadrant information and stay simple to chart. Template syntax: `type: pf4q, lead_tag: pf_total_lead`.
- **Quality state machine (per device).** States are `unknown`, `online` and `offline`. Transitions:
  - unknown to online: no event (`service_start` covers it).
  - unknown or online to offline: emits `comm_fail` once. Triggered by timeout, connection error or gateway exception after retries. All of that device's cache entries become `comm_fail`.
  - offline to online: emits `comm_restored`.
  - Per-tag quality is set on every read. `stale` is computed only when the live cache is read: good and age greater than `stale_factor` (3) times that tag's block interval. It is never stored, and a DB CHECK constraint enforces `quality IN (0,2,3,4)`.
- **Counter-reset detection.** Keeps the last good value per counter tag. Seeded at startup from DB `max(time)` rows if the DB is reachable; otherwise the first reading becomes the baseline. If a new value is lower than the last, a `counter_reset` event `{tag, prev, new}` is emitted and the raw value is still stored (doc 3.6).
- **Live cache.** `map[device]map[tag]Entry{Value *float64; Int *int64; Quality; Time; Interval}` behind an RWMutex, with `Get`, `Snapshot` and `DeviceState`. It is served as JSON at `/live` on loopback. Readers never block the pollers, and it gives a manual inspection point before any UI exists.
- **What gets written.**
  - Counter readings: every slow poll (good, `bad_value` and `comm_fail` with NULL value).
  - Analog samples: the sampler snapshots all non-counter tags every `sample_interval` (60 s, wall-aligned). Good and `bad_value` rows use the read time. `comm_fail` rows use the snapshot time. Stale entries are skipped.
  - This follows doc 3.7: analog values are slow snapshots and fast values stay in the cache.
- **Writer: unnest instead of CopyFrom.** `INSERT … SELECT … FROM unnest($1::timestamptz[], $2::text[], $3::text[], …) r JOIN tag t ON (t.device_id, t.key) = (r.device_id, r.key) ON CONFLICT (tag_id, time) DO NOTHING`. Events use `ON CONFLICT (id, time) DO NOTHING`. All three tables are written in one transaction per flush, with `batch_size` 500 and `flush_interval` 2 s. COPY cannot do ON CONFLICT. Unnest is one round trip and idempotent, and about 120 rows/min is tiny. The in-SQL join means buffered rows carry (device_id, tag_key), not tag_id, so the collector can buffer even if the DB was down at startup and tag IDs were never known. COPY into a temp table remains an option for cloud scale.
- **Sink.** `Enqueue(Batch)` is non-blocking: it appends to an in-memory queue (capped at 50k rows, dropping oldest samples with a metric). The flush loop works like this:
  - DB up: write to Postgres; on error, append the batch to SQLite and mark the DB down.
  - DB down: write straight to SQLite, and probe every `retry_interval` (10 s) with Ping, then Sync if never synced, then mark up.
  - Backfill loop: while SQLite is not empty and the DB is up, Peek(1000 oldest by id), Write, then Ack(≤lastID). It runs concurrently with live flushes.
  - A crash between commit and Ack only causes a replay, which is a no-op because of ON CONFLICT. No ordering coupling is needed.
- **SQLite buffer format.** One table: `rows(id INTEGER PK AUTOINCREMENT, kind INT /*0 sample,1 counter,2 event*/, time_ms INT, device_id TEXT, tag_key TEXT, fval REAL, ival INT, quality INT, event_id TEXT, event_kind TEXT, detail TEXT)`, plus an index on `(kind,id)`. Pragmas: `auto_vacuum=INCREMENTAL` (set before the table is created), `journal_mode=WAL`, `synchronous=FULL`. The driver is `modernc.org/sqlite` (no CGO). Counters stay exact as INTEGER, and FULL sync protects energy data at negligible cost for these volumes.
- **Size cap and eviction.** Used bytes are `(page_count − freelist_count) × page_size`. After each Append, if over `max_size_mb`, delete in 1000-row chunks: oldest samples first, then events, then counters (last resort, error-level log), then `incremental_vacuum`. Each eviction emits `ems_buffer_dropped_rows_total{kind}` and a `buffer_eviction` event. This implements doc 3.8 rule 4 with a defined last resort.
- **Event kinds in 2a.** `service_start`, `service_stop`, `comm_fail`, `comm_restored`, `counter_reset`, `block_split`, `clock_jump`, `buffer_eviction`, `config_error`. `config_drift` is deferred to 2b because it needs config-block reads.
- **Clock watch.** Every 5 s, compare wall-clock delta with monotonic delta. If the difference is over 2 s, log a warning and emit `clock_jump {delta_ms}`. Doc 3.6 requires warning on clock jumps.
- **Config sync.** Runs at the first successful DB connection:
  - Upsert `site`.
  - Upsert `device` (`ON CONFLICT (id) DO UPDATE`). Devices missing from the YAML get `enabled=false` and are never deleted, so history is kept.
  - Upsert `tag` (`ON CONFLICT (device_id,key) DO UPDATE unit, is_counter, meta`), where `tag.meta` holds register, type, block and verify.
  - The sink does not flush until sync succeeds.
- **Secrets and config.** YAML has `database.password_env` (default `EMS_DB_PASSWORD`) and an optional `password_file`. Strict YAML decoding (`KnownFields`) rejects a `password:` key. The config type has a redacting `LogValue()`, and a unit test asserts that the password never appears in any log or `%v` output.
- **Config paths.** Relative paths (`buffer.path`, `templates_dir`, `logging.file`) are resolved against the config file's directory, because a Windows service starts in System32.
- **Unit-ID validation.** 1–247 is accepted on any transport. 255 is allowed only on `modbus_tcp`, for direct-Ethernet meters in 2b.
- **Metrics.** All collectors live in `internal/metrics` on a custom registry, so no package conflicts with another:
  - Polling: `ems_poll_duration_seconds{connection,device,block}` (histogram), `ems_poll_errors_total{device,type=timeout|exception|conn|crc}` (`crc` reserved for RTU), `ems_poll_overrun_total{connection}`, `ems_block_split_total{device,block}`.
  - Device status: `ems_last_good_read_timestamp_seconds{device}`, `ems_device_online{device}`.
  - Buffer: `ems_buffer_rows{kind}`, `ems_buffer_bytes`, `ems_buffer_dropped_rows_total{kind}`.
  - Database: `ems_db_up`, `ems_db_write_errors_total`, `ems_rows_enqueued_total{table}`, `ems_rows_written_total{table,path=live|backfill}`.
- **Health server.** Exposes `/healthz`, `/metrics` and `/live`. `/healthz` returns 200 if the scheduler heartbeat is less than 2× fast interval old and either the DB is up or the buffer is writable. The listen address must be loopback; config validation rejects anything else (decision 11).
- **Service wrapper.** `kardianos/service`, name `QtechEmsCollector`, Automatic start, Windows recovery `OnFailure=restart`. Subcommands: `run|install|uninstall|start|stop|status|validate|version`, plus a `-config` flag. There is no dependency on the PostgreSQL service, because the collector must run and buffer without the DB.
- **Logging.** `slog` JSON written to stdout and to a rotating file (lumberjack) under the service. Start and stop also go to the Windows Event Log via the kardianos logger.
- **Builds.** `CGO_ENABLED=0` for windows/amd64, linux/amd64 and linux/arm64, through `scripts/build.ps1` and `scripts/build.sh`. Version is injected with `-ldflags -X main.version`.
- **Go test server (`test/simserver`).** A `simonvetter/modbus` server with per-unit register maps addressed with 1-based register numbers. It records every request (FC, unit, addr, qty) and the maximum number of requests in flight. Proposed API:
  ```go
  Start(addr) (*Server, error)
  Addr() string
  SetFloat32(unit, reg, v)
  SetInt64(unit, reg, v)
  SetRaw(unit, reg, words...)
  RejectRange(unit, from, to)        // exception 02
  SetUnitMode(unit, Normal|Silent|GatewayFail) // Silent sleeps past the client timeout; GatewayFail returns 0x0B
  SetDelay(d)
  Requests()
  MaxInFlight()
  WriteAttempts() int
  Stop()
  LoadPM5500Defaults(s, unit)
  ```
  Integration tests start one simserver as a "gateway" with units 10–13, plus extra instances for direct-Ethernet tests. Fault injection uses these setters. It stays deliberately unrealistic beyond that (decision 4).
- **DB outage in tests.** The collector connects to Postgres through `test/tcpproxy` (`Start(listen, target)`, `SetEnabled(bool)`, where disabling closes connections and refuses new ones). This works the same on CI and on native Windows Postgres and needs no container control. Each integration test creates its own database `ems_it_<rand>` with `pgtest` and applies the up migrations itself, so no migration library is needed.
- **CI workflow** (`collector-ci.yml`, runs once pushed):
  - Job `test-linux` (ubuntu-latest) with a service container `timescale/timescaledb:<TS pinned>-pg17` (same versions as dev).
  - Steps: setup-go (`go-version-file`), gofmt check, `go vet ./...`, golangci-lint, then apply migrations up, down and up via `apply-migrations.sh` to validate the down files.
  - Then `go test -race ./...` with `EMS_TEST_DSN`.
  - Job `test-windows` runs unit tests only; DB tests skip because no DSN is set.
  - Job `build`: a 3-target cross-compile matrix with uploaded artifacts.
- **Worker contract (include in every brief).**
  - Touch only the listed files.
  - Do not run `go get` or `go mod tidy`. T1 pins all dependencies, so if a new one is needed, stop and report.
  - Run `gofmt -l`, `go vet` and `go test` on your own packages only.
  - Do not commit. After orchestrator review, a worker commits per task using conventional commits.
  - Never type the user's real passwords.

---

## C. Task breakdown

Format per task: **Goal / Files / Depends / Acceptance**.

**T0: Windows dev environment + git init.** Needs user approval for installs and downloads.
- Goal: install Go (current stable), Git, PostgreSQL 17 and the matching TimescaleDB Windows build.
  - Use `winget` for Go, Git and PostgreSQL.
  - TimescaleDB comes as a zip from the official `timescale/timescaledb` GitHub release, after the user approves the download.
  - Set `shared_preload_libraries='timescaledb'` and `listen_addresses='localhost'`, then restart the `postgresql-x64-17` service.
  - The user enters the superuser password interactively. Then run `db/scripts/dev-bootstrap.sql` content: role `ems` (password chosen by the user and set as `EMS_DB_PASSWORD` at User and Machine scope) and database `ems_dev` owned by `ems`.
  - Run `git init -b main D:\Qtec-EMS`.
  - Check time sync with `w32tm /query /status` and configure an NTP peer if it shows "Local CMOS Clock".
  - Write down exact versions.
- Files: `docs/dev-setup-windows.md`.
- Depends: none.
- Acceptance:
  - `go version`, `git --version` and `psql --version` succeed in a new PowerShell.
  - `psql -U ems -d ems_dev -c "CREATE EXTENSION IF NOT EXISTS timescaledb; SELECT extversion FROM pg_extension WHERE extname='timescaledb'"` returns a version.
  - `git -C D:\Qtec-EMS status` works.
  - The doc records the Go, PG and TimescaleDB versions and the NTP status.
  - If no Windows TimescaleDB build exists for the PG version, stop and report (see E3).

**T1: Repo skeleton + shared packages + pinned dependencies**
- Goal:
  - Root files: `.gitignore` (dist/, data/, logs/, *.db, .env), `.gitattributes` (`* text=auto eol=lf`, `*.ps1 eol=crlf`), `.editorconfig`, root README.
  - `go mod init qtech-ems/edge/collector`, then `go get` simonvetter/modbus, pgx/v5, modernc.org/sqlite, yaml.v3, kardianos/service, prometheus/client_golang, testify, google/uuid, lumberjack.
  - `internal/deps/tools.go` with `//go:build tools` and blank imports; then `go mod tidy`.
  - Full `internal/model` (types listed in B, event-kind constants, `NewEvent`) with tests.
  - Full `internal/metrics` (every metric in B, `Registry()`).
  - `.golangci.yml`, `scripts/build.ps1`, `scripts/build.sh`, `edge/collector/README.md` stub.
  - Record each library's licence in the README.
- Files: the above only.
- Depends: T0.
- Acceptance:
  - `go build ./...` and `go test ./internal/model/... ./internal/metrics/...` pass.
  - `go mod tidy` is a no-op on a second run.
  - `NewEvent` time is UTC with ms truncation, and its id is a v7 UUID (tested).
  - `scripts/build.ps1` runs cleanly (no main packages yet; T20 makes it produce binaries).

**T2: Migrations, apply scripts, pgtest helper**
- Goal: write `0001_init.up.sql` and `0001_init.down.sql`. Contents:
  - Doc 3.7 schema with these changes: `event(id uuid NOT NULL, time timestamptz NOT NULL, device_id text NULL REFERENCES device(id), kind text NOT NULL, detail jsonb NOT NULL DEFAULT '{}', PRIMARY KEY (id, time))`.
  - `counter_reading.value numeric(20,0) NULL`.
  - `tag.meta jsonb NOT NULL DEFAULT '{}'`.
  - `CHECK (quality IN (0,2,3,4))` on `sample` and `counter_reading`.
  - Hypertables via `create_hypertable('x', by_range('time'))` (requires TimescaleDB ≥ 2.13).
  - No BEGIN/COMMIT inside the files.
  - Down file drops in reverse order (the extension is left installed).
- Also:
  - `apply-migrations.ps1` and `.sh`: params DSN and `up|down`; apply files in numeric order with `psql -v ON_ERROR_STOP=1 --single-transaction`.
  - `dev-bootstrap.sql`: role and database, with no password literal (uses `\password`).
  - `internal/testutil/pgtest`: `New(t) (dsn string)`. Reads `EMS_TEST_DSN`, calls `t.Skip` if unset, creates `ems_it_<rand>`, runs `CREATE EXTENSION` and every `*.up.sql` via pgx Exec (found by walking up to `db/migrations`), and drops the DB in `t.Cleanup`.
  - `db/README.md` noting that the migration tool is undecided.
- Files: `db/**`, `edge/collector/internal/testutil/pgtest/**`.
- Depends: T1.
- Acceptance:
  - Locally: up, down, up succeeds against `ems_dev`.
  - The pgtest self-test inserts an event twice with the same (id, time) and gets 1 row.
  - Inserting quality=1 fails.
  - `counter_reading` accepts a NULL value.
  - `timescaledb_information.hypertables` lists all 3 tables.

**T3: Config + template loader/validation + YAML files**
- Goal:
  - Structs for site.yaml with these sections: `site`, `database{host, port, name, user, password_env, password_file, sslmode, batch_size, flush_interval, retry_interval, connect_timeout}`, `buffer{path, max_size_mb}`, `health{listen}`, `logging{level, file, max_size_mb, max_backups}`, `polling{fast, slow, sample_interval, stale_factor}`, `templates_dir`, `connections[]{id, type, host, port, timeout, retries, inter_request_delay` plus RTU fields `serial_port, baud, data_bits, parity, stop_bits` parsed but rejected in 2a`}`, `devices[]{id, name, connection, unit_id, template, enabled, meta}`.
  - Template structs: `template, vendor, model, addressing(one_based|zero_based), word_order, max_block(≤125), blocks[]{name, function, start, count, rate(fast|slow)}, tags[]{key, block, addr, type, unit, scale, min, max, counter, verify, lead_tag, note}`.
  - Strict decoding (`KnownFields`). Validations:
    - Unique IDs and keys.
    - References resolve.
    - Each tag fits inside its block.
    - No overlapping tags.
    - `count ≤ max_block ≤ 125`.
    - Function is 3 or 4.
    - Only type `modbus_tcp` (others give an error naming 2b).
    - Unit-ID rule from B.
    - Health listen is loopback.
    - Counters must be integer types.
    - `pf4q` requires a `lead_tag`.
  - Relative paths resolved against the config dir. `Password()` reads env or file. `LogValue` redacts.
  - Write `templates/schneider_pm5500.yaml` with the 3 blocks and 27 tags from decision 9 plus `pf_total_lead`. Key names: `i_a, i_b, i_c, i_n, i_avg, v_ab, v_bc, v_ca, v_ll_avg, v_an, v_bn, v_cn, v_ln_avg, p_a, p_b, p_c, p_total, q_total, s_total, pf_total, freq, e_act_del, e_act_rec, e_react_del, e_react_rec, p_dmd_present, p_dmd_peak`. All have `verify: true`. Ranges: I,V ≥ 0; freq 42–70; PF −1..1.
  - Write `site.example.yaml`, `site.dev.yaml` (one `sim-gw1` connection at 127.0.0.1:502, devices mtr-10..13) and `site.direct.example.yaml` (one connection per meter).
- Files: `internal/config/**`, `templates/**`, `config/**`.
- Depends: T1.
- Acceptance: table-driven tests cover every validation rule with at least one failing fixture each. All three shipped YAMLs and the template load cleanly. A YAML containing `password:` is rejected. A redaction test confirms the password string never appears in `fmt.Sprintf("%v")` or slog JSON output. `modbus_rtu` is rejected with a 2b message.

**T4: Decode package**
- Goal: `Decode(spec TagSpec, words []uint16, wo model.WordOrder) (Result, error)` where `Result{Float *float64; Int *int64; Lead *bool; Quality}`, covering:
  - All 4 word orders.
  - Types int16, uint16, int32, uint32, int64, float32, pf4q.
  - Sentinels from decision 9 and NaN/Inf, both giving `bad_value`.
  - Scale.
  - pf4q rule exactly as in decision 9, with lead set.
  - Optional min/max giving `bad_value`.
- Files: `internal/decode/**`.
- Depends: T1.
- Acceptance: table tests with literal words for these cases:
  - 50.0 → `0x4248,0x0000` (big_endian) and the swapped variants.
  - 1234567 INT64 → `0,0,0x0012,0xD687`.
  - Every sentinel gives `bad_value` with a nil value.
  - pf4q: 0.92 → 0.92 lag; 1.05 → 0.95 lead; −1.05 → −0.95 lead; −0.5 → −0.5 lag; ±1.0 unity (lead false); 0xFFC00000 → `bad_value`.
  - Coverage of at least 90%.

**T5: Driver + Go simserver**
- Goal:
  - `internal/driver`: `FunctionCode` and `ParseFunctionCode`, the `Reader` interface, `Options`, `New`, the `modbus_tcp` impl on the simonvetter client (lazy open, per-request timeout, close-and-return `ErrConnection` on I/O errors, reopen on next call, `SetUnitId` per call), and error classification.
  - `test/simserver` with the API in B, including `127.0.0.1:0` support. If the library cannot report its bound port, pre-pick a free port.
- Files: `internal/driver/**`, `test/simserver/**`.
- Depends: T1.
- Acceptance:
  - Driver reads FC3 and FC4 from simserver and gets correct words.
  - Silent mode gives `ErrTimeout` within timeout + 100 ms.
  - Server stopped gives `ErrConnection`, and the reader recovers after restart.
  - RejectRange gives `IsIllegalAddress()`. GatewayFail gives `IsGatewayFailure()`.
  - Read-only tests: the Reader method set is exactly {ReadRegisters, Close}. `ParseFunctionCode` rejects 1, 2, 5, 6, 15, 16, 23. A `FunctionCode(6)` call errors and simserver records 0 requests. The AST scan finds no `Write*` calls in non-test driver files.
  - simserver `MaxInFlight` is correct under concurrent clients.

**T6: Quality + live cache**
- Goal:
  - `quality.DeviceState`: `Observe(success bool, at time.Time) (*model.Event)` implementing the B transitions.
  - `quality.CounterTracker`: `Seed(map[key]int64)`, `Observe(dev, key, v, at) *model.Event`.
  - `live.Cache`: `Set(dev, key, Entry)`, `SetDeviceComm(dev, q, at)`, `Get(dev, key, now) Entry` (applies stale), `Snapshot(now)`, `DeviceOnline(dev)`.
- Files: `internal/quality/**`, `internal/live/**`.
- Depends: T1.
- Acceptance:
  - Exactly one `comm_fail` per outage and one `comm_restored` per recovery.
  - unknown to online emits nothing.
  - A counter decrease emits `counter_reset` with prev and new; equal or increasing values emit nothing.
  - Stale appears at exactly more than 3× interval and never from `bad_value` or `comm_fail`.
  - `go test -race` is clean with 8 concurrent writers and readers.

**T7: SQLite buffer**
- Goal: the `buffer` API (`Open(path, maxBytes)`, `Append(ctx, Batch) (Evicted, error)`, `Peek(ctx, limit) (Batch, lastID, error)`, `Ack(ctx, upToID)`, `Stats()`, `Close()`) with the schema, pragmas and eviction order from B.
- Files: `internal/buffer/**`.
- Depends: T1.
- Acceptance:
  - Round-trip preserves ms timestamps, NULL values, int64 extremes and event detail JSON exactly.
  - Peek is oldest-first across kinds.
  - Ack deletes ≤ id.
  - Data survives close and reopen.
  - With max 1 MB, inserting samples, counters and events evicts only samples until samples are gone, and counters are evicted only after events.
  - Used bytes drop after eviction.
  - Works on Windows paths with spaces (temp dir test).

**T8: TCP proxy test utility**
- Goal: `test/tcpproxy`: `Start(listen, target) (*Proxy, error)`, `Addr()`, `SetEnabled(bool)` (disabling severs existing connections and refuses or immediately closes new ones), `Close()`.
- Files: `test/tcpproxy/**`.
- Depends: T1.
- Acceptance: an echo-server test shows traffic passes while enabled, and a connection gets EOF or reset within 100 ms of disabling and passes again after re-enabling. `-race` clean.

**T9: CI workflow**
- Goal: `.github/workflows/collector-ci.yml` as described in B. `working-directory: edge/collector`. Pin the TimescaleDB image tag to the T0-recorded version. `EMS_TEST_DSN=postgres://postgres:postgres@localhost:5432/postgres?sslmode=disable`. Wait for the service to be healthy. Migration up/down/up step via `db/scripts/apply-migrations.sh`.
- Files: `.github/**`.
- Depends: T1 (T2 script name is a contract: `apply-migrations.sh <dsn> up|down`).
- Acceptance: `actionlint` passes if available; otherwise the YAML parses. All jobs reference only paths that exist after wave 2. A comment notes that it is inert until the GitHub remote exists.

**T10: Modbus Slave manual setup guide**
- Goal: `docs/modbus-slave-setup.md`, covering:
  - Connection: Modbus TCP/IP on port 502, all local addresses (or 127.0.0.1); "Ignore Unit ID" off.
  - 12 slave windows (Setup > Slave Definition, FC03 Holding): for each of IDs 10, 11, 12, 13, three windows at Base-1 start 3000 qty 112, 3204 qty 24 and 3764 qty 8.
  - Addressing: enable Display > PLC Addresses (Base 1) so the cells show 3000 etc. Explain that the collector sends protocol address register−1 (e.g. 2999 for 3000), and that in Base-0 the cell for 3110 is labelled 3109. Warn about 40001-style references.
  - Formats: use the "Float Big-endian (ABCD)" cell format and verify in hex view that 50.0 shows as `4248` then `0000`. For INT64, use a 64-bit big-endian format if available, otherwise type 4 hex words.
  - A sample values table with hex words:
    - V L-N 230.0 = `4366 0000`
    - V L-L 400.0 = `43C8 0000`
    - I 10.0 = `4120 0000`
    - P phase 2.0 = `4000 0000`
    - P total 6.0 = `40C0 0000`
    - kVAR 1.5 = `3FC0 0000`
    - kVA 6.5 = `40D0 0000`
    - PF 0.92 lag = `3F6B 851F`
    - PF 0.95 lead = `3F86 6666`
    - Hz 50.0 = `4248 0000`
    - kWh 1,234,567 = `0000 0000 0012 D687`
    - Demand 6.0 / peak 12.0 = `40C0 0000` / `4140 0000`
    - N/A = `FFC0 0000`
  - Manual tests: a split test (define windows 3000–3033 and 3036–3111 to get exception 02 and observe `block_split`), and a comm-fail test (disconnect).
  - Saving the workspace.
  - Pitfalls: licence/evaluation time limits, firewall prompt, port 502 already in use, unmapped addresses returning exception 02.
- Files: `docs/modbus-slave-setup.md`.
- Depends: none (content from decision 9).
- Acceptance: every one of the 27 register tags appears with register, Base-0 address, format and sample value. The hex values are checked with a short Go or PowerShell snippet in the worker session (snippet not committed).

**T11: Registry & block plans**
- Goal: `registry.Build(cfg) (*Registry, error)`. Produces per-connection device lists. Each `Device{ID, UnitID, Template, Blocks []Block}` and each `Block{Name, FC, Rate, Start1, WireStart, Count, Tags []TagSpec(offset, words)}`. Wire address = start−1 when `one_based`. Includes derived `lead_tag` entries and `AllTags(dev)` for sync. Disabled devices are excluded from polling but included for sync.
- Files: `internal/registry/**`.
- Depends: T3, T4.
- Acceptance: for `site.dev.yaml`:
  - 1 connection with 4 devices.
  - The fast block has WireStart 2999 and count 112; `freq` is at offset 110.
  - `e_act_del` is in the energy block at WireStart 3203, offset 0, 4 words.
  - `AllTags` returns 44 tags per device (every template tag; the PM5500 template gives 44).
  - The direct example gives 4 connections.

**T12: Store (Postgres)**
- Goal:
  - `store.New(ctx, dsnParts, password)`: pgxpool with connect timeout and redacted logging.
  - `Ping`.
  - `Sync(ctx, SyncSpec)` covering site, devices (disable missing) and tags with meta.
  - `Write(ctx, model.Batch)`: one transaction, 3 unnest statements, ON CONFLICT DO NOTHING, returns inserted counts.
  - `LatestCounters(ctx)`.
- Files: `internal/store/**`.
- Depends: T1, T2.
- Acceptance (pgtest):
  - Writing the same batch twice gives identical row counts.
  - A NULL counter with `comm_fail` is stored.
  - An event without a device stores with NULL `device_id`.
  - A device removed from the spec gets `enabled=false`.
  - Rows for an unknown tag are not inserted and the mismatch is reported in the return value.
  - 10k rows write in under 2 s locally.

**T13: Health server**
- Goal: `health.New(listen, live, status StatusSource, reg) (*Server)` with `/healthz`, `/metrics`, `/live`. `StatusSource{SchedulerAlive() bool; DBUp() bool; BufferWritable() bool}`. Refuses a non-loopback listen.
- Files: `internal/health/**`.
- Depends: T6.
- Acceptance (httptest):
  - `/healthz` returns 200 or 503 across the truth table.
  - `/live` JSON shows the stale quality computed at request time.
  - `/metrics` contains `ems_buffer_rows`.
  - `0.0.0.0:9108` returns an error.

**T14 (optional): emssim command**
- Goal: `cmd/emssim -listen 127.0.0.1:5020 -units 10,11,12,13`. Uses `simserver.LoadPM5500Defaults` and ramps energy counters each second from P total. Keys: `o` toggles unit 11 offline and `r` resets the counter on unit 12, read from stdin.
- Files: `cmd/emssim/**`.
- Depends: T5.
- Acceptance: the collector-free check (driver read via a tiny test) sees counters increase between two reads 2 s apart. Builds for all 3 targets.

**T15: Soak procedure + check SQL**
- Goal:
  - `docs/soak-test-2a.md`: 8 h run on Modbus Slave (or emssim if the licence blocks long runs).
  - Timeline: T+0:30 stop Modbus Slave for 5 min; T+1:00 stop the PG service for 30 min; T+2:00 restart the collector service; T+2:30 reboot the PC; then idle until T+8h. Sample `/metrics` memory (`process_resident_memory_bytes` or `go_memstats_*`) every 30 min.
  - `soak_check.sql` with these queries:
    - Gaps: per counter tag, any gap greater than 1.5× slow interval excluding the documented Modbus outage and reboot windows.
    - Duplicates: per counter tag, `count(*) = count(DISTINCT time)`.
    - Events list.
    - Comparison of `ems_rows_enqueued_total{table="counter_reading"}` with the DB row count.
- Files: `docs/soak-test-2a.md`, `db/scripts/soak_check.sql`.
- Depends: T2 (schema); metric names from T1.
- Acceptance: the SQL runs without error on an empty `ems_dev` and returns zero rows or zero counts. Every exit item in F maps to a step or query.

**T16: Block reader + split**
- Goal: `poller.BlockReader.Read(ctx, dev, blk) (BlockData, *Outcome)`. Handles retries (timeout and connection only), `inter_request_delay` (honoured by the caller via a shared pacer), exception 02 bisection with trimming and a cached plan, single-tag failures marked `config_error`, gateway exceptions treated as comm failure, and timestamp after the last response. Emits `block_split` event data plus metrics.
- Files: `internal/poller/blockread.go`, `internal/poller/split.go` and their tests.
- Depends: T5, T11.
- Acceptance (simserver):
  - With 3034–3035 and 3094–3109 rejected, the fast block reads fully valid on all tag registers in ≤ 6 sub-reads.
  - A second Read uses the cached plan with no re-probing (request log).
  - A rejected single tag register gives exactly that tag `config_error`.
  - Silent unit: exactly `retries+1` attempts.
  - GatewayFail gives a comm failure with no retry storm.

**T17: Sink**
- Goal: `sink.New(store Store, buf Buffer, cfg, syncSpec)`, `Enqueue`, `Run(ctx)`, `DBUp()`, `BufferWritable()`, graceful `Close(ctx)` (flush to DB, else SQLite, within 5 s). Behaviour exactly as described in B. Store and Buffer are interfaces local to the sink.
- Files: `internal/sink/**`.
- Depends: T7, T12.
- Acceptance: with a fake store:
  - A failing store sends rows to the buffer.
  - Recovery runs Sync before any Write, then backfills oldest-first and the buffer reaches 0.
  - A crash simulated between Write and Ack loses nothing and duplicates nothing after replay.
  - Enqueue never blocks for more than 1 ms under a stalled store.
  - Close flushes pending rows.
  - One pgtest-backed test with real store and buffer.

**T18: Scheduler + worker + processing**
- Goal: `poller.NewWorker(conn, devices, reader, blockReader, cache, states, counters, sink, clock)` and `Run(ctx)`. Implements the heap scheduler, minute-aligned slow schedule, overrun skip, offline probe mode, reconnect backoff (1 s doubling to 30 s), decode of `BlockData`, cache updates, quality and events, and counter rows on slow reads. Also `poller.Heartbeat()`.
- Files: `internal/poller/scheduler.go`, `worker.go`, `process.go` and tests.
- Depends: T16, T6, T4.
- Acceptance (simserver, fast 200 ms, slow 1 s):
  - Gateway config with 4 units gives simserver `MaxInFlight == 1`.
  - Two direct connections gives `MaxInFlight` across servers greater than 1 (parallel).
  - Values in the cache equal simserver values.
  - A unit going silent gives `comm_fail` on all its tags within one fast cycle + retries×timeout, exactly 1 event, and the other units stay good; recovery gives `comm_restored`.
  - Sentinel on `v_an` gives `bad_value`.
  - Counter rows are enqueued once per slow tick per counter.
  - Overrun increments the metric.

**T19: App wiring + sampler + clock watch**
- Goal:
  - `app.New(cfg *config.Config, opts Options) (*App, error)`, `Run(ctx) error`, `Live()`, `Sink()` for tests.
  - Builds the registry, readers, workers, sink, store (lazy), buffer, health, sampler and clockwatch.
  - Emits `service_start` and `service_stop`.
  - Seeds the counter tracker from `LatestCounters` when possible.
  - `sampler` behaves as in B, wall-aligned.
- Files: `internal/app/**`, `internal/sampler/**`, `internal/clockwatch/**`.
- Depends: T13, T17, T18.
- Acceptance:
  - Sampler unit tests cover each quality case (good uses read time, `comm_fail` uses snapshot time, stale skipped).
  - Clockwatch detects an injected 5 s jump.
  - App smoke test (simserver + pgtest, 5 s run) produces counter, sample and `service_start`/`service_stop` rows.
  - `Run` returns within 6 s of ctx cancel.

**T20: cmd/collector + Windows service + logging**
- Goal: `main.go` with the subcommands from B and kardianos config (name, Automatic start, OnFailure restart). Logging: JSON slog to stdout and lumberjack file, Event Log for start and stop. Version via ldflags. `validate` prints the poll plan (connections, devices, blocks, estimated requests per cycle). Make `scripts/build.ps1` and `build.sh` produce `dist/collector-{os}-{arch}[.exe]`. Update `edge/collector/README.md` with run and install steps (admin PowerShell) and how to set `EMS_DB_PASSWORD` at Machine scope.
- Files: `cmd/collector/**`, `scripts/build.*`, `edge/collector/README.md`.
- Depends: T19.
- Acceptance:
  - `collector validate -config config/site.dev.yaml` exits 0 and prints 4 devices and 3 blocks each.
  - `collector run` against Modbus Slave shows live values at `http://127.0.0.1:9108/live`.
  - `install`, `start`, `status`, `stop` and `uninstall` work in admin PowerShell, and the service is visible in `services.msc` as Automatic.
  - Cross-builds succeed for all 3 targets.
  - The log file contains no password (grep test).

**T21: Integration test suite**
- Goal: `test/integration` (skipped without `EMS_TEST_DSN`) running the app with simserver, tcpproxy and pgtest, using fast 200 ms / slow 1 s / sample 1 s. Scenarios:
  1. Happy path decode end-to-end (DB values equal simserver values; PF lead rows).
  2. Gateway one-in-flight vs direct parallel.
  3. Sentinel gives `bad_value` with a NULL row.
  4. Comm fail and restore, with events, within one cycle.
  5. Block split with all tags good.
  6. DB outage of 10 s: buffer > 0, then a backfill drains to 0. Per counter tag, row count equals slow polls, there are no gaps > 1.5 s, `count = count distinct`, and the DB count equals `ems_rows_enqueued_total`.
  7. Start with the DB down, then sync and backfill.
  8. Restart while the DB is down: the second app instance on the same SQLite replays and nothing is duplicated.
  9. Counter reset gives an event and the raw value is stored.
  10. Tiny buffer cap evicts samples first and keeps counters.
  11. simserver `WriteAttempts() == 0` across all runs.
- Files: `test/integration/**`.
- Depends: T19, T8, T5.
- Acceptance: all scenarios pass locally against native PG and with `-race`. Total runtime under 4 min. No flakiness over 5 consecutive runs.

**T22: Soak run and exit sign-off** (worker plus user, using the manual steps in T15)
- Goal: run `docs/soak-test-2a.md` and record the results in `docs/soak-results-2a-<date>.md`.
- Depends: all previous tasks.
- Acceptance: every item in F is checked with evidence (query output and metric samples).

---

## D. Waves

| Wave | Tasks (parallel within a wave) |
|---|---|
| W0 | T0 |
| W1 | T1 |
| W2 | T2, T3, T4, T5, T6, T7, T8, T9, T10 (no shared files) |
| W3 | T11, T12, T13, T14 (optional), T15 |
| W4 | T16, T17 |
| W5 | T18 |
| W6 | T19 |
| W7 | T20, T21 (disjoint dirs; both use only the `app` API) |
| W8 | T22 |

The critical path is T0 → T1 → T3/T4 → T11 → T16 → T18 → T19 → T21 → T22. After orchestrator review, a worker commits per task using conventional commits, and the orchestrator runs `go build ./... && go test ./...` at each wave boundary.

---

## E. Risks and open questions

1. **Tag count (decided: 27 + 1 derived = 28 per meter).** `p_dmd_last` (3764) and `p_dmd_predicted` (3768) are already inside the demand block and can be added later as a template-only change. Not part of 2a.
2. **Migration tool (open).** Files are golang-migrate-native up/down pairs. dbmate needs merging into single files with markers (scriptable). Files must stay free of BEGIN/COMMIT. Tests and CI apply them without a library. Decide before the first cloud deploy; whichever tool is chosen will create its own `schema_migrations` table on first adoption, so baseline at version 1.
3. **TimescaleDB on native Windows.** Windows builds can lag or be discontinued for newer PG majors. T0 must confirm a Windows asset exists for the chosen PG major (target PG 17, TimescaleDB ≥ 2.13 for `by_range`) and pin the CI image to the identical TimescaleDB version. If no compatible Windows build exists, the fallback is native PG + TimescaleDB inside WSL2 Ubuntu via apt (not Docker). If that is also rejected, ask the user.
4. **Modbus Slave pitfalls.**
   - Base-0 vs Base-1 display is the most common off-by-one error.
   - Float and INT64 format naming varies by version, so verify via hex.
   - Unmapped addresses return exception 02, which can be confused with a collector bug.
   - Evaluation or licence limits may stop communication during long runs; use emssim (T14) for the soak if so.
   - Port 502 conflicts and Windows firewall prompts.
   - Static values mean counters never increase, so counter-reset and delta checks are only exercised by simserver/emssim.
5. **Time sync.** Windows on a non-domain PC syncs rarely by default, and collector timestamps are the record of truth. Configure an NTP peer in T0. Collector `clock_jump` events flag steps. Phase 3 interval energy assumes monotonic-ish UTC.
6. **Module path.** `qtech-ems/edge/collector` is a placeholder. Rename with `go mod edit -module <new>` plus a find/replace of the import prefix across `*.go` before the first push (all imports are internal, so low risk). CI needs no change. **Resolved: renamed to `github.com/abz1014/Qtec-EMS/edge/collector` on 2026-12-02.**
7. **Password for the Windows service.** Machine-scope env vars only reach services after SCM or service restart (reboot to be safe). `password_file` with an ACL is the alternative. Never put the password in YAML.
8. **simonvetter server.** Tests may need to work around the lack of `:0` port reporting (pre-pick a free port, small race). The library's server goroutine model allows Silent mode via sleep. Check current releases and licences of all deps in T1.
9. **Sample policy.** Analog samples at 60 s snapshots and the `comm_fail` timestamp semantics are design choices; confirm with Phase 3 and UI expectations. They are easy to change in the sampler.
10. **Direct-Ethernet PM5500 unit ID (likely 255)** and serial settings are 2b items. Config already permits 255 on `modbus_tcp`.
11. **SQLite `synchronous=FULL`** is chosen for durability. Re-evaluate on slow SD-card ARM gateways in 2b.
12. **CI is unexercised until the remote exists.** Its first push may need small fixes (service health wait, image tag).

---

## F. Phase 2a exit checklist (simulator)

- [ ] `go vet`, gofmt and `go test -race ./...` are green locally. CI file present (green once pushed).
- [ ] Read-only enforcement unit tests pass (interface method set, FC parser, forged FC guard, AST scan), and simserver `WriteAttempts()==0`.
- [ ] Integration scenarios 1–11 (T21) pass 5 consecutive runs.
- [ ] Health server is reachable only on 127.0.0.1; a non-loopback config is rejected.
- [ ] No password in YAML, logs or `%v` output (test plus grep of the soak log).
- [ ] Collector runs as a Windows service, starts automatically after reboot, and restarts on failure.
- [ ] Cross-builds produced for windows/amd64, linux/amd64 and linux/arm64.
- [ ] Soak of at least 8 h against Modbus Slave (or emssim) with 4 units on one gateway connection:
  - [ ] No crash; resident memory flat (≤ 10% growth after the first hour).
  - [ ] Modbus Slave stop gives `comm_fail` on all 4 devices within one fast cycle + retry budget, plus a `comm_restored` event on restart without intervention.
  - [ ] 30-min PG outage: buffer grows, backfill drains to 0, no gaps and no duplicates in `counter_reading` (`soak_check.sql`), and DB counts equal `ems_rows_enqueued_total`.
  - [ ] Service restart and PC reboot: no duplicates; `service_stop`/`service_start` events present; buffered rows (if any) replayed.
  - [ ] All 27 register tags plus `pf_total_lead` decode to the configured Modbus Slave values, with PF lead/lag correct for both sample encodings.
  - [ ] Manual block-split test (gap windows) gives a `block_split` event and all tags good.
- [ ] Docs complete: dev setup (with versions), Modbus Slave guide, soak results, collector design notes (PF convention, buffer policy).
- [ ] Open items E1, E2 and E3 recorded with their current status. All template entries still `verify: true` (cleared in 2b).
