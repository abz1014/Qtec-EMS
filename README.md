# Q-Tech EMS

Energy management system. The edge collector polls Modbus meters (Schneider PM5500 family) read-only over TCP,
RTU-over-TCP or a local serial port, buffers readings locally in SQLite and writes them to PostgreSQL/TimescaleDB.
The database keeps raw samples and counters, 1-minute analog aggregates, hourly and daily rollups and interval
energy per Pakistan local day. A read-only HTTP API serves history from that data.

## Layout

```
apps/api/            read-only NestJS/Fastify API (pnpm workspace package @qtech-ems/api)
db/                  SQL migrations 0001-0006, apply/backup/restore scripts
docs/                plans, design notes, setup guides
edge/collector/      Go module github.com/abz1014/Qtec-EMS/edge/collector (the collector service and the emssim simulator)
tools/               PowerShell scripts for the dev PC admin setup and the Phase 2a soak
```

## Documentation

- Phase 2a plan and design decisions: [docs/phase2a-plan.md](docs/phase2a-plan.md)
- Phase 3 design (aggregates, interval energy, query layer, backup, API): [docs/phase3-design.md](docs/phase3-design.md)
- Phase 3 exit criteria and evidence: [docs/phase3-exit.md](docs/phase3-exit.md)
- Database, migrations and scripts: [db/README.md](db/README.md)
- Backup and restore: [docs/backup-restore.md](docs/backup-restore.md)
- Collector build, test and service install: [edge/collector/README.md](edge/collector/README.md)
- API: [apps/api/README.md](apps/api/README.md) and its [openapi.yaml](apps/api/openapi.yaml)
- Windows development setup: [docs/dev-setup-windows.md](docs/dev-setup-windows.md)
- Soak test: [docs/soak-test-2a.md](docs/soak-test-2a.md), admin steps: [docs/admin-steps-2a.md](docs/admin-steps-2a.md)
- Morning handoff after the overnight Phase 3 work: [docs/MORNING-HANDOFF.md](docs/MORNING-HANDOFF.md)

## Build and test

```
cd edge/collector && go test ./...        # DB tests need EMS_TEST_DSN (TimescaleDB), otherwise they skip
pnpm install && pnpm -r lint && pnpm -r test && pnpm -r build   # API, Node >= 22
```

CI: `collector-ci`, `db-ci` (backup/restore verification) and `api-ci` in `.github/workflows/`.
