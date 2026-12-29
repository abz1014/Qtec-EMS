# Q-Tech EMS Edge Collector: Design Notes

Audience: engineers who need to know why the collector behaves the way it does.
Each section gives the decision, then a one-line reason. Package names refer to
`edge/collector/internal/`. Source documents: `phase2a-plan.md` (section B is
authoritative for decisions) and the Phase 1/2 setup spec (sections 3.2 to 3.10).

---

## 1. Purpose and scope

The collector is a Go service that polls Modbus meters read-only, decodes and
quality-tags the values, keeps a live in-memory view, and writes history to
PostgreSQL/TimescaleDB, buffering locally when the database is unreachable.

- **Phase 2a** is validated against simulators only (Modbus Slave and the Go `simserver`/`emssim`), with Modbus TCP only.
  Reason: it proves decode, quality, buffering and backfill end to end before any hardware risk.
- **Phase 2b** adds real meters and RTU (serial, RTU-over-TCP), config-block reads and drift detection.
  Reason: those need bench hardware and are isolated behind the driver interface.

---

## 2. Architecture

```
 site.yaml + templates/*.yaml
            |
         [config]  strict validation, path resolution
            |
        [registry]  devices x templates -> block plans, wire addresses
            |
        [poller]  scheduler + one worker per connection
            |  block reads, retries, split on exception 02   (driver: read-only Reader)
            v
        [decode]  words -> word order -> type -> sentinel/NaN -> scale -> pf4q -> range
            |
        [quality]  per-tag quality, device state machine, counter-reset detector
            |
      +-----+-----------------------------+
      |                                   |
  [live cache]  <---- reads ---- [sampler] (60 s analog snapshots)
      |   (RWMutex map)                   |
      |                                   v
      |                              [sink]  Enqueue(Batch), flush loop
      |                                   |
      |                       DB up       |       DB down / write error
      |                         v         |             v
      |                    [store] ------+------> [buffer] SQLite queue
      |                  Postgres writer          ^   |
      |                         ^                 |   | backfill loop (oldest first)
      |                         +-----------------+---+
      v
 [health]  127.0.0.1: /healthz /metrics /live        [clockwatch]  wall vs monotonic
```

`app` wires everything (`New(cfg)` / `Run(ctx)`). `model` and `metrics` are leaf
packages so parallel work compiles without import cycles.

---

## 3. Concurrency model

- **One goroutine per connection, one request in flight, `inter_request_delay` between requests.**
  Reason: a serial bus (or a gateway port) carries one request at a time; this makes that rule structural.
- **Gateway vs direct Ethernet need no special modes.** A gateway is a connection shared by several devices; a direct-Ethernet meter is a connection with one device. Parallelism follows from the config.
  Reason: fewer code paths, and the bus rule holds even through a TCP gateway.
- **Connection ids are visible to every user.** The Communications page and its System Health panel show the id of each connection to viewers as well. Never put a host name or an IP address in a connection id; use a neutral name such as `gateway-1`. Hosts and ports belong in the connection's endpoint, which only engineers see.
- **Scheduler:** per worker, a min-heap of (device, block, nextDue). Fast blocks every `polling.fast` (2 s), slow blocks every `polling.slow` (60 s, aligned to the wall-clock minute). A late tick skips ahead with no burst catch-up and increments `ems_poll_overrun_total`.
  Reason: deterministic, cannot overload the bus, and minute alignment helps Phase 3 interval energy.
- **Offline probe mode:** once a device has failed after retries, it gets one probe per fast cycle, on its first block, with no retries.
  Reason: a dead meter must not consume bus time (timeouts x retries) that healthy meters on the same gateway need.
- **Silent meter:** when a block other than the first, which has answered before, gets no answer at all (a timeout after all tries) for the first time since it last answered, the meter's other blocks are held until the next read of its first block. If that read works, the held and the left-out once-a-minute blocks are read at once. A block that has not answered since the collector started, or that is already failing, starts no hold. Exception answers, CRC errors and connection errors start none either, and a template whose first block is once-a-minute has none. (Owner answer 3 of 2026-12-26 and answer 1 of 2026-12-29.)
- **Poll budget:** devices x blocks x request time must stay below the fast rate; measure request time via `ems_poll_duration_seconds` rather than guessing.

---

## 4. Read-only guarantee (four layers)

1. **Interface:** `driver.Reader` has no write method. `FunctionCode` only has constructors for FC 3 and 4.
2. **Parsing and config:** `ParseFunctionCode` rejects everything except 3 and 4; config validation rejects `function` outside {3,4}.
3. **Run-time guard:** a forged `FunctionCode(6)` is rejected before any I/O.
4. **Test:** a unit test uses `go/ast` to scan `internal/driver` for `Write*` calls; `simserver.WriteAttempts()` must be 0 in integration tests.

Reason: a meter configuration write from monitoring software is unacceptable; the
guarantee holds at compile time, run time and in CI (spec 3.9).

---

## 5. Addressing and decoding

**Addressing.** Templates use the vendor's 1-based register numbers
(`addressing: one_based`). The registry computes the wire address as `start - 1`
(register 3000 is sent as 2999). `zero_based` templates are sent unchanged.
Reason: the register list and Modbus Slave display both use documentation numbering, and a single conversion point avoids off-by-one drift.

**Word orders** (`model.WordOrder`): `big_endian` (ABCD), `word_swap` (CDAB),
`byte_swap` (BADC), `word_byte_swap` (DCBA). Example: 50.0 is `0x4248,0x0000` in ABCD.
Reason: vendors differ and the order is a template property, not code.

**Data types:** `int16`, `uint16`, `int32`, `uint32`, `int64`, `float32`, `pf4q`
(a float32 with the PF transform in section 6). `DataType.Words()` gives the register count.

**Decode pipeline** (pure functions, no I/O), in this order:
words, word order, raw type, sentinel check, NaN/Inf check, scale, pf4q transform, range check.
Reason: pure functions make table-driven tests trivial and keep decode independent of the poller.

**N/A sentinels.** A raw value equal to the meter's "not available" marker yields
`bad_value` with a NULL value. The marker per type is the usual Schneider convention:

| Type | Raw N/A pattern |
|---|---|
| uint16 | `0xFFFF` |
| int16 | `0x8000` |
| uint32 | `0xFFFFFFFF` |
| int32 | `0x80000000` |
| int64 | `0x8000000000000000` |
| float32 | `0xFFC00000` (a NaN) |

(Confirm exact patterns against `internal/decode` and the PM5500 register list; the plan refers to "decision 9" for them.)
Sentinels are checked on the raw value, before scaling.
Reason: scaling first would turn a marker into a plausible-looking number.

**NaN/Inf:** any non-finite float32 gives `bad_value`.

**Scaling:** `value = raw * scale` (default 1), applied after the sentinel check.

**Range checks:** optional per-tag `min`/`max` in the template, applied last; out of range gives `bad_value`.
In the PM5500 template: I and V >= 0, freq 42 to 70 Hz, PF -1..1.
Reason: catches decoded-but-absurd values (negative voltage, wrong word order) without hiding them; the value is withheld, the quality is recorded.

---

## 6. Power factor convention

The PM5500 `4Q_FP_PF` register encodes four-quadrant PF in one float x. Decoding:

| Raw x | Decoded PF | Lead? |
|---|---|---|
| x > 1 | 2 - x | yes |
| x < -1 | -2 - x | yes |
| abs(x) = 1 | x | no (unity) |
| otherwise | x | no (lagging) |

Examples: 0.92 gives 0.92 lag; 1.05 gives 0.95 lead; -1.05 gives -0.95 lead; -0.5 gives -0.5 lag.

- `pf_total` stores the decoded value. Its sign is the IEC sign, which follows active-power direction (Q1/Q4 positive, Q2/Q3 negative).
- `pf_total_lead` is a derived tag: 1 = leading, 0 = lagging or unity. It has the same quality as `pf_total`. Template syntax: `type: pf4q, lead_tag: pf_total_lead`.

Reason: IEEE and IEC sign conventions conflict, so overloading the sign with lead/lag
would be ambiguous. Two explicit columns lose no quadrant information and chart simply.
Tag count is therefore 27 register tags + 1 derived = 28 per meter.

---

## 7. Block reads and automatic split

- **Read in blocks** (contiguous ranges up to `max_block`, protocol limit 125), never tag by tag.
  Reason: one 100-register read is far faster than many small ones on a shared bus.
- **Exception 02 (illegal address)** triggers recursive bisection at tag boundaries, trimming non-tag registers at the edges of each half. Only failing halves are subdivided; the resulting span plan is cached per device and block for the process lifetime. A single tag that still fails gets `config_error`. Each split emits a `block_split` event and increments `ems_block_split_total`.
  Reason: some firmware rejects gaps; bisection finds the minimal read set with few probes and no prior knowledge of which gaps are rejected.
- **Output shape:** `BlockData{Words, Valid, Time}` is always full block length, so decode uses block offsets whether or not the block was split. A tag with any invalid register gets `config_error`.
- **Error classes** drive decisions, never library strings: `ErrTimeout`, `ErrConnection`, `ExceptionError{Code}` (`IsIllegalAddress` = 02, `IsGatewayFailure` = 0x0A/0x0B).

---

## 8. Quality model and device state

Quality is a small integer on every cache entry and database row.

| Code | Name | Meaning | Stored in DB? |
|---|---|---|---|
| 0 | good | Read and decoded successfully | yes |
| 1 | stale | Good value older than `stale_factor` (3) x that tag's block interval | no, cache only |
| 2 | comm_fail | Timeout, connection error or gateway exception after retries | yes, NULL value |
| 3 | bad_value | Sentinel, NaN/Inf, or out of range | yes, NULL value |
| 4 | config_error | Template/decode/unreadable-register error | yes, NULL value |

- A failed read never writes 0. Value is NULL and quality says why.
- `stale` is computed only when the live cache is read, never stored; a DB `CHECK (quality IN (0,2,3,4))` enforces this.
  Reason: staleness is a function of "now", so storing it would be wrong the moment it is written.

**Device state machine** (per device): `unknown`, `online`, `offline`.

| Transition | Event |
|---|---|
| unknown to online | none (`service_start` covers it) |
| unknown/online to offline | `comm_fail`, once; all cache entries for the device become `comm_fail` |
| offline to online | `comm_restored` |

Per-tag quality is set on every read; the device state only changes on the transitions above.
Event kinds in 2a: `service_start`, `service_stop`, `comm_fail`, `comm_restored`,
`counter_reset`, `block_split`, `clock_jump`, `buffer_eviction`, `config_error`.

---

## 9. Timestamps and clock watch

- **UTC, millisecond precision, time the response arrived** at the collector. All times are truncated to the millisecond at creation.
  Reason: bit-identical keys across SQLite and Postgres make replay idempotent (section 12); the collector clock is the record of truth, not the meter's.
- **Clock watch:** every 5 s, compare wall-clock delta against monotonic delta. A difference over 2 s logs a warning and emits `clock_jump {delta_ms}`.
  Reason: NTP steps or manual changes corrupt interval energy; the event lets Phase 3 discount the affected window.
- NTP sync of the collector host is an operational requirement (plan risk E5).

---

## 10. Energy counters

- Counters are stored **cumulative, as whole Wh, VARh or VAh**: register value x `scale` x unit (answer 67). Interval energy is computed later (Phase 3) as differences. The live value is converted the same way. Halves round away from zero; a result outside int64 is `bad_value`.
- A counter's template `unit` must be Wh, kWh, MWh, VARh, kVARh, MVARh, VAh, kVAh or MVAh ("var" in any of var/VAr/VAR; the case of k and M matters). Anything else, or no unit, fails the config check (answer 71). A factor other than 1 is recorded in `tag.meta.counter_factor`.
- **Held counters.** If the database already has history for a counter and its stored unit or factor would change, the config sync keeps the saved `unit`, adds `meta.pending_unit` and `meta.pending_factor` and, when the template gives `rollover_bits`, `meta.pending_rollover_modulus`; it logs an error and writes a `config_error` event with a plain `message`. No readings of that counter are stored while `pending_unit` is present (the write counts them as held and logs the count), and its live value is published with no number and quality `config_error`. The unit correction command rescales the history by `pending_factor / counter_factor` (absent = 1), sets `unit = pending_unit` and `meta.counter_factor = pending_factor`, sets `meta.rollover_modulus = pending_rollover_modulus` or removes `rollover_modulus` when there is none, and removes the pending keys, all in one step. Storing and the live value resume without a restart. A counter saved in another unit or factor is not used as a counter-reset baseline.
- Buffered counter rows carry the factor they were made with (`rows.counter_factor`, empty = raw register value). At startup, rows with another factor than the template now has are rescaled; a row made with a factor below 1 was rounded and is dropped with a logged count. If this conversion fails, the collector still starts and keeps those rows in the buffer for a later start.
- The reset detector keeps the last good value per counter tag. It is seeded at startup from the database (`max(time)` row) when reachable; otherwise the first reading is the baseline.
- A lower value than the last emits `counter_reset {tag, prev, new}` and the value is still stored. The collector never corrects, clamps or back-fills.

**Reset vs rollover.** The DB interval-energy function labels a drop as status 2
(reset: counter went backwards, delta NULL) or status 3 (rollover: the counter
wrapped at `tag.meta->>'rollover_modulus'`, delta = new + modulus - prev). A tag
declares its wrap point with the optional template field `rollover_bits`
(16, 32 or 64; counter tags only, anything else fails validation). The registry
writes `meta.rollover_modulus` as the decimal string of 2^bits in the stored
unit, 2^bits x scale x unit (for example `4294967296` for 32-bit Wh and
`4294967296000` for 32-bit kWh; 64-bit is effectively never reached). Unset means no modulus, so every drop is a reset; PM5500 INT64 counters
leave it unset. DB sync rebuilds tag meta from the template on every run, so
manual meta edits are overwritten: configure rollover in the template.

Reason: resets, meter swaps and rollovers are facts about the field; correcting
them in the collector would destroy the evidence downstream analytics need.

---

## 11. What is stored vs kept in memory

| Data | Where | Cadence |
|---|---|---|
| Counter readings (energy) | DB | every slow poll (good, `bad_value`, `comm_fail` with NULL) |
| Analog values | DB | `sampler` snapshots every `sample_interval` (60 s, wall-aligned) |
| Fast values (2 s) | live cache only | every fast poll |
| Events | DB | on occurrence |

- Sampler rules: good and `bad_value` rows use the read time; `comm_fail` rows use the snapshot time; stale entries are skipped.
- `GET /live` on loopback serves the live cache as JSON (Get, Snapshot, DeviceState), giving a manual inspection point before any UI exists. Readers never block pollers.

Reason: at 2 s resolution the data volume is large and no 2a consumer needs it;
the 60 s snapshot matches spec 3.7 and keeps counters exact (never averaged).

---

## 12. Write path

- One transaction per flush (`batch_size` 500, `flush_interval` 2 s), three tables.
- Statement shape: `INSERT ... SELECT ... FROM unnest(arrays) r JOIN tag t ON (t.device_id, t.key) = (r.device_id, r.key) ON CONFLICT (tag_id, time) DO NOTHING`. Events use `ON CONFLICT (id, time) DO NOTHING` (event id is a UUID v7).
- **Idempotent replay:** a crash between commit and buffer ack only causes a re-send, which is a no-op.
- **Tag join in SQL by (device_id, key):** buffered rows carry names, not `tag_id`, so the collector can buffer even if the database was down at startup and ids were never known.

Reason: `COPY` cannot do `ON CONFLICT`; unnest is one round trip, idempotent, and
ample for roughly 120 rows/min. COPY into a temp table remains an option at cloud scale.

---

## 13. Outage handling

**Sink.** `Enqueue(Batch)` is non-blocking: an in-memory queue capped at 50k rows (oldest samples dropped, with a metric).
- DB up: write to Postgres; on error append the batch to SQLite and mark the DB down.
- DB down: write straight to SQLite; probe every `retry_interval` (10 s) with Ping, then config sync if it never ran, then mark up.
- Backfill loop: while SQLite is non-empty and the DB is up, Peek the 1000 oldest rows by id, Write, Ack up to lastID. It runs concurrently with live flushes.

Reason: polling must never block on the database, and replay must not need ordering coupling with live writes.

**SQLite buffer format.** One table `rows(id INTEGER PK AUTOINCREMENT, kind INT /*0 sample,1 counter,2 event*/, time_ms, device_id, tag_key, fval REAL, ival INT, quality, event_id, event_kind, detail)` with an index on `(kind, id)`.
Pragmas: `auto_vacuum=INCREMENTAL` (set before table creation), `journal_mode=WAL`, `synchronous=FULL`. Driver: `modernc.org/sqlite` (no CGO).
Reason: INTEGER keeps counters exact; FULL sync protects energy data at negligible cost for these volumes; no CGO eases ARM cross-builds.

**Size cap and eviction.** Used bytes = `(page_count - freelist_count) x page_size`. After each Append, if above `max_size_mb`, delete in 1000-row chunks in this order: oldest samples, then events, then counters (last resort, error-level log), then `incremental_vacuum`. Each eviction increments `ems_buffer_dropped_rows_total{kind}` and emits a `buffer_eviction` event.
Reason: spec 3.8 says drop analog samples first and keep counters and events; the plan adds a defined last resort so the cap is always enforceable.

---

## 14. Config sync to the database

Runs at the first successful DB connection; the sink does not flush until it succeeds.
- Upsert `site`.
- Upsert `device` (`ON CONFLICT (id) DO UPDATE`). Devices missing from YAML are set `enabled=false`, never deleted.
- Upsert `tag` (`ON CONFLICT (device_id, key) DO UPDATE unit, is_counter, meta`); `meta` holds register, type, block and verify.

Reason: history references devices and tags, so deletion would orphan or cascade-destroy it. Disabled devices are excluded from polling but still synced.

Related config rules: relative paths (`buffer.path`, `templates_dir`, `logging.file`) resolve against the config file's directory (a Windows service starts in System32); unit IDs 1 to 247 are valid on any transport, 255 only on `modbus_tcp`.

---

## 15. Security

- **Secrets:** the DB password comes from `database.password_env` (default `EMS_DB_PASSWORD`) or an optional `password_file`. Strict YAML decoding (`KnownFields`) rejects a `password:` key.
- **Redaction:** the config type has a redacting `LogValue()`; a unit test asserts the password never appears in logs or `%v` output.
- **Network:** no inbound listeners except the health server, which must bind loopback (config validation rejects anything else).
- **Service:** `kardianos/service`, name `QtechEmsCollector`, no dependency on the PostgreSQL service so the collector can run and buffer without the DB.

Reason: credentials must never reach git, logs or the network; the only listener is local and read-only.

---

## 16. Observability

Metrics (custom Prometheus registry in `internal/metrics`):
- Polling: `ems_poll_duration_seconds{connection,device,block}`, `ems_poll_errors_total{device,type=timeout|exception|conn|crc}` (`crc` reserved for RTU), `ems_poll_overrun_total{connection}`, `ems_block_split_total{device,block}`.
- Device: `ems_last_good_read_timestamp_seconds{device}`, `ems_device_online{device}`.
- Buffer: `ems_buffer_rows{kind}`, `ems_buffer_bytes`, `ems_buffer_dropped_rows_total{kind}`.
- Database: `ems_db_up`, `ems_db_write_errors_total`, `ems_rows_enqueued_total{table}`, `ems_rows_written_total{table,path=live|backfill}`.

`/healthz` returns 200 when the scheduler heartbeat is younger than 2 x the fast interval **and** either the DB is up or the buffer is writable. Otherwise 503.
Reason: the collector is healthy if it can still keep data, even while the DB is down.

Logging: `slog` JSON to stdout and a rotating file (lumberjack); service start/stop also go to the Windows Event Log.

---

## 17. Deferred to 2b and open items

| Item | Status |
|---|---|
| RTU and RTU-over-TCP drivers | implemented (read-only); RTU-over-TCP tested end to end, local serial port untested on hardware (see section 19) |
| `config_drift` event, config-poll group (firmware, CT/PT, meter time, every 24 h) | 2b; needs config-block reads |
| Direct-Ethernet PM5500 unit ID (likely 255) and serial settings | 2b; config already permits 255 on `modbus_tcp` |
| SQLite `synchronous=FULL` on slow SD-card ARM gateways | re-evaluate in 2b (plan E11) |
| Migration tool (golang-migrate vs dbmate) | decided (T26): golang-migrate file format and state table, applied by `db/scripts/apply-migrations.*`; see `db/README.md` |
| Go module path `github.com/abz1014/Qtec-EMS/edge/collector` | placeholder; rename via `go mod edit -module` plus import-prefix replace before first push (E6) |
| `p_dmd_last` (3764), `p_dmd_predicted` (3768) | template-only addition later (E1) |
| Sample policy (60 s snapshots, `comm_fail` timestamp semantics) | confirm with Phase 3/UI expectations; change lives in `sampler` (E9) |
| Windows service password delivery | machine env vars need service restart/reboot; `password_file` with ACL is the alternative (E7) |
| TimescaleDB native Windows build availability | confirmed in T0; fallback WSL2 (E3) |

## 18. Stall watchdog

If the poll scheduler stops making progress the collector restarts itself instead of hanging silently. `poller.Heartbeat()` is the oldest liveness stamp of any running worker. A watchdog goroutine (`internal/app/watchdog.go`) checks it every `polling.fast`. When the heartbeat is older than `polling.watchdog_factor` x `polling.fast` (default 10; `0` disables; otherwise >= 3) **continuously for 30 s**, it logs an error, enqueues a `watchdog_restart` event (best effort) and cancels the app with `ErrWatchdog` as the cause. `App.Run` then shuts down in the normal order (the event is flushed by the sink's bounded close; workers stuck in I/O are abandoned after 2 s) and returns `ErrWatchdog`. `cmd/collector` treats any non-nil `Run` error that was not requested by a stop as fatal and exits 1, so Windows service recovery restarts the process after 10 s. It never fires before the first worker heartbeat, and a single recovery within the 30 s hold resets the timer.

---

## 19. Phase 3 additions (summary)

Full reasoning is in `docs/phase3-design.md`.

- **1-minute aggregates.** `internal/agg` observes every poll through the live-cache observer and emits per-tag avg/min/max/n_good/n_total per wall-clock minute (counters excluded). A bucket is emitted one fast-poll interval after it ends; the first partial bucket after start is skipped; on stop the partial bucket is flushed. Reason: the database only receives 60 s snapshots, so these statistics cannot be rebuilt there.
- **Path to the database.** Aggregates travel in `model.Batch` through the sink, the SQLite buffer (schema v1 upgrade adds the aggregate table) and `store.Write` into `sample_1m` with `ON CONFLICT DO NOTHING`, so outage backfill is exact and idempotent. Invalid aggregates are dropped and counted; a poison row is dead-lettered.
- **Config revisions.** `store.Sync` appends a `config_revision` row when the spec hash changes and writes a `config_changed` event (section 14).
- **RTU.** `modbus_rtu` (local serial port) and `modbus_rtu_over_tcp` readers share the read-only guarantee of section 4. Hardware test of the serial port is outstanding.
- **Live values.** `GET /live/stream` on the loopback health server sends SSE diffs of the live cache once per second (at most 8 clients).
