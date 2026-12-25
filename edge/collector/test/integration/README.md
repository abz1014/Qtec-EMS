# Integration tests (Phase 2a, task T21)

End-to-end tests that run the real collector (`internal/app`) against

- the Modbus test server `test/simserver` (PM5500 register map, fault injection),
- a throwaway TimescaleDB database created per test by `internal/testutil/pgtest`,
- the toggleable TCP proxy `test/tcpproxy` placed between the collector and the
  database to simulate outages.

Timing is fast: fast poll 200 ms, slow poll 1 s, sample interval 1 s, request
timeout 150 ms (test 10: 5 s) with 1 retry.

## Running

The tests are skipped unless `EMS_TEST_DSN` is set. The role needs `CREATEDB`
and the right to `CREATE EXTENSION timescaledb` (a superuser is simplest), the
server must have the **TimescaleDB** extension available, and the DSN **must
contain a password** (the app reads it from the environment, never from YAML).

```powershell
$env:EMS_TEST_DSN = "postgres://postgres:<password>@localhost:5432/postgres?sslmode=disable"
go test -count=1 -v ./test/integration/...
go test -race -count=1 ./test/integration/...      # needs gcc/cgo; CI runs this
Remove-Item Env:\EMS_TEST_DSN
```

CI uses the `timescale/timescaledb:2.32.1-pg17` service container (see
`.github/workflows`). A plain PostgreSQL without TimescaleDB makes `pgtest.New`
fail at `CREATE EXTENSION`; without `EMS_TEST_DSN` everything skips.

Set `EMS_IT_LOG=1` to get the collector's debug log on stderr.

Expected runtime: about 2.5 to 3 minutes. Tests 6 and 10 run alone (they compare
process-global Prometheus counters, so they must not overlap with other tests);
the rest run in parallel, each with its own database, simulators and proxy.

## Scenarios

| # | Test | What it proves |
|---|------|----------------|
| 1 | `TestHappyPathDecode` | DB values equal the simulator values (per-unit distinct values), counters exact, `pf_total_lead` 0 for 0.92 and 1 with PF 0.95 for raw 1.05, 28 tags per device synced |
| 2 | `TestGatewayOneInFlightDirectParallel` | gateway simulator `MaxInFlight()==1`, requests serialised; two direct connections are polled concurrently |
| 3 | `TestSentinelGivesBadValue` | `0xFFC00000` on `v_an` gives a sample row with NULL value and quality 3, neighbours good, no comm failure |
| 4 | `TestCommFailAndRestore` | silent unit 11: `comm_fail` event and NULL quality-2 counter/sample rows, other units unaffected, then one `comm_restored` |
| 5 | `TestBlockSplitAllTagsGood` | register gaps 3034-3035 and 3094-3109: one `block_split` per device, every tag good |
| 6 | `TestDBOutageBackfill` | 10 s outage: buffer > 0, drains to 0; per counter tag `count == count(distinct time)`, no gap > 1.5 s; DB `counter_reading` rows == `ems_rows_enqueued_total{table="counter_reading"}` delta |
| 7 | `TestStartWithDBDown` | start with the DB unreachable, then sync and backfill; older rows replayed, all 16 counters present |
| 8 | `TestRestartWhileDBDown` | stop with a non-empty buffer, second instance on the same SQLite file replays; DB rows == rows enqueued by both instances |
| 9 | `TestCounterResetEvent` | lowering `e_act_del` stores the raw lower value and emits one `counter_reset` (prev/new as strings) |
| 10 | `TestTinyBufferEvictsSamplesFirst` | 1 MB buffer (the config minimum) overflowed by 16 devices at 200 ms sampling: only samples evicted, every enqueued counter row stored or still in the buffer, every device still polled while the buffer is full, at most 300 Modbus requests on the line between two counter rows of a meter, `buffer_eviction` events account for every evicted row |
| 11 | every test (cleanup in `startSim`) | `WriteAttempts()==0` and only function codes 3/4 reached any simulator |
