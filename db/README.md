# db

PostgreSQL + TimescaleDB schema for Q-Tech EMS.

## Layout

- `migrations/NNNN_name.up.sql` / `.down.sql` - schema migrations (no BEGIN/COMMIT inside; the applier wraps each file in a transaction unless it starts with `-- ems:no-transaction`).
- `scripts/apply-migrations.ps1` - Windows applier.
- `scripts/apply-migrations.sh` - Linux/CI applier.
- `scripts/backup.ps1` / `backup.sh` and `restore.ps1` / `restore.sh` - dump with checksum and verified restore, see [../docs/backup-restore.md](../docs/backup-restore.md).
- `scripts/soak_check.sql` - result queries of the Phase 2a soak test.
- `scripts/dev-bootstrap.sql` - creates role `ems` and database `ems_dev` (already done on the dev PC; for other machines).

## SQL Server (hybrid plan)

- [../docs/db-contract.md](../docs/db-contract.md) - DB-neutral contract: naming, time, collation and code rules, the PG-to-MSSQL mapping of every object in migrations 0001-0006, and the conformance test for each rule.
- [../docs/sqlserver-hybrid-plan.md](../docs/sqlserver-hybrid-plan.md) - plan for adding SQL Server as a reporting database and the path to SQL Server only.

## Migrations

| Version | File | Contents |
|---|---|---|
| 0001 | `0001_init` | site, device, tag, `sample`, `counter_reading`, `event` (hypertables), quality codes |
| 0002 | `0002_analog_aggregates` | `sample_1m` (written by the collector), continuous aggregates `sample_1h`, `sample_1d` (Asia/Karachi days, `n_good`-weighted average), columnstore after 7 days, retention 90 d (`sample`) and 730 d (`sample_1m`) |
| 0003 | `0003_interval_energy` | `energy_1m` and `ems_compute_energy()` (statuses 0 ok, 1 gap, 2 reset, 3 rollover), jobs every 5 min (last 2 h) and daily (last 8 days), `energy_1h`, `energy_1d` |
| 0004 | `0004_query_layer` | `ems_trend()`, `ems_energy()`, view `energy_daily_v` |
| 0005 | `0005_config_revision` | `config_revision` table (written by the collector on sync) |
| 0006 | `0006_energy_compute_hardening` | advisory lock, bucket ownership, modulus validation in `ems_compute_energy()` |
| 0007 | `0007_app_schema` | schema `app` for the API (users, sessions, audit, hierarchy, library items, site settings) and NOLOGIN role `ems_app_rw`; SQL Server equivalent is `0008_app_schema` (see ../docs/db-contract.md 3.5) |
| 0008 | `0008_alarms` | `app.alarm_rule`, `app.alarm` (alarms-lite); SQL Server `0009_alarms` |
| 0009 | `0009_alarms_v2` | alarm model v2: extends the alarm tables (levels, shelving, `extreme_value`, `extreme_phase`), adds `alarm_transition`, `incident`, `system_setting` and two `audit_event` indexes; SQL Server `0010_alarms_v2` (docs/db-contract.md 3.6) |
| 0010 | `0010_hierarchy_diagram` | hierarchy kinds `supply` and `transformer` (non-metered, one-line diagram only) plus `hierarchy_node.icon`, `rating_kv`, `rating_kva`; the down file refuses to run while such nodes exist; SQL Server `0011_hierarchy_diagram` (docs/db-contract.md 3.7) |
| 0011 | `0011_app_device_setting` | `app.device_setting(device_id, key, value, updated_by, updated_at)`, PK `(device_id, key)`, keys `rated_current_a`, `nominal_voltage_v`, `rated_kva`, value `{"v": n}` with n > 0 (device page % load); SQL Server `0012_app_device_setting` |
| 0012 | `0012_energy_grain_clip` | `ems_energy()` day and month grains clip to `[from, to)`: whole days from `energy_1d`, partial edge days from `energy_1h`; labels stay at the day or month start; no SQL Server counterpart (history is PostgreSQL only) |
| 0013 | `0013_w5_demand_backup` | `app.alarm_rule_w5_backup`: copy of the W5 demand rows plus what the demand migration changed (`alarms retire-w5-demand`, B2.6w); the migration converts or merges the rows and `--revert` plus `down` restores them; SQL Server `0013_w5_demand_backup`. AD-B13 ("no data migration") is superseded for `demand_mdi` only. `down` restores the W5 demand row from the backup, so a converted rule that a user deleted after the conversion comes back (and a document rule edited after it keeps the edit only in the document, which `down` leaves in place) |
| 0014 | `0014_app_security` | `app.password_history` (newest argon2id hashes per user, at most 24, for the "last N passwords" rule) and `app.login_attempt` (failed logins per client address, so the per-IP throttle survives a restart); SQL Server `0014_app_security`; `down` drops only these two tables (loses the history and the counts). Without them the API runs on the in-memory limiter and `/health` reports `loginLimiter: "memory"` |
| 0015 | `0015_app_reports` | `app.report_run` (server-made report runs and, for a done run, the file bytes up to 20 MiB; `requested_by` is the user id, FK `ON DELETE CASCADE`, so a deleted user's runs and files go too) and `app.kpi_denominator` (user-entered KPI denominators per site, id and period; `entered_by` is a plain label, no FK); SQL Server `0015_app_reports`; `down` drops only these two tables (loses the runs, files and denominators). The API purges runs after 90 days, 50 rows per delete |
| 0016 | `0016_counter_unit_kwh` | PostgreSQL only (SQL Server frozen at 15): function `ems_counter_to_kwh(unit, value)` (Wh / 1000, kWh as is, MWh x 1000, else NULL) and `energy_daily_v` recreated with the same columns so `energy_kwh` covers Wh, kWh and MWh (plan item C-8, DB-M6); `down` restores the 0004 view and drops the function; no data is touched |
| 0017 | `0017_device_retirement` | `app.device_retirement(device_id, retired_at, set_by, set_at)`: the date a retired meter (`device.enabled = false`) was retired (C-4, OD-05); a retired meter counts in totals only before it, and a retired meter with no row is never counted. A trigger on `device` removes the row when the collector sync turns the device back on. PostgreSQL only (SQL Server frozen at 15, OD-09); `down` drops the trigger, the two functions and the table (loses the entered dates) |
| 0020 | `0020_late_data_recompute` | late data (C-9, DB-H6): a trigger notes late counter rows (older than the compression window minus a day, capped at 7 days; newer than the `sample_1m` retention; good quality only) and late `sample_1m` rows in `ems_late_range`; job `ems_late_data_job` (every 15 min, at most 100 meter-days per run) recounts only the late meter with `ems_compute_energy_tag` (the unchanged calculation for one tag), refreshes its `energy_1h`/`energy_1d` (and `sample_1h`/`sample_1d`) and logs the energy change in `ems_recount_log`; also refreshes old rollup ranges that changed (reading after more than 35 days offline); admin command `ems_recompute_energy_range(from, to [, tag])`; PostgreSQL only (SQL Server is frozen at 0015); the queue and the log are their own tables and survive `down` |
| 0021 | `0021_gap_energy_spread` | PostgreSQL only (SQL Server frozen at 15; the number is renumbered again at merge if another migration lands first): `ems_compute_energy_tag()` (the one body of 0020) spreads a gap evenly over its minutes (one status 1 row per minute, whole units adding up to the counter difference, each minute in its own hour and day); a gap of up to and including 7 days is spread, a longer one is not spread and goes to the new table `energy_unallocated` (read by `ems_energy_unallocated()` for the period totals only; in no minute, hour or day); a gap with no energy is ONE measured-zero row (status 0, its whole span; table `energy_zero_stretch` lists them and `ems_energy()` counts their minutes in every hour, day and month they cover); table `ems_gap_spread_setting` (`enabled`, `effective_from`; older history is left as it is). Rollover and reset gaps stay as before. `down` collapses every spread gap back into one row with the same total, puts unallocated gaps back as the single row, turns zero stretches back into status 1, restores the 0020 `ems_compute_energy_tag` and the 0012 `ems_energy`, and drops the tables; on a large compressed history it may need `timescaledb.max_tuples_decompressed_per_dml_transaction` raised (plan item C-2, DB-H1, OD-03, owner answers 171, 172, 178) |
| 0023 | `0023_production_calendar` | `app.production_calendar_rule`: the production day and shifts of a site as effective-dated rules (F-1): the production-day label a rule starts on (null = from the beginning, one per site), the day start (`HH:MM`, site time) and the shifts (JSON: name, start, length in minutes). Every existing site gets the default rule (06:00, shifts A 06-14, B 14-22, C 22-06). The cuts are made in the site time zone by the API helper. PostgreSQL only (SQL Server frozen at 15; there the built-in default is used); `down` drops the table (loses every rule) |
| 0024 | `0024_device_setting_wiring` | PostgreSQL only (SQL Server frozen at 15): `app.device_setting` key `wiring`, value `{"v": 3}` or `{"v": 4}` (Trends T-1; no row means 4-wire) |
| 0025 | `0025_supply_type` | PostgreSQL only (SQL Server frozen at 15): `app.hierarchy_node.supply_type` (utility, generator or solar; supply nodes only, existing supplies become utility): only incomers under a utility supply feed billing demand (F-2) |
| 0026 | `0026_device_last_good` | PostgreSQL only (SQL Server frozen at 15): `device_last_good` (one row per meter: minute of its newest good analog reading), written by the collector after each stored batch, only forward; filled once from the last 30 days of `sample_1m`; `down` drops the table |
| 0029 | `0029_energy_guard` | PostgreSQL only: (1) the 5-minute and daily energy jobs lift the TimescaleDB decompression limit for their own transaction (large sites); (2) Max kW guard (C-1): `energy_held`, `energy_guard_limit`, `energy_guard_review`, `energy_guard_setting`, view `energy_held_open`, `ems_energy_review()`, read access to `ems_late_range` and `ems_recount_log` for `ems_app_rw`, device settings `max_kw`, `ct_primary_a`, `line_voltage_v`, and a new body of `ems_compute_energy_tag`. `down` restores the 0021 body; it drops the held list, the limit history and the three device settings, and keeps the reviews |
| 0030 | `0030_counter_unit_correction` | PostgreSQL only: one-off correction of a counter saved in the wrong unit (F-5): `ems_correct_counter_unit()` multiplies the history of a counter the collector holds and releases it, `ems_finish_unit_correction()` writes the audit entry, `ems_unit_switch_time()`, log `ems_unit_correction` (kept by `down`); used by the admin command `counters correct-unit` (see below) |
| 0031 | `0031_utility_connection` | `app.utility_connection` (one bill: name, billing day, how incomer demand is added), `app.utility_incomer` (its meters, one connection per meter), `app.sanctioned_load` (kW from a date), `app.billing_period` (bill dates as typed) (F-4). Every existing site gets one connection and a copy of its contract MDI (if set) as sanctioned load; a trigger gives a new site its connection. PostgreSQL only (SQL Server frozen at 15; there the API answers 409); `down` drops them (loses what was entered) |
| 0032 | `0032_device_retirement_history` | PostgreSQL only (SQL Server frozen at 15): `app.device_retirement_history`, the record of earlier retirements; turning a meter back on copies its date here before removing it (owner answer 93). Nothing calculates from it. Numbered after 0031 |
| 0033 | `0033_shift_end_recount` | PostgreSQL only: counter readings that arrive 90 minutes to about 6 days late are noted in `ems_shift_late`; job `ems_shift_recount_job` (every minute, does nothing when nothing is noted) recounts the noted meters once their shift has ended (5 minutes after its end, calendar of 0023, site time zone), so a finished shift is corrected as soon as its late readings arrive; same calculation and log as the late-data job, at most 100 meter-days per run (job config `{"max_days": n}`), oldest notes first; a unit correction is refused while a note waits (F-7, owner answers 46, 47, 49 and 2026-12-25 no. 6); the queue survives `down` |
| 0034 | `0034_counter_step_guard` | PostgreSQL only: the Max kW guard never holds a jump of one register step of a whole-number counter (C-1). New functions `ems_counter_step`, `ems_guard_holds`; new bodies of `ems_compute_energy_tag` and `ems_check_counter_unit_0030` (0033's wrapper `ems_check_counter_unit` is not touched; needs 0033 and stops without it). No row is written. `down` restores the 0029 and 0030 bodies |
| 0035 | `0035_incident_end_approximate` | PostgreSQL only (SQL Server frozen at 15): `app.incident.end_approximate`, set when an incident was closed at a restart without its real end; cleared when a recheck finds the end. |
| 0036 | `0036_meter_replacement` | PostgreSQL only (SQL Server frozen at 15; there the repository says "not available"): `app.meter_replacement`, which meter was at a tree node before, until when, and from when the new one counts (F-11, R5-1). Rules are in the database: once old and once new among links not undone, new start not before old end, whole minutes, same site, one chain per place, parts of a chain in time order, no loop, only the newest link of a chain can be undone, and an undone link stays undone. The application role can add a link and mark it undone, and cannot change or delete it otherwise. Nothing reads it yet, so no figure changes. `down` drops it (loses the links) |
| 0037 | `0037_breaker_names_windings` | PostgreSQL only (SQL Server frozen at 15; there the API refuses a tree that carries them): `app.hierarchy_node.breaker_name` (1 to 16 characters, no outer blanks, any node kind), `primary_winding` and `secondary_winding` (delta or star, transformer nodes only). All nullable, NULL = not entered, existing rows unchanged. `down` drops the three columns (loses the entered names and windings; the nodes stay) |

**Migration numbering.** `0010_hierarchy_diagram` (PG) / `0011_hierarchy_diagram` (SQL Server) took the next numbers, so the later Plan B migrations shift by one: B3.2 took PG 0011 / MSSQL 0012 (`0011_app_device_setting` / `0012_app_device_setting`), B2.6w took PG 0013 / MSSQL 0013 (`0013_w5_demand_backup`), so B4.4 is PG 0014 / MSSQL 0014 and B5.2 is PG 0015 / MSSQL 0015 (check the numbers on main before taking one) (PG 0012 is `0012_energy_grain_clip`). Do not reuse the old numbers.

Design reasons and known limitations: [../docs/phase3-design.md](../docs/phase3-design.md). Roles used by other components: the collector needs write access to
`sample`, `sample_1m`, `counter_reading`, `event` and the config tables; the API (`apps/api`) should use a read-only role with `SELECT` on the history tables and `EXECUTE` on `ems_trend` and `ems_energy`.

Late data (C-9): readings that arrive later than the compression window are noted by a trigger and counted by `ems_late_data_job` (every 15 minutes); nothing needs to be done by hand. Only the late meter is recounted (area and site totals, balance, cost and MDI are read from the meter's rollups, so they follow). `SELECT count(*) FROM ems_late_range` shows what is waiting (0 means nothing); `SELECT * FROM ems_recount_log ORDER BY id DESC` shows every recount (meter, period, energy before and after, kWh change). A run counts at most 100 meter-days (job config `{"max_days": n}`); a longer range is re-queued with `resume_from` and continues on the next run.

Shift end (F-7, answers 49 and 2026-12-25 no. 6): the 15-minute job only takes readings older than about 6 days and the 5-minute job only looks 2 hours back. Readings that arrive in between are noted in `ems_shift_late` and counted as soon as their shift has ended: at the latest about 5 minutes after the shift end, or within a minute of arriving for a shift that is already over. `SELECT * FROM ems_shift_late` shows what is waiting. If a manual `CALL ems_shift_recount(now())` ends with an error, close that database session: it still holds the run lock, and until it ends no run of the job does anything. A run counts at most 100 meter-days (job config `{"max_days": n}`); a meter is counted whole in one run and otherwise waits for the next. Only a meter whose own window is longer than the limit (silent for more than about 100 days) is counted over several runs, a minute apart, and its total can be too low until the last one. Readings that were already late before the upgrade to 0033 are not noted: the daily 8-day job counts them, as before.

To recount a range by hand (for example after a fixed meter clock), call the admin command outside a transaction block; it recounts in pieces of one day and refreshes the hourly and daily rollups for that range:

```sql
CALL ems_recompute_energy_range('2026-11-01+05', '2026-11-08+05', 42);   -- meter (tag id) 42 only, logged
CALL ems_recompute_energy_range('2026-11-01+05', '2026-11-08+05');       -- every meter, with today's settings, not logged
```

Warning: the form without a tag recounts every meter in one statement per day. On compressed days it can hit the TimescaleDB limit of 100000 decompressed tuples per statement ("tuple decompression limit exceeded") at roughly 70 or more one-minute meters. Use the per-meter form (the job does) or recount in short ranges.

The range start is used as given: a late reading in the same minute as a stored one replaces that minute's value, so the interval that starts in the previous minute changes; start the range at the last reading before that minute (the job does this by itself). The range end is used as given too: the interval that runs from the last reading inside it to the next reading after it is not rebuilt, so end the range after the next reading when you need it.

Rollback and the queue: `ems_late_range` and `ems_recount_log` are their own tables and the `down` file leaves them in place, so late readings that are still waiting survive a rollback and are counted after the next `up`. Late readings that arrive while 0020 is not applied are never noted (recount them by hand with the command above). There is one shared body of the energy calculation: `ems_compute_energy_tag(tag, from, to)` (tag NULL = every meter), and the two-argument `ems_compute_energy` just calls it with NULL. There is no guard and no second copy; a later change to the calculation replaces that one body, and `TestComputeEnergyTagEqualsAllTags` checks that both entry points give the same rows. `down` puts the 0006 body back into `ems_compute_energy`.

## Max kW guard (0029)

A jump of a kWh, kvarh or kVAh counter bigger than Max kW x hours between the two readings x tolerance (1.5 unless an administrator has set another number from 1 to 10 on "Limits and targets") is held: it is in no total, its minutes count as missing, and it is listed in `energy_held_open`. Raw readings are never changed or deleted. Max kW is the meter's `max_kw`, else sqrt(3) x `line_voltage_v` x `ct_primary_a`, else **5000 kW: a main incomer above 7.5 MW with no Max kW entered has real energy held**. **Do not install database version 0029 at a client unless the same release has the Max kW field (#334), the review API (MK-3) and the review screen with the note on totals (MK-5). The alarm for held readings and the tolerance setting belong in the same release.**

One register step is never held (0034): a meter whose register counts whole kWh may always go up by 1 kWh. The collector accepts only whole-number registers as counters; anything else would have no step. A meter that moves in coarser steps than its register says is not covered (a Wh register that goes up 1,000 kWh at a time): each of those steps waits for review. A jump already on the held list stays held as long as its two reading times stay the same; a late reading that changes one of them makes it a new jump, judged with the allowance. Steps held before the upgrade stay on the list and keep the alarm on until someone decides each one. Until then their energy is missing from totals and cost. Example: 40 one-step jumps of 1 kWh held before the upgrade: afterwards the page still lists 40, the alarm says 40 are waiting, and their 40 kWh are missing. `down` of 0034 keeps the counted energy until its interval is computed again; it is then held and listed, and stays listed after a new `up`.

A test or demo database that already ran an earlier build of 0029 does not get later changes by itself: run that one migration down and up again, or recreate the database.

Order at an upgrade (Max kW cannot be entered before it, because 0029 adds the setting): (1) run `scripts/energy_guard_precheck.sql` (reads only; needs database version 0021 or later) and note the meters that really run high; (2) upgrade; (3) enter their Max kW straight away; (4) look at `energy_held_open`. A Max kW entered later does not release readings already held: a 10.2 MW incomer has about 1,440 readings held a day until it is entered.

A change of Max kW or tolerance counts from the moment it is saved; earlier readings are not judged again. A review (`ems_energy_review`) is applied by the late-data job within 15 minutes. `down` followed by a run books held and "meter replaced" jumps as energy, as before 0029, and they stay booked after a new `up` (readings from before an `up` are never judged): export `energy_held` first.

Migration numbers: the database keeps one version number. A migration with a lower number that is merged after 0029 has reached a database is skipped there.

0029 also replaces the late-data job (rejected readings are skipped; the recount ends on a whole minute) and lets `ems_app_rw` read `energy_zero_stretch` and `energy_unallocated`.

Large sites: the energy jobs lift the decompression limit for their own transaction. The manual all-meters `ems_recompute_energy_range` (without a tag) is not covered.

## Correcting a meter saved in the wrong unit (F-5)

PM5500 sites: nothing to do.

Use this when a counter does not count in Wh, or its history was saved in the wrong unit or scale (for example kWh saved as if it were Wh). The collector **holds** such a counter: it logs an error naming the meter and counter, saves nothing for it, and waits for this correction. The command (`counters correct-unit`, database version 0030) multiplies that one counter's history, then releases it; saving starts again without a restart. Other counters and meters are not touched. Reports already saved as files do not change. PostgreSQL only.

The upgrade itself is in [../docs/runbooks/upgrading-the-software.md](../docs/runbooks/upgrading-the-software.md) ("Meters that do not count in Wh").

1. **Take a backup first** (`scripts/backup.ps1`, [../docs/backup-restore.md](../docs/backup-restore.md)). A wrong correction is repaired from this backup, by the developer.
2. After the upgrade, and before running the correction, reload every open EMS page and wall screen (F5). An old page shows 1,000 times too much otherwise.
3. Check the unit and scale in the meter's template and start the collector (after an upgrade from an older collector the template is already right). Look in Alarms > System Events for "is not being saved": that counter is held. Run the correction soon: nothing is saved for this counter while it is held (the counter is cumulative, so the total is kept; after more than 7 days the energy of the gap is not put into any day, and is not priced).
4. Open PowerShell as Administrator. No password is needed. Run the dry run (it changes nothing):

   ```powershell
   C:\ProgramData\QtecEMS\bin\ems-cli.ps1 counters correct-unit --meter mtr-10 --counter e_act_del
   ```

   The dry run makes the same checks as the real run and writes nothing. If it ends with a refusal instead of the words to add, do not go on. "A recount of this counter is waiting": try again in 15 minutes; if it still says so, late readings of the running shift are waiting: try again about 10 minutes after the shift ends. Still waiting the next day: call the developer. "An earlier correction of this counter is not finished": go to step 7. Any other refusal: call the developer. The checks run again at the real run, because new readings may arrive in between.

   On a developer PC, in `apps/api`: `node dist/cli.js counters correct-unit ...`. If it says "Use the database owner login", stop and call the developer.
5. Stand at the meter (check the name and number on it) and compare its display with the last "after" value, for example 1,334,635,000 Wh = 1,334,635 kWh. A little more on the display is normal. If it differs by 10, 100 or 1,000 times, stop and call the developer. Do this for every meter: all meters with the same template are held, also one that did not need the change. If the dry run lists a counter reset, check that the unit was the same before and after. It may also list "counter rollover at <site time>: <before> -> <after>. Check that the unit was the same before and after; if you are not sure, stop and call the developer." The dry run lists every rollover, because the display check cannot see a change of unit there: the last value is right although the older part would become wrong. Of more than 5 resets or rollovers only the first 5 are listed: then call the developer before you go on. If the dry run says the counter "was already corrected once and the collector holds it again", call the developer before you go on.
6. Run the same command again with the words the dry run printed at the end (`--apply --confirm-meter ... --confirm-factor ... --reason "<why>"`). It takes about 20 to 30 seconds for one meter with a year of data (up to 90 seconds on a busy PC). A collector that starts or reconnects in that time waits until the correction ends (15 to 30 seconds). Do not close the window; wait for "done: ... audit entry written".
7. If it stops half way (power cut, lost connection), or says to run it again, run the same command again. It finishes what is left and never multiplies twice.
8. Check: System Events shows no new "is not being saved" for this counter; the meter page shows about the kWh on the meter's display; last month's energy looks right; Setup > Audit shows "Stored meter unit corrected". If anything is wrong, stop the collector and call the developer.

The command refuses: a counter the collector does not hold (so a second run is refused); a confirmation that is not the factor the collector asked for; a history that already jumps by the factor, up or down (part of it is in another unit; checked for factors of 100 or more and 0.01 or less; a rollover by the counter's rollover size is not such a jump (for factors of 100 or more)); a "meter replaced" jump that would be counted, or would become a counter reset, after the correction; a counter whose recount is waiting (a late reading or a review not yet counted). The recount jobs also run with the collector stopped: try again in 15 minutes; if it still says so, late readings of the running shift are waiting: try again about 10 minutes after the shift ends. Still waiting the next day: call the developer. The jump check cannot see a change from a reading under 100 (for example 80, 90, 91000): step 5 and your knowledge of the meter are the check.

Max kW guard: the limits (kW) are not changed. Held jumps, and intervals that are above the limit only in the corrected unit, are judged again, so each is either in the totals or in the held list. Reviews are kept: each is written again for the corrected values, with the same person and time (the old record stays).

Compressed history is handled in one transaction (the 100000-row limit is lifted for it only); the rows touched stay uncompressed until the next run of the compression job, so keep free disk space (about 250 MB for one counter with a year of one-minute data).

## Decision (T26): golang-migrate format and state, applied by our scripts

Files use golang-migrate naming (`NNNN_name.up.sql` / `.down.sql`) and the state table is exactly golang-migrate's postgres one: `schema_migrations(version bigint PRIMARY KEY, dirty boolean NOT NULL)`, a single row. Our scripts (`apply-migrations.ps1` / `.sh`) do the applying, so the `migrate` CLI is not a runtime dependency, but it stays compatible (`migrate -path db/migrations -database <dsn> version` reads our state; CI checks this).

- `up [N]` creates the table if missing, refuses a dirty database, then applies each pending file (version > current) ascending. Each file and its version update run in one `psql --single-transaction`, so a failure leaves the version unchanged. A second `up` is a no-op.
- `down [N]` applies `.down.sql` for versions <= current, descending, N steps (default all); the version drops to the previous migration, and the row is deleted at 0.
- A file whose first line is `-- ems:no-transaction` (e.g. `CREATE INDEX CONCURRENTLY`) runs without a transaction; the row is set dirty before and clean after. If it fails the database stays dirty and must be repaired by hand.
- Go tests (`pgtest`) apply the files directly and then record the highest version in `schema_migrations`.

## Apply / roll back

Upgrading a site with a meter that counts in kWh, MWh or with a scale: read [Meters that do not count in Wh](../docs/runbooks/upgrading-the-software.md#meters-that-do-not-count-in-wh) first.

Password comes from `PGPASSWORD` (or the DSN); it is masked in script output.

```powershell
.\scripts\apply-migrations.ps1 -Dsn postgres://ems@localhost:5432/ems_dev -Direction up
.\scripts\apply-migrations.ps1 -Dsn postgres://ems@localhost:5432/ems_dev -Direction down
```

```sh
scripts/apply-migrations.sh postgres://ems@localhost:5432/ems_dev up
scripts/apply-migrations.sh postgres://ems@localhost:5432/ems_dev down 1   # one step; omit for all
```

PowerShell: add `-Steps N` to limit (0 or omitted = all). Down leaves the timescaledb extension installed.

## After a bulk device import

Run `ANALYZE tag;` (and `ANALYZE device;`) after a bulk device or tag import. Autovacuum analyzes a table only after its
next naptime, and until then the planner has no statistics for `tag`: the rule preview (`POST /alarms/rules/preview`)
and other history reads can pick a plan that runs past their statement limit and answer 503.

## Quality codes

0 good, 2 comm_fail, 3 bad_value, 4 config_error. 1 (stale) is cache-only and never stored.

## SQL Server (`db/mssql`)

**Frozen at version 15 (OD-09, 2026-12-14).** `mssql/migrations/0015_app_reports` is the last SQL Server migration. New features are PostgreSQL only: add a `db/migrations` file and a `Pg*` repository, and do not add a `db/mssql/migrations` file or an `Mssql*` repository. The existing SQL Server files, repositories and CI jobs (`mssql-ci`, `app-mssql`) stay and keep running so they do not rot; they are not extended. A new method on an existing repository gets a `Mssql*` stub that throws "not available on SQL Server" (`async newMethod(): Promise<never> { throw new Error('not available on SQL Server'); }`), and its new contract cases skip the mssql engine (`describe.each(engines)` specs: `if (name === 'mssql') return;`). The parity tests (`TestSchemaParity`, `TestAppSchemaParity`) only require that every SQL Server table and column still exists in PostgreSQL; PostgreSQL may have more. SQL Server work restarts only when a client pays for it, and then the missing migrations are written in one batch.

Canonical SQL Server schema for the hybrid / option 3 plan; contract: [../docs/db-contract.md](../docs/db-contract.md).

- `mssql/migrations/NNNN_name.up.sql` / `.down.sql` - T-SQL scripts split on `GO` lines (0001 meta, 0002 time series, 0003 aggregates and energy, 0004 views and `rpt`, 0005 `ops` and roles). One transaction per file unless the first line is `-- ems:no-transaction`.
- `mssql/scripts/bootstrap.sql` - run once by an admin: creates the database, enables RCSI and snapshot isolation, recovery SIMPLE, logins `ems_sync` / `ems_report` (passwords are sqlcmd variables).
- `mssql/scripts/apply-migrations.ps1` - sqlcmd applier (`-Dsn sqlserver://...?database=NAME -Direction up|down [-Steps N]`).
- Go applier: `edge/collector/internal/mssql/migrate`. Both keep golang-migrate's `dbo.schema_migrations(version bigint PK, dirty bit)`, so `migrate -database sqlserver://... version` works (golang-migrate cannot run `GO` batches itself).
- Tests need a server: set `EMS_TEST_MSSQL_DSN` (see `internal/testutil/mstest`); CI: `.github/workflows/mssql-ci.yml`.
