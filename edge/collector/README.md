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

`scripts/build.*` cross-compiles (CGO disabled, version injected with
`-ldflags -X main.version=<git describe>`) into `dist/`:
`collector-windows-amd64.exe`, `collector-linux-amd64`, `collector-linux-arm64`
and the simulator `emssim-windows-amd64.exe`.

## Command line

```
collector <run|install|uninstall|start|stop|status|validate|version> [-config path]
```

| Command | Effect |
|---|---|
| `run` | Run in the foreground (Ctrl+C stops it cleanly). When started by the Windows service manager it runs as the service. |
| `install` / `uninstall` | Install or remove the Windows service `QtechEmsCollector` (admin). `install` first checks the config and stores `run -config <absolute path>` as the service command line. |
| `start` / `stop` / `status` | Control the installed service; `status` prints running, stopped or not installed. |
| `validate` | Load the config, print the poll plan (connections, devices, blocks with wire start/count/rate, tag counts, estimated requests per fast and slow cycle) and exit 0, or print `INVALID: ...` and exit 1. A non-loopback `health.listen` is rejected here. |
| `version` | Version, Go version, GOOS/GOARCH. |

Default `-config` is `config\site.yaml` next to the executable (never the working
directory: a Windows service starts in `System32`). Relative paths inside the
config (`buffer.path`, `templates_dir`, `logging.file`, `password_file`) resolve
against the config file's directory.

## Running locally (no admin needed)

```powershell
# 1. Simulator (or Modbus Slave, see docs/modbus-slave-setup.md)
.\dist\emssim-windows-amd64.exe            # 127.0.0.1:5020, units 10-13
# 2. Check the config and the poll plan
.\dist\collector-windows-amd64.exe validate -config config\site.emssim.yaml
# 3. Run it. EMS_DB_PASSWORD must be set for the database; without it (or
#    without a reachable database) the collector keeps running and buffers.
.\dist\collector-windows-amd64.exe run -config config\site.emssim.yaml
# 4. Inspect
Invoke-RestMethod http://127.0.0.1:9108/healthz
Invoke-RestMethod http://127.0.0.1:9108/live
```

`config\site.dev.yaml` targets Modbus Slave on 127.0.0.1:502; `config\site.emssim.yaml`
is identical but targets emssim on port 5020. For interactive runs the password
comes from the `EMS_DB_PASSWORD` environment variable (`database.password_env`).
The config never contains the password, and logs redact it.

## Installing as a Windows service (admin PowerShell)

1. Build and place the files, for example:

   ```powershell
   New-Item -ItemType Directory C:\QtecEMS\collector\config, C:\QtecEMS\collector\templates -Force
   Copy-Item dist\collector-windows-amd64.exe C:\QtecEMS\collector\collector.exe
   Copy-Item templates\*.yaml C:\QtecEMS\collector\templates\
   Copy-Item config\site.example.yaml C:\QtecEMS\collector\config\site.yaml   # then edit it
   ```

   Edit `site.yaml`: set `templates_dir: ../templates`, database host/user, your
   connections and devices, and `database.password_file` (next step).

2. Store the database password in a file only SYSTEM and Administrators can read
   (the service runs as LocalSystem; a Machine-scope environment variable would
   only reach it after a reboot, so the file is the supported approach):

   ```powershell
   $dir = 'C:\ProgramData\QtecEMS\secrets'
   New-Item -ItemType Directory $dir -Force | Out-Null
   # Type the password at the prompt; it is not echoed or kept in history.
   $sec = Read-Host 'DB password' -AsSecureString
   [System.Net.NetworkCredential]::new('', $sec).Password | Set-Content -NoNewline -Path "$dir\db-password.txt" -Encoding ascii
   icacls $dir /inheritance:r /grant:r 'SYSTEM:(OI)(CI)F' 'Administrators:(OI)(CI)F'
   icacls "$dir\db-password.txt" /inheritance:r /grant:r 'SYSTEM:R' 'Administrators:F'
   ```

   Then in `site.yaml`: `database: { password_file: C:\ProgramData\QtecEMS\secrets\db-password.txt }`.

3. Validate, install and start:

   ```powershell
   cd C:\QtecEMS\collector
   .\collector.exe validate
   .\collector.exe install          # records: collector.exe run -config <abs path>\config\site.yaml
   .\collector.exe start
   .\collector.exe status
   Invoke-RestMethod http://127.0.0.1:9108/healthz
   ```

   Stop and remove with `.\collector.exe stop` and `.\collector.exe uninstall`.

The service is named `QtechEmsCollector` ("Q-Tech EMS Collector"), start type
Automatic, and has no dependency on the PostgreSQL service: it must run and
buffer while the database is down. **Recovery** is configured by the installer:
on failure restart the service after 10 s; the failure counter resets after
24 h (86400 s). Check it with `sc.exe qfailure QtechEmsCollector` or on the
Recovery tab in `services.msc`. If the collector exits with an error it exits
non-zero, so the recovery action fires.

### Logs

- JSON lines, one object per line, in `logging.file` (default `logs/collector.log`
  next to the config; rotated by size with `max_size_mb` and `max_backups`).
  Example: `Get-Content C:\QtecEMS\collector\config\logs\collector.log -Tail 50 -Wait`.
- When run interactively the same lines also go to stdout.
- As a service, start and stop (and fatal start errors) are also written to the
  Windows Event Log: Event Viewer, Windows Logs, Application, source `QtechEmsCollector`.
- `/healthz`, `/live` and `/metrics` are available on `health.listen` (loopback only).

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
