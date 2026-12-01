# Phase 2a: admin-only setup of the dev PC (one script)

Everything that needs Administrator rights before the 8 h soak test is done by one script: `D:\Qtec-EMS\tools\dev-admin-setup.ps1`. It is idempotent: run it again at any time, steps that are already done are skipped.

After it succeeds, continue with `docs/soak-test-2a.md` (task T22). See "Then: the soak" at the end.

## What the script does

| Step | Action | Skipped when |
|---|---|---|
| `TimescaleDB` | Verifies the zip SHA256 (if the zip is present), stops `postgresql-x64-17`, copies the TimescaleDB DLLs to `...\PostgreSQL\17\lib` and the `.control` and `.sql` files to `...\share\extension` (identical files are not copied), backs up `postgresql.conf` to `postgresql.conf.bak-<timestamp>`, sets `shared_preload_libraries = 'timescaledb'` and `listen_addresses = 'localhost'`, starts the service, then checks with psql (`SHOW ...`) and checks that port 5432 listens only on 127.0.0.1 / ::1. | Files identical, conf already correct, running server already shows both settings. |
| `Migrations` | In `ems_dev`: `CREATE EXTENSION IF NOT EXISTS timescaledb` (as `ems`, falls back to `postgres`), grants `CREATE` on schema `public` to `ems` only if it lacks it, runs `db\scripts\apply-migrations.ps1 ... -Direction up`, verifies 3 hypertables (`sample`, `counter_reading`, `event`). | Table `site` already exists (it still verifies the hypertables). |
| `Firewall` | Disables (does not delete) the inbound rules named "PostgreSQL Server" (TCP + UDP, any port, Public). Prints them before and after. | Already disabled. |
| `TimeSync` | `w32tm /config /manualpeerlist:"time.windows.com,0x9 pool.ntp.org,0x9" /syncfromflags:manual /update`, restarts `w32time`, `w32tm /resync`, prints source, stratum, last sync, dispersion. | The peer list is already set (resync and status are still done). A failed resync is only a warning. |
| `ServiceSecret` | Creates `C:\ProgramData\QtecEMS\secrets\db-password.txt` with the `EMS_DB_PASSWORD` value (no newline); ACL: inheritance removed, SYSTEM read, Administrators full. The folder gets the same lock-down. | File content and ACL already correct. |
| `ServiceInstall` | Builds the collector with `edge\collector\scripts\build.ps1` if `dist\collector-windows-amd64.exe` is missing. Copies the exe to `C:\ProgramData\QtecEMS\bin\collector.exe`, the templates to `...\templates`, and writes `...\config\site.yaml` generated from the chosen config (`password_file` replaces `password_env`; absolute `templates_dir`, `buffer.path` = `...\data\buffer.db`, `logging.file` = `...\logs\collector.log`). Runs `collector validate`, `install`, `start`, waits 10 s, then `status`, `sc.exe qc`, `sc.exe qfailure` and `GET http://127.0.0.1:9108/healthz`. If the service exists it is stopped, updated and started again; it is reinstalled only if its registered command line differs. | Exe, templates and config unchanged and the service is running. |

Options:

- `-DryRun`: prints every action, changes nothing (read-only checks only). Works without elevation.
- `-Steps TimescaleDB,Migrations,...`: run only some steps (default: all, always in the order above).
- `-Simulator Emssim|ModbusSlave` (default `Emssim`): the service uses `site.emssim.yaml` (127.0.0.1:5020) or `site.dev.yaml` (127.0.0.1:502). To switch later: `... -Steps ServiceInstall -Simulator ModbusSlave`.

Secrets are read from `%USERPROFILE%\.qtech-ems\dev-db-secrets.txt` into variables only and are never printed. The script stops at the first error. A summary table at the end shows each step as `done`, `skipped (already)` or `FAILED` (`would change` in a dry run). The transcript is `C:\ProgramData\QtecEMS\logs\admin-setup-<timestamp>.log`.

## How to review it first

Skim `tools\dev-admin-setup.ps1` (about 600 lines). Every state change goes through the `Act` function, so searching for `Act ` lists all of them. The `Step-*` functions map 1:1 to the table above. Then run the dry run (below) and read its output.

## Run it

Open PowerShell as Administrator (Start, type "PowerShell", Run as administrator).

```powershell
Set-ExecutionPolicy -Scope Process Bypass
& D:\Qtec-EMS\tools\dev-admin-setup.ps1 -DryRun     # preview, nothing changes
& D:\Qtec-EMS\tools\dev-admin-setup.ps1             # the real run
```

The simulator does not need to be running yet: the service installs and runs without it (the collector reports communication failures until the simulator is up, and healthz may answer non-200; the script prints a warning, not an error). If you will use Modbus Slave instead of emssim, add `-Simulator ModbusSlave`.

Expected at the end: summary with no `FAILED`, `Running` service, healthz response printed.

## If a step fails

The script stops at the failing step; read the red `ERROR in step ...` line and the log file. Fix the cause and re-run the whole script (finished steps are skipped), or run only the failed step with `-Steps <name>`.

| Step | Typical cause | What to do |
|---|---|---|
| TimescaleDB | SHA256 mismatch | Do not install; re-download the zip. |
| TimescaleDB | PostgreSQL does not start after the conf change | `Get-Content "C:\Program Files\PostgreSQL\17\data\log\*" -Tail 50`; then restore the backup (see Undo) and start the service. Common cause: a DLL missing in `lib`. |
| TimescaleDB | psql auth failed | Check `POSTGRES_PASSWORD` in the secrets file. |
| Migrations | `could not access file "timescaledb"` | The TimescaleDB step did not complete or the service was not restarted: re-run `-Steps TimescaleDB`. |
| Migrations | permission denied | Re-run; the script grants schema rights. If it persists, check that `ems` is the owner or can connect to `ems_dev`. |
| TimeSync | resync warning | Network blocks UDP 123; the setting is still in place. Retry `w32tm /resync` later. |
| ServiceInstall | validate fails | Read the message (config/template path). The generated config is `C:\ProgramData\QtecEMS\config\site.yaml`. |
| ServiceInstall | service starts but stops again | `C:\ProgramData\QtecEMS\logs\collector.log` and Event Viewer, Windows Logs, Application. Most often the DB password or PostgreSQL not running. |
| ServiceInstall | healthz not reachable | Service not running or port 9108 taken. |

## Undo

- TimescaleDB / postgresql.conf: stop the service, copy the newest `C:\Program Files\PostgreSQL\17\data\postgresql.conf.bak-<timestamp>` over `postgresql.conf`, start the service. The copied TimescaleDB files are harmless when not preloaded. (Note: restoring the original also brings back the previous `listen_addresses`.)
- Migrations: `& D:\Qtec-EMS\db\scripts\apply-migrations.ps1 -Dsn postgres://ems@127.0.0.1:5432/ems_dev -Direction down` with `$env:PGPASSWORD` set for `ems` (this drops the schema tables and their data).
- Firewall: re-enable with `Get-NetFirewallRule -DisplayName 'PostgreSQL Server' | Enable-NetFirewallRule`.
- TimeSync: `w32tm /config /syncfromflags:domhier /update` and `Restart-Service w32time` (or set the peer you want with `/manualpeerlist`).
- ServiceSecret: `Remove-Item C:\ProgramData\QtecEMS\secrets\db-password.txt`.
- ServiceInstall: `C:\ProgramData\QtecEMS\bin\collector.exe stop -config C:\ProgramData\QtecEMS\config\site.yaml`, then `... uninstall -config ...`. Remove `C:\ProgramData\QtecEMS` if you want everything gone (it also holds the logs and the buffer).

## Then: the soak (T22)

Follow `docs/soak-test-2a.md`. Before T+0:

1. Start the simulator: emssim `D:\Qtec-EMS\edge\collector\dist\emssim-windows-amd64.exe -listen 127.0.0.1:5020 -units 10,11,12,13` in a console you leave open, or Modbus Slave on 127.0.0.1:502 (then the service must use `-Simulator ModbusSlave`).
2. Check `Invoke-RestMethod http://127.0.0.1:9108/healthz` and `C:\ProgramData\QtecEMS\logs\collector.log`.
3. The service now runs from `C:\ProgramData\QtecEMS\config\site.yaml` (not `site.dev.yaml` in the repo); use these paths where the soak procedure mentions the config, log and buffer.
4. emssim is not a service. After the planned reboot (T+2:30) start emssim again by hand (counters restart, so `counter_reset` events for each counter tag are expected and must be marked as explained). The collector service starts on its own after the reboot.
