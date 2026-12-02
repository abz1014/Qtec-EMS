# Phase 3 exit criteria and evidence

Criteria as defined in the master plan, with the test that proves each. Tests under `edge/collector/test/dbschema/*` need a real
TimescaleDB (`EMS_TEST_DSN`); they run in `collector-ci` (job `test-linux`, service `timescale/timescaledb:2.32.1-pg17`) and are
skipped elsewhere. Design background: `docs/phase3-design.md`.

## 1. Daily kWh from the rollups equals the meter delta

Evidence:

- Strict proof: `edge/collector/test/dbschema/energy/energy_test.go` `TestDailyEnergyEqualsCounterDelta` (migration 0003, T25). It seeds one full Karachi day (2025-03-10 00:00 to 24:00 at UTC+05:00, fixed zone; Asia/Karachi has no DST) plus 2 h either side, one strictly increasing counter reading per minute (random step of at least 2), and a second reading 30 s into every 7th minute that wins the slot. After `ems_compute_energy`, with `r_start` the last reading in the minute slot starting at the day's 00:00 and `r_end` the last reading in the minute slot starting at the next day's 00:00 (an interval is bucketed by its start slot), it asserts exactly (numeric, no rounding): `sum(delta)` of `energy_1m` over the day, `energy_1d.energy` for the day and `sum(energy_1h.energy)` over the day all equal `r_end - r_start`; and `energy_1d` has `n_ok = 1440`, `n_gap = 0`, `n_reset = 0`.
- Integration (telescoping, not a full day): `edge/collector/test/integration/energy_test.go` `TestEnergy` (scenario 14). Ramping counters served by the simulator pass through the real collector, buffer and database. For every counter tag on the units without a reset, the two interval deltas telescope exactly: `delta[0] + delta[1] = last reading - first reading`, with `first` equal to the initial simulator value. The hourly energy from `ems_energy` equals the sum of the interval deltas.
- `edge/collector/test/dbschema/query/query_test.go` `TestEnergyDailyMatchesFixture`: a seeded two-day fixture read through the query layer (`ems_energy` per-day energy, counts and `complete` flags against the expected values).
- `edge/collector/test/dbschema/query/query_test.go` `TestEnergyRecomputeOverCompressedChunks`: recomputation over a window whose `counter_reading` chunks were compressed (all 89 gap intervals regenerated).
- `edge/collector/test/integration/energy_test.go` `TestEnergy` (scenario 14): ramping counters served by the simulator through the real collector, buffer and database, then interval energy compared with the ramp.
- `apps/api/test/history.e2e-spec.ts` "complete Karachi day: energy as string, kWh as number, flags": the figure reaches the HTTP response unchanged.
- Related invariants: `TestGapSingleRowAndBackfill`, `TestIdempotent`, `TestBadQualityIgnored`, `TestConcurrentOverlappingRuns`, `TestStaleRowsRemovedWhenWindowEmpty` (energy test directory), `TestDailyBucketBoundaryKarachi` (`test/dbschema/analog`).

## 2. A simulated counter reset gives a flagged interval, not a spike

Evidence:

- `test/dbschema/energy/energy_test.go` `TestResetIsFlaggedNotSpike`: a backwards step yields status 2 with NULL delta, `n_reset` counted in the hour and day rollups, and the day's energy excludes the interval.
- `TestRollover` and `TestNonNumericModulusIsReset`, `TestNonsenseModulus` (`hardening_test.go`): a wrap at the configured modulus is status 3 with the correct positive delta; any other backwards step, including a bad modulus, is a reset.
- `test/integration/energy_test.go` `TestEnergy`: unit 12's counter is dropped by the simulator mid-run; the resulting `energy_1m` row has status 2.
- `internal/poller/worker_test.go` `TestCounterDecreaseEmitsReset` and `test/integration/decode_test.go` `TestCounterResetEvent`: the collector records a `counter_reset` event and keeps the raw values unmodified.
- `apps/api/test/history.e2e-spec.ts` "reset day: no spike, reset counted, incomplete": the API reports `nReset > 0`, `complete = false`.

## 3. A one-year trend returns in under 2 seconds

Evidence: `test/dbschema/query/query_test.go` `TestTrendPerformance` loads 525,600 one-minute rows for one tag (a full year), compresses old chunks, refreshes `sample_1h` and `sample_1d`, then asserts `ems_trend` over the last 365 days returns the `1d` resolution in under 2 s (the test fails otherwise).

Timings from the three latest `collector-ci` runs on `main` (GitHub-hosted runner, `go test -race`; runs 46773813893, 46775018689, 46776083586), as logged by the test:

| Query | Rows | Resolution | Time |
|---|---|---|---|
| 1 year | 366 | 1d | 5.5 to 8.8 ms |
| 60 days | 1441 | 1h | 6.8 to 11.5 ms |
| 24 hours | 1440 or 1441 | 1m | 6.0 to 10.4 ms |

Generating the year of data took 10.6 to 18.2 s and refreshing both rollups 2.4 to 4.0 s in the same runs. These are one tag on a CI runner; the production tag count and the dev PC's disk will differ. The margin to 2 s is more than two orders of magnitude, so the criterion holds with room for 100 times more tags per query.

`apps/api/test/history.e2e-spec.ts` ("1 y span reads daily (Asia/Karachi) data") shows the API picks the same resolution.

## Other Phase 3 evidence

- Aggregates end to end, including DB outage: `test/integration/aggregate_test.go` `TestAggregates`, `TestAggregatesDBOutage`; `internal/sink/sink_agg_test.go` `TestAggregatesOutageBackfillExactNoDuplicates`; `internal/sink/sink_db_test.go` `TestAggregateOutageThroughProxyRealStoreAndBuffer`.
- Migrations up, down, up and a no-op up, plus `migrate` CLI compatibility: first steps of `collector-ci` `test-linux`.
- Backup and restore equality: `db-ci` job `backup-restore`.

## What still needs real meters (Phase 2b and soak)

None of the above used a physical meter. Open items:

1. **Modbus RTU on a real serial port (Windows COM, RS-485).** Only RTU-over-TCP and framing against the simulator are tested. Needed: one PM5500 (or any Modbus RTU device) on a USB-RS485 adapter, a poll plan that reads cleanly for hours, timing at the real baud rate.
2. **Real counter behaviour.** Confirm the PM5500 INT64 counters never wrap in practice (template leaves `rollover_bits` unset) and what a real reset or firmware clear looks like. If any meter has 32-bit counters, set `rollover_bits: 32` for them.
3. **Daily kWh against a meter display.** Compare `energy_daily_v.energy_kwh` for a full Karachi day with the meter's own register or display, on real hardware.
4. **Power factor sign and averaging** on real loads (lead/lag around unity).
5. **The 8-hour soak** (`docs/soak-test-2a.md`, `tools/soak-run.ps1`) is a Phase 2a exit item; it has not been run on `main`, which includes the Phase 3 aggregator. The soak baseline decision is in `docs/MORNING-HANDOFF.md`.
