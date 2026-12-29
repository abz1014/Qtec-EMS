# Database down

## Symptom

The web pages show errors or no data. The API `/api/v1/health` says `"status":"degraded"` with `"db":"down"` (HTTP 503). The collector `healthz` shows `"db": false`.

## Checks

1. Is the PostgreSQL service running? The name used on the dev/validation PC is `postgresql-x64-17` (PostgreSQL 17, port 5432). A site may use another name, so check with `Get-Service *postgres*`.

   ```powershell
   Get-Service postgresql-x64-17
   ```

2. Does it answer? (set the password first with `$env:PGPASSWORD = Read-Host 'DB password'`, and run `Remove-Item Env:PGPASSWORD` afterwards; never type it on the command line)

   If `PGHOSTADDR` or `PGSERVICE` is set on this PC, a `psql` command typed by hand goes to another server than the one in it: clear both first, in the same window, with `$env:PGHOSTADDR = $null; $env:PGSERVICE = $null` (see [restore-ownership.md](../ops/restore-ownership.md)).

   ```powershell
   & 'C:\Program Files\PostgreSQL\17\bin\psql.exe' -h 127.0.0.1 -p 5432 -U ems -d <database-name> -c 'select now()'
   ```

3. Is the disk full? That stops PostgreSQL. See [disk-full.md](disk-full.md).
4. Read the PostgreSQL log for the reason:

   ```powershell
   Get-ChildItem 'C:\Program Files\PostgreSQL\17\data\log' | Sort-Object LastWriteTime | Select-Object -Last 1 | Get-Content -Tail 50
   ```

5. A certificate problem (database on another PC)? Look in the collector log for `DATABASE CERTIFICATE OR SECURE CONNECTION PROBLEM`; the reason is on the same line:

   ```powershell
   Select-String -Path C:\ProgramData\QtecEMS\logs\collector.log -Pattern 'DATABASE CERTIFICATE OR SECURE CONNECTION' | Select-Object -Last 3
   ```

   The database itself can be fine. Fix the certificate or the setting as in [../ops/collector-db-tls.md](../ops/collector-db-tls.md). A new or replaced certificate file is picked up without a restart; a change to `site.yaml` needs a restart. The readings are in the buffer meanwhile.

6. A meter that counts in kWh or MWh shows `config_error` (no value) for its energy counter in the live values while the database cannot be reached after a collector start. The readings are still buffered, and it goes away by itself when the database answers.

7. Check the collector keeps working: `curl.exe -s http://127.0.0.1:9108/healthz` should still show `scheduler: true` and `buffer: true`. The collector keeps readings in a local file (`buffer.db`) while the database is down and sends them when it returns.

## Fix

- Service stopped: `Start-Service postgresql-x64-17` (admin PowerShell), then check the API again:

  ```powershell
  curl.exe -s http://127.0.0.1:<api-port>/api/v1/health
  ```

- Do not restart or delete anything in the collector. It reconnects and sends the buffered rows by itself (retry every 10 s by default).
- Do not restart the API service (`QtechEmsApi`) or the PC while the database is down: alarms waiting to be stored can be lost. Start the database first. The API reconnects by itself, and the waiting alarms appear over some minutes.
- If PostgreSQL will not start because of a settings change (for example `postgresql.conf`): copy the newest saved `postgresql.conf.bak-<timestamp>` in the PostgreSQL data folder over `postgresql.conf`, then start the service. If there is no saved copy, ask the developer.
- If data is damaged or lost, go to [restoring-from-backup.md](restoring-from-backup.md). Do not do that on your own without the developer.

## When to escalate

- PostgreSQL will not start, or starts and stops again.
- The log mentions corruption, `could not access file "timescaledb"`, or a disk error.
- The database was down for many hours (the buffer may have dropped old rows).
