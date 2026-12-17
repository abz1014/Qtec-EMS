# Backup plan

Plain rule: a backup on the same disk as the database is not a backup. Every night the database is saved, and the copy is also put on a second disk or a network drive. A restore is tried once before the pilot.

Status: the tools were delivered in D-2 (see [../backup-restore.md](../backup-restore.md) for the full commands). The targets and the places below are **Proposed (awaiting owner/engineer confirmation)** where marked.

## 1. What is backed up

The backup tool (`db/scripts/backup.ps1`, or `backup.sh` on Linux) saves the whole EMS database in one file (`pg_dump`, with a `.sha256` checksum file next to it):

- all meter readings, energy and rollups;
- the application data: users, hierarchy, tariff and other settings, report templates and runs, alarms, audit log.

Not in the database backup (copy these by hand at commissioning and after each change): the files in `C:\ProgramData\QtecEMS\config` (`api.env`, `site.yaml`), the database password file in `C:\ProgramData\QtecEMS\secrets` (`db-password.txt`), the meter templates in `C:\ProgramData\QtecEMS\templates`, and any TLS certificate files. The backup scripts are in `C:\ProgramData\QtecEMS\db\scripts` (see [../ops/install.md](../ops/install.md)). Keep the copies of the password file and `api.env` in a restricted place. `[FILL IN: folder where these are copied]`. Never copy passwords into the public repository.

## 2. Schedule

- A Windows scheduled task, installed by `db/scripts/install-nightly-backup.ps1` (run in an elevated PowerShell, from a permanent folder). Defaults: task name `QtecEMS-DB-Backup`, daily at 02:00, keeps 14 dumps.
- Proposed (awaiting owner/engineer confirmation): one backup per night, so the most data that can be lost is 24 hours (RPO), and the time to be running again from a backup is 4 hours (RTO target). These are the proposals in [../backup-restore.md](../backup-restore.md).
- Proposed (awaiting owner/engineer confirmation): if the newest copy is older than 36 hours, treat the nightly job as failed.

| Item | Value |
|---|---|
| Backup time | `[FILL IN: default 02:00]` |
| Account that runs the task | `[FILL IN]` |

The task runs as SYSTEM by default. SYSTEM usually cannot write to a NAS share, so for a network second copy use `-RunAs <account>` (`db/scripts/install-nightly-backup.ps1`); Windows asks for that account's password, and the script never sees it. Which service account sites should use is an open question for the owner.
| Folder for the local copy | `[FILL IN]` |

## 3. Where the copies go

- Local copy: a folder on the EMS PC (`-Dir`).
- **Second copy off the database disk:** a second disk or a NAS share (`-CopyTo`). The tool checks the copy by checksum. If the second location is missing or the copy fails, the task result is 3 and the local backup is kept. The tool warns if the second location is on the same disk.
- The second location must exist before the first run. The tool never creates it.
- Several servers on one NAS: use one folder per server (open question for the owner, see backup-restore.md).
- Backups hold all data in clear text: restrict who can read both locations.

| Item | Value |
|---|---|
| Second copy location (disk or NAS path) | `[FILL IN]` |
| Account with write access to it | `[FILL IN]` |
| Who can read the backups | `[FILL IN]` |

## 4. Weekly check (2 minutes)

- Run `schtasks /Query /TN "QtecEMS-DB-Backup" /V /FO LIST`. Last Result must be 0 (3 means the second copy failed).
- Look at the second location: the newest dump is younger than 36 hours and has its `.sha256` file.
- Who checks: `[FILL IN]`. Where it is written down: `[FILL IN]`.

## 5. Restore drill

Do it once before the pilot, and again after any big change to the install. Use a **new database name**; never restore over the live database in a drill. Commands are in [../backup-restore.md](../backup-restore.md) and [../runbooks/restoring-from-backup.md](../runbooks/restoring-from-backup.md).

1. Pick the newest dump from the **second** location (this proves the second copy works).
2. Restore it into a new database, for example `ems_restore_test` (`db/scripts/restore.ps1`). The tool checks the checksum first.
3. Run the restore check (`db/scripts/restore-facts.sql`): counts and hashes must match, including the application tables.
4. Write down the time the restore took (the `done in N s` line) and the dump size.
5. Open the restored copy with a test API (not the live one) if the site wants a visual check: users, hierarchy and tariff are there.
6. Drop the test database.
7. Record: date, who, dump used, time taken, result. `[FILL IN: drill log location]`.

Never run a drill against the live database, and never point the collector at the test database.

## 6. Retention

- Default: the newest 14 dumps are kept, in the local folder and in the second location (`-Keep 14`). With a nightly job that is about two weeks of history.
- Proposed (awaiting owner/engineer confirmation): keep 14 as the default. A longer or monthly archive is not decided. `[FILL IN: site retention if different]`.
- Old readings inside the database are kept by the database's own retention rules; that is separate from backup retention.

## 7. If a restore is needed for real

Follow [../runbooks/restoring-from-backup.md](../runbooks/restoring-from-backup.md). Call: `[FILL IN: Q-Tech support contact]`.
