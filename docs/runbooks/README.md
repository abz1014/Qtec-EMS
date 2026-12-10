# Site runbooks

Short fix-it pages for a site technician. Each page has four parts: Symptom, Checks, Fix, When to escalate. Commands are for Windows PowerShell (run as Administrator where they change a service). Paths use the layout of `tools/dev-admin-setup.ps1` (`C:\ProgramData\QtecEMS\...`); use your site's real folders if they differ. Placeholders like `<database-name>` and `<api-port>` must be replaced. Never write passwords into files or commands.

Key names in the repo: Windows service `QtechEmsCollector`; collector health `http://127.0.0.1:9108/healthz`; API health `http://127.0.0.1:<api-port>/health` (default port 3000); PostgreSQL service on the dev PC `postgresql-x64-17`; collector log `logs\collector.log`.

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

Related: [../backup-restore.md](../backup-restore.md), [../../edge/collector/README.md](../../edge/collector/README.md).
