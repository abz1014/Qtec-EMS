# Collector service won't start

## Symptom

The Windows service `QtechEmsCollector` ("Q-Tech EMS Collector") is stopped, keeps stopping, or `collector.exe start` gives an error. No new readings arrive.

## Checks

Paths use the layout made by `tools/dev-admin-setup.ps1`. Use the real folder of your site if different. Open PowerShell as Administrator.

1. Was an install or upgrade cut off or failed? Run `Get-Service QtechEmsApi, QtechEmsCollector | Select Name, Status, StartType` and `Test-Path C:\ProgramData\QtecEMS\previous\upgrade-in-progress.json`. If StartType is Manual, or the answer is True, do NOT start anything. Run `upgrade.ps1` (or `install.ps1`) of that release again: see [install.md](../ops/install.md), "If an install or upgrade fails" and "Interrupted upgrade".
2. Service state and failure recovery (it should restart itself 10 s after a failure):

   ```powershell
   Get-Service QtechEmsCollector
   sc.exe qfailure QtechEmsCollector
   ```

3. Check the config. `validate` prints the poll plan, or `INVALID: ...` with the reason. The plan is also printed when the database settings are bad (`CANNOT CONNECT SECURELY: ...`), so read the last lines. That is a database security or certificate problem and not why the service is stopped. **Unless step 1 told you not to start anything**, start it: it reads the meters and buffers. Then fix it ([../ops/collector-db-tls.md](../ops/collector-db-tls.md)).

   ```powershell
   C:\ProgramData\QtecEMS\bin\collector.exe validate -config C:\ProgramData\QtecEMS\config\site.yaml
   ```

   Common reasons: a wrong path (`templates_dir`), a meter template name that does not exist, an energy counter with no unit or an unknown unit (for example `KWH` or `GWh`), a `password:` key in the file (not allowed), `health.listen` not on loopback, a typing mistake in the YAML.
4. Read the log and the Windows Event Log (start errors are written there too):

   ```powershell
   Get-Content C:\ProgramData\QtecEMS\logs\collector.log -Tail 50
   Get-WinEvent -FilterHashtable @{LogName='Application'; ProviderName='QtechEmsCollector'} -MaxEvents 10 | Format-List TimeCreated, Message
   ```

5. Is port 9108 already used by another program?

   ```powershell
   Get-NetTCPConnection -LocalPort 9108 -ErrorAction SilentlyContinue
   ```

6. Can the service account read the database password file (`database.password_file`, normally `C:\ProgramData\QtecEMS\secrets\db-password.txt`)? Only SYSTEM and Administrators should have access. The collector still starts and buffers when the database is down, so a database problem alone should not stop it.

## Fix

- Fix the config error shown by `validate`, run `validate` again until it prints the poll plan, then:

  ```powershell
  C:\ProgramData\QtecEMS\bin\collector.exe start  -config C:\ProgramData\QtecEMS\config\site.yaml
  C:\ProgramData\QtecEMS\bin\collector.exe status -config C:\ProgramData\QtecEMS\config\site.yaml
  curl.exe -s http://127.0.0.1:9108/healthz
  ```

- Port in use: stop the other program, or ask the developer before changing `health.listen`.
- Service missing ("not installed"): `collector.exe install -config <full path to site.yaml>` (it validates first), then `start`.
- Never put the database password into `site.yaml`.

## When to escalate

- `validate` is OK, the port is free, and the service still stops. Send the last 50 lines of `collector.log` and the Event Log message.
- The service restarts over and over (a restart loop).
- The `.exe` itself will not run (missing file, blocked by antivirus).
