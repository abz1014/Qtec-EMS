# Edge collector

Go service that polls Modbus TCP meters read-only, keeps readings in a local
SQLite buffer and writes them to PostgreSQL/TimescaleDB. Module path:
`qtech-ems/edge/collector`. See [../../docs/phase2a-plan.md](../../docs/phase2a-plan.md).

## Build and test

```
go build ./...
go vet ./...
go test ./...
scripts/build.ps1        # Windows; or scripts/build.sh on Linux/macOS
```

`scripts/build.*` cross-compiles (CGO disabled) to `dist/collector-{os}-{arch}[.exe]`
for windows/amd64, linux/amd64 and linux/arm64. It exits cleanly with a message
until `cmd/collector` exists.

Dependencies are pinned in `go.mod`; `internal/deps/tools.go` keeps those not yet
imported by production code from being pruned by `go mod tidy`.

## Dependencies

| Module | Version | Licence |
|---|---|---|
| github.com/simonvetter/modbus | v1.6.4 | MIT |
| github.com/jackc/pgx/v5 | v5.13.0 | MIT |
| modernc.org/sqlite | v1.64.0 | BSD-3-Clause |
| gopkg.in/yaml.v3 | v3.0.1 | MIT and Apache-2.0 |
| github.com/kardianos/service | v1.3.0 | zlib-style |
| github.com/prometheus/client_golang | v1.25.0 | Apache-2.0 |
| github.com/stretchr/testify | v1.12.1 | MIT |
| github.com/google/uuid | v1.6.0 | BSD-3-Clause |
| gopkg.in/natefinch/lumberjack.v2 | v2.2.1 | MIT |

Licences were read from each module's LICENSE file in the Go module cache.
