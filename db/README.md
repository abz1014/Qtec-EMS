# db

PostgreSQL + TimescaleDB schema for Q-Tech EMS.

## Layout

- `migrations/NNNN_name.up.sql` / `.down.sql` - schema migrations (no BEGIN/COMMIT inside; the applier wraps each file in a transaction).
- `scripts/apply-migrations.ps1` - Windows applier.
- `scripts/apply-migrations.sh` - Linux/CI applier.
- `scripts/dev-bootstrap.sql` - creates role `ems` and database `ems_dev` (already done on the dev PC; for other machines).

Migration tool undecided (golang-migrate or dbmate); files follow golang-migrate `NNNN_name.up/down.sql` naming; dbmate would need merging into one file with `-- migrate:up/down` markers.

## Apply / roll back

Password comes from `PGPASSWORD` (or the DSN); it is masked in script output.

```powershell
.\scripts\apply-migrations.ps1 -Dsn postgres://ems@localhost:5432/ems_dev -Direction up
.\scripts\apply-migrations.ps1 -Dsn postgres://ems@localhost:5432/ems_dev -Direction down
```

```sh
scripts/apply-migrations.sh postgres://ems@localhost:5432/ems_dev up
scripts/apply-migrations.sh postgres://ems@localhost:5432/ems_dev down
```

Up applies `*.up.sql` ascending; down applies `*.down.sql` descending. Each file runs with `psql -v ON_ERROR_STOP=1 --single-transaction`. Down leaves the timescaledb extension installed.

## Quality codes

0 good, 2 comm_fail, 3 bad_value, 4 config_error. 1 (stale) is cache-only and never stored.
