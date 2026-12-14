## Plain summary

**What changed.** The Demand / MDI report now asks the database for the highest demand of every period (hour or day) of every meter in one go, instead of asking once per period and per meter. The numbers, the times and the dashes for missing data stay exactly the same.

**Why.** A month at hourly detail for four meters meant almost 3,000 small database calls. Now it is two or three, so the report builds much faster and puts less load on the database.

**What could break.** If the new database query differed from the old calculation, a peak or its time could differ. Tests compare the new path with the old one value by value (gaps, ties, retired and nested meters) and they match. No demand formula, no table, no migration changed.

**How you can check by hand.** Open Reports, Demand / MDI, pick a month with hourly or daily periods, run it, and compare the peaks and times with the same report on main (or a PDF made earlier). They must be identical, and periods without data must show a dash. The run should feel quicker at hourly detail.

## Technical details

- Owner approval under rule 2 (2026-12-10) covers a speed change only. No change under `db/migrations`, `db/mssql/migrations`, `edge/collector`; no new dependency.
- `StatsRepository.windowMax` and `refineMinutes` (PostgreSQL / Timescale): one aggregate per grid. It uses the same predicates as `stats` (`bucket >= time_bucket(unit, from)`, `bucket < to`, `n_good > 0`) and the same tie rule (`ORDER BY max DESC, bucket ASC`); windows over 2 days read `sample_1h` and refine the minute from `sample_1m`, as before.
- `StatsService.bucketMax` and the report port `bucketPeaks`; `demand-mdi.ts` calls it once. The template still picks the peak with `pickPeak`, sums and selects meters with the unchanged scope code (empty selection = site total, ancestor and descendant counted once, retired meters never summed).
- The history database is PostgreSQL only: there is no SQL Server stats repository, so no MSSQL change is needed.
- The old per-period `NotFoundException` catch is replaced by the new read returning no entries for an unknown meter (same dash).

## Equivalence evidence

- `demand-mdi.spec.ts`: report from `bucketPeaks` equals the report from one `stats` call per period and meter, for 6 source sets x 2 rollups, with a gap day, a tie on the day peak, retired and nested meters.
- `apps/api/test/demand-bucket-max.e2e-spec.ts` (PG 17 + Timescale, port 5433): `bucketMax` equals `stats` per window and device for hourly, daily, long (hour path, partial first hour) and out-of-range windows; seeded ties (in an hour and across hours), boundary minute, `n_good = 0` row, gap hour, empty day, counter-only meter, unknown meter; the full report equals the old path for 6 parameter sets with a retired meter.

## Timing (local test DB, 4 meters x 31 days of 1-minute data, old path at the old concurrency of 2)

| Grid | Old | New |
| --- | --- | --- |
| hourly, 744 periods x 4 meters | about 1.3 s | about 0.11 s (12x) |
| daily, 31 periods x 4 meters | about 0.14 s | about 0.10 s |

Outputs were identical in every run. Gain grows with network latency to the database (round trips cut from about 3 per cell to 2 or 3 in total).

## Known gaps

- Only PostgreSQL exists for history; nothing for SQL Server.
- The branch is `wave5/demand-bucket-max-v2` because the earlier branch had an unmerged base and could not be force-pushed.
