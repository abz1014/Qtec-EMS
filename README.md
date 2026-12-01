# Q-Tech EMS

Energy management system. Phase 2a is the edge collector: it polls Modbus TCP
meters (Schneider PM5500 family), buffers readings locally in SQLite and writes
them to PostgreSQL/TimescaleDB. It is read-only toward the meters.

## Layout

```
db/                  SQL migrations and apply scripts
docs/                plans, setup guides, design notes
edge/collector/      Go module github.com/abz1014/Qtec-EMS/edge/collector (the collector service)
```

## Documentation

- Execution plan and design decisions: [docs/phase2a-plan.md](docs/phase2a-plan.md)
- Windows development setup: [docs/dev-setup-windows.md](docs/dev-setup-windows.md)
- Collector build and test: [edge/collector/README.md](edge/collector/README.md)
