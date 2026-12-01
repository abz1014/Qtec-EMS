# db

PostgreSQL + TimescaleDB schema for Q-Tech EMS.

## Layout

- `migrations/NNNN_name.up.sql` / `.down.sql` - schema migrations (no BEGIN/COMMIT inside; the applier wraps each file in a transaction unless it starts with `-- ems:no-transaction`).
- `scripts/apply-migrations.ps1` - Windows applier.
- `scripts/apply-migrations.sh` - Linux/CI applier.
- `scripts/dev-bootstrap.sql` - creates role `ems` and database `ems_dev` (already done on the dev PC; for other machines).

## Decision (T26): golang-migrate format and state, applied by our scripts

Files use golang-migrate naming (`NNNN_name.up.sql` / `.down.sql`) and the state table is exactly golang-migrate's postgres one: `schema_migrations(version bigint PRIMARY KEY, dirty boolean NOT NULL)`, a single row. Our scripts (`apply-migrations.ps1` / `.sh`) do the applying, so the `migrate` CLI is not a runtime dependency, but it stays compatible (`migrate -path db/migrations -database <dsn> version` reads our state; CI checks this).

- `up [N]` creates the table if missing, refuses a dirty database, then applies each pending file (version > current) ascending. Each file and its version update run in one `psql --single-transaction`, so a failure leaves the version unchanged. A second `up` is a no-op.
- `down [N]` applies `.down.sql` for versions <= current, descending, N steps (default all); the version drops to the previous migration, and the row is deleted at 0.
- A file whose first line is `-- ems:no-transaction` (e.g. `CREATE INDEX CONCURRENTLY`) runs without a transaction; the row is set dirty before and clean after. If it fails the database stays dirty and must be repaired by hand.
- Go tests (`pgtest`) apply the files directly and then record the highest version in `schema_migrations`.

## Apply / roll back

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

## Quality codes

0 good, 2 comm_fail, 3 bad_value, 4 config_error. 1 (stale) is cache-only and never stored.
