# Windows dev PC setup (Phase 2a, task T0)

## 1. Installed toolchain

| Tool | Version | How installed |
|------|---------|---------------|
| Go | 1.27.4 windows/amd64 | `winget install --id GoLang.Go -e` (MSI) |
| Git | 2.47.0.windows.1 | Already present |

Note: on this PC plain `winget` resolves to an empty file in `C:\WINDOWS\system32`. Use the full path
`& "$env:LOCALAPPDATA\Microsoft\WindowsApps\winget.exe" ...` (v1.29.380). Open a new shell after installs so PATH refreshes.

The repo `D:\Qtec-EMS` was initialised with `git init -b main` (no commits; `user.name`/`user.email` not set).

## 2. Time sync

Status found (non-admin query): source `time.windows.com,0x9`, stratum 5, last successful sync 2026-12-01 19:14:36, poll interval 1024 s,
root dispersion about 8.25 s (large; consider a tighter config). `w32tm /query /source` returned "Access is denied" without admin.

Recommended, **user-run in an elevated PowerShell**:

```powershell
w32tm /config /manualpeerlist:"time.windows.com,0x9 pool.ntp.org,0x9" /syncfromflags:manual /update
w32tm /resync
w32tm /query /status
```

## 3. PostgreSQL 17

Installed unattended with the EDB installer via winget (elevated PowerShell). Replace the `<generated>` placeholders; real values live only in the secrets file (section 6).

```powershell
& "$env:LOCALAPPDATA\Microsoft\WindowsApps\winget.exe" install --id PostgreSQL.PostgreSQL.17 -e --accept-source-agreements --accept-package-agreements `
  --override "--mode unattended --unattendedmodeui none --superpassword <generated-postgres-password> --serverport 5432 --servicename postgresql-x64-17 --enable-components server,commandlinetools --disable-components pgAdmin,stackbuilder"
```

- Version: PostgreSQL 17.12 (winget `PostgreSQL.PostgreSQL.17`, package 17.12-2). Service `postgresql-x64-17`, Automatic, port 5432.
- Data directory: `C:\Program Files\PostgreSQL\17\data`. `listen_addresses` set to `'localhost'` on 2026-12-01 (was `*`, the EDB default; backup `postgresql.conf.bak-qtech-listen`), so the server is not reachable from the network.
- On 2026-12-01 an old data directory from a 2025 PostgreSQL 17.6 install (superuser password unknown) was found at that path. It was deleted on the user's explicit instruction ("delete the old EMS data. Delete it from this pc"), after PostgreSQL was uninstalled, and a fresh cluster was initialised by the reinstall.
- `psql` is at `C:\Program Files\PostgreSQL\17\bin\psql.exe`; add that folder to PATH if wanted.

## 4. TimescaleDB 2.32.1

Official Windows build for PG17 from release 2.32.1 (2026-11-19). Requires PostgreSQL 17.12 or newer.

- Asset: `timescaledb-postgresql-17-windows-amd64.zip`
- URL: https://github.com/timescale/timescaledb/releases/download/2.32.1/timescaledb-postgresql-17-windows-amd64.zip
- SHA256: `CDCDD788F80FAC9E47AE79170B1EA244743B4456D53450CCD441E8236C382E67`

Manual install used (elevated PowerShell; `setup.exe` and `timescaledb-tune` were not used):

1. Extract the zip to a new empty folder and verify the SHA256.
2. `Stop-Service postgresql-x64-17`
3. Copy `timescaledb*.dll` to `C:\Program Files\PostgreSQL\17\lib\`.
4. Copy `timescaledb.control` and `timescaledb--*.sql` to `C:\Program Files\PostgreSQL\17\share\extension\`.
5. In `C:\Program Files\PostgreSQL\17\data\postgresql.conf` set `shared_preload_libraries = 'timescaledb'` (backup kept as `postgresql.conf.bak-qtech`).
6. `Start-Service postgresql-x64-17`

## 5. Database bootstrap

Run as `postgres` (password from the secrets file via `$env:PGPASSWORD`; clear it afterwards):

```sql
CREATE ROLE ems LOGIN PASSWORD '<generated-ems-password>';
CREATE DATABASE ems_dev OWNER ems;
\c ems_dev
CREATE EXTENSION IF NOT EXISTS timescaledb;
SELECT extversion FROM pg_extension WHERE extname='timescaledb';   -- 2.32.1
```

Verified as `ems`: `psql -h localhost -U ems -d ems_dev`, extension 2.32.1, and a hypertable smoke test (`create_hypertable('t', by_range('time'))`, then drop) succeeded.

## 6. Secrets and EMS_DB_PASSWORD

Generated dev passwords are stored in `%USERPROFILE%\.qtech-ems\dev-db-secrets.txt` (ACL restricted, outside the repo; never commit or paste it). The user env var `EMS_DB_PASSWORD` holds the `ems` role password:

```powershell
[Environment]::SetEnvironmentVariable('EMS_DB_PASSWORD', '<generated-ems-password>', 'User')
```

Open a new shell afterwards. Later, for the Windows service, set it at `'Machine'` scope (elevated).

## 7. Version table

| Component | Version |
|-----------|---------|
| Go | 1.27.4 |
| Git | 2.47.0.windows.1 |
| PostgreSQL | 17.12 (winget `PostgreSQL.PostgreSQL.17`, 17.12-2) |
| TimescaleDB | 2.32.1 |
| CI image tag | `timescale/timescaledb:2.32.1-pg17` (tag verified on Docker Hub) |
