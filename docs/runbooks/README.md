# Site runbooks

Short fix-it pages for a site technician. Each page has four parts: Symptom, Checks, Fix, When to escalate. Commands are for Windows PowerShell (run as Administrator where they change a service). Paths use the layout of `tools/dev-admin-setup.ps1` (`C:\ProgramData\QtecEMS\...`); use your site's real folders if they differ. Placeholders like `<database-name>` and `<api-port>` must be replaced. 

Passwords: never put a password in `site.yaml`, in a script, or on a command line. Prefer `-PasswordFile <file>` (supported by `backup.ps1` and `restore.ps1`) with a file that only SYSTEM and Administrators can read (lock it with `icacls`). If a tool needs `PGPASSWORD`, type it with `$env:PGPASSWORD = Read-Host 'DB password'` and remove it afterwards with `Remove-Item Env:PGPASSWORD`. `Read-Host` shows what you type, which is acceptable at a site console; never paste the password into a shell history or a chat.

Health checks: both health addresses answer HTTP 503 when the service is unhealthy or degraded. Windows PowerShell 5.1 `Invoke-RestMethod` then throws an error and hides the answer, so these pages use `curl.exe -s <url>`, which prints the body even on 503. If you use another tool and get an error that contains 503, treat it as unhealthy or degraded.

Key names in the repo: Windows service `QtechEmsCollector`; collector health `http://127.0.0.1:9108/healthz`; API health `http://127.0.0.1:<api-port>/api/v1/health` (default port 3000); PostgreSQL service on the dev PC `postgresql-x64-17`; collector log `logs\collector.log`.

| Problem | Page |
|---|---|
| One meter shows offline | [one-meter-offline.md](one-meter-offline.md) |
| All meters offline | [all-meters-offline.md](all-meters-offline.md) |
| Database down | [database-down.md](database-down.md) |
| Disk full | [disk-full.md](disk-full.md) |
| Collector service will not start | [collector-wont-start.md](collector-wont-start.md) |
| Numbers look wrong | [numbers-look-wrong.md](numbers-look-wrong.md) |
| Upgrading the software at a site | [upgrading-the-software.md](upgrading-the-software.md) |
| Restoring from backup | [restoring-from-backup.md](restoring-from-backup.md) |

Related: [../backup-restore.md](../backup-restore.md), the collector notes (`edge/collector/README.md` in the repository).
