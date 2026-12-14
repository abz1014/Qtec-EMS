# One meter offline

## Symptom

One meter shows offline or "stale" in the EMS, or has a gap in its trend, while the other meters are fine.

## Checks

Paths below use the layout made by `tools/dev-admin-setup.ps1` (`C:\ProgramData\QtecEMS\...`). If your site uses another folder, use that one.

1. Ask the collector which meters it sees as online (run on the collector PC):

   ```powershell
   (Invoke-RestMethod http://127.0.0.1:9108/live).devices.PSObject.Properties |
     ForEach-Object { "{0}  online={1}" -f $_.Name, $_.Value.online }
   ```

2. Find the meter in the config. Note its `id`, `unit_id`, `connection` and the connection `host` and `port`:

   ```powershell
   Get-Content C:\ProgramData\QtecEMS\config\site.yaml
   ```

3. Check that the meter is not switched off in the config (`enabled: false` means it is deliberately not polled).
4. Look at the last log lines for that meter id (timeouts, Modbus exceptions, connection errors):

   ```powershell
   Select-String -Path C:\ProgramData\QtecEMS\logs\collector.log -Pattern '<meter-id>' | Select-Object -Last 20
   ```

5. Check the physical side: meter powered, display on, network or serial cable plugged in, gateway lights on. If the meter is behind a gateway, check the other meters on the same gateway (if they work, the gateway is fine).
6. Check the meter's own settings: Modbus address (must equal `unit_id`) and, for serial meters, baud rate and parity.

## Fix

- Wrong or changed unit id: correct `unit_id` in `site.yaml`, then validate and restart:

  ```powershell
  C:\ProgramData\QtecEMS\bin\collector.exe validate -config C:\ProgramData\QtecEMS\config\site.yaml
  C:\ProgramData\QtecEMS\bin\collector.exe stop    -config C:\ProgramData\QtecEMS\config\site.yaml
  C:\ProgramData\QtecEMS\bin\collector.exe start   -config C:\ProgramData\QtecEMS\config\site.yaml
  ```

  Do not restart the service if `validate` prints `INVALID`; fix the message first.
- Meter powered off, cable loose or gateway port stuck: fix the hardware or power-cycle the meter. The collector reconnects by itself; no restart is needed.
- Data from the offline period is not made up. The gap stays a gap.

## When to escalate

- The meter is powered, the cable is good, its address is right, and it is still offline after 15 minutes.
- Several meters on the same gateway are offline (see [all-meters-offline.md](all-meters-offline.md)).
- The log shows errors you do not understand. Send the last 50 lines of `collector.log` to the developer.
