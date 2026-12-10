# All meters offline

## Symptom

Every meter shows offline or stale, and live values and trends have stopped.

## Checks

1. Is the collector service running?

   ```powershell
   C:\ProgramData\QtecEMS\bin\collector.exe status -config C:\ProgramData\QtecEMS\config\site.yaml
   Get-Service QtechEmsCollector
   ```

   If it is stopped, go to [collector-wont-start.md](collector-wont-start.md).
2. Ask the collector how it is doing. `status` is `ok` or `unhealthy`; `scheduler` is the polling loop, `db` is the database, `buffer` is the local backup file:

   ```powershell
   Invoke-RestMethod http://127.0.0.1:9108/healthz
   ```

3. If `scheduler` is true but all meters are offline, the problem is the network or the gateway, not the software. From the collector PC, test the meter or gateway address and port from `site.yaml`:

   ```powershell
   Test-NetConnection <meter-or-gateway-ip> -Port 502
   ```

4. If `db` is false, readings are still being collected and kept in the local buffer, but the EMS screens will not update. See [database-down.md](database-down.md).
5. Check the API: `Invoke-RestMethod http://127.0.0.1:<api-port>/health` (default port 3000, set by `API_PORT`). If the collector is healthy but the web screens show offline, the API may be down or cannot reach the database.
6. Look for the cause in the log (connection refused, timeouts, "watchdog"):

   ```powershell
   Get-Content C:\ProgramData\QtecEMS\logs\collector.log -Tail 50
   ```

## Fix

- Collector stopped: start it with `Start-Service QtechEmsCollector` (admin PowerShell).
- Network problem: check the switch, the gateway power and the cable. If the PC's IP address changed, fix it. If the gateway's IP changed, edit `host` in `site.yaml`, run `collector.exe validate`, then restart the service.
- Collector healthy and gateway reachable, but meters still offline: restart the service once (`Restart-Service QtechEmsCollector`).
- Restarting the API: how the API is run as a service at a site is not stated in the repo - ask the developer.

## When to escalate

- The network is fine, the service is running and `healthz` is `ok`, but all meters stay offline.
- `healthz` says `unhealthy` and a restart does not fix it. Send the last 50 lines of `collector.log`.
- Offline for more than a few hours: the local buffer is limited (default 2048 MB) and drops the oldest rows when full.
