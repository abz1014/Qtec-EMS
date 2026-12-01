# Edge collector

Go service that polls Modbus TCP meters read-only, keeps readings in a local
SQLite buffer and writes them to PostgreSQL/TimescaleDB. Module path:
`github.com/abz1014/Qtec-EMS/edge/collector`. See [../../docs/phase2a-plan.md](../../docs/phase2a-plan.md).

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

### Third-party code bundled by modernc.org/sqlite

`modernc.org/sqlite` is itself BSD-3-Clause, but the driver bundles other
third-party code, listed in the module's `LICENSE-3RD-PARTY.md` (for example the
SQLite C library, transpiled to Go, which is in the public domain, and
`sqlite-vec`, MIT, which this project does not import). It also pulls
`modernc.org/libc`, `modernc.org/mathutil` and `modernc.org/memory`, all
BSD-3-Clause (verified from the Go module cache: libc v1.80.1, mathutil v1.7.1,
memory v1.12.1); libc in turn carries notices for musl libc and others. When
redistributing a collector binary, ship these notices with it. These modules are
indirect dependencies, so they appear in `go.mod` but not in the table above.
