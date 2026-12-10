# Upgrading the software at a site

## Symptom

You need to put a new version of the EMS on a site PC (collector, database changes, API and web). This is a planned job, not a fault.

## Checks

Before you start:

1. Get the exact build to install from the developer (a version or commit) and ask whether it includes database migrations. Migrations need the owner's approval first.
2. Note what runs today: `collector.exe version`, and the API version in `Invoke-RestMethod http://127.0.0.1:<api-port>/health` (field `version`). Write them down for rollback.
3. Take a fresh database backup and confirm it exists (see [restoring-from-backup.md](restoring-from-backup.md) and [../backup-restore.md](../backup-restore.md)):

   ```powershell
   .\db\scripts\backup.ps1 -Dsn postgres://<db-user>@127.0.0.1:5432/<database-name> -Dir D:\Backups\ems -Keep 14 -PasswordFile <password-file>
   ```

4. Pick a quiet time. Tell the users.
5. Keep a copy of the old `collector.exe` and of `site.yaml`.

## Fix

Collector (admin PowerShell, paths as in the dev layout; adjust to the site):

```powershell
Copy-Item C:\ProgramData\QtecEMS\bin\collector.exe C:\ProgramData\QtecEMS\bin\collector.exe.old
C:\ProgramData\QtecEMS\bin\collector.exe stop -config C:\ProgramData\QtecEMS\config\site.yaml
Copy-Item <new-build>\collector-windows-amd64.exe C:\ProgramData\QtecEMS\bin\collector.exe -Force
Copy-Item <new-build>\templates\*.yaml C:\ProgramData\QtecEMS\templates\ -Force
C:\ProgramData\QtecEMS\bin\collector.exe validate -config C:\ProgramData\QtecEMS\config\site.yaml
C:\ProgramData\QtecEMS\bin\collector.exe start -config C:\ProgramData\QtecEMS\config\site.yaml
Invoke-RestMethod http://127.0.0.1:9108/healthz
```

Do not start if `validate` says `INVALID`. Build commands for the collector are in `edge/collector/scripts/build.ps1`.

Database migrations (only when the new build has them and the owner approved). Stop the API first. The API never migrates by itself:

```powershell
.\db\scripts\apply-migrations.ps1 -Dsn postgres://<db-user>@127.0.0.1:5432/<database-name> -Direction up
```

Set `PGPASSWORD` in the window first. A worked, checked example with a backup, a typed-name confirmation and a smoke check is `tools/demo/apply-demo-migrations.ps1` (see `tools/demo/README.md`).

API and web: build with `pnpm install` then `pnpm -r build`, then restart the API. How the API and web are installed and restarted as a service at a customer site is not stated in the repo - ask the developer.

Check after the upgrade: `healthz` is `ok`, `/health` on the API is `ok`, every meter is online, and a new reading appears within a minute.

Rollback: stop the collector, put back `collector.exe.old` and the old `site.yaml`, start it. If a migration was applied and must be undone, do not use `-Direction down` on your own (it can drop data); restore the backup instead.

## When to escalate

- `validate` fails, or a migration stops with an error. Do not retry; send the output.
- After the upgrade `healthz` stays `unhealthy` or meters stay offline for more than 10 minutes.
- You need a rollback that involves the database.
