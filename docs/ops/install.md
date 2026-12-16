# Installing and upgrading Q-Tech EMS on a Windows PC

Plan item D-1 (gap G4). First part: this page and the scripts in `tools/install/`. Status of each part is in the last section.

The installer puts the whole system on one Windows PC: the database objects, the **API service** (it also serves the web app), the **collector service**, the config files and their permissions. It repairs when run again, it upgrades with a backup and a way back for the program files, and it removes the services without touching data.

It does **not** install PostgreSQL, TimescaleDB or Node.js. They must be there first (it checks).

## What ends up where

Default install root `C:\ProgramData\QtecEMS` (the same folder `tools/dev-admin-setup.ps1` and the runbooks already use; change it with `-InstallRoot`).

| Folder | Content | Who can read it |
|---|---|---|
| `bin` | `collector.exe`, `apihost.exe`, `ems-cli.ps1` | everyone (read, run) |
| `api` | the API (`dist`, production `node_modules`) | everyone (read) |
| `web` | the built web app (the API serves it) | everyone (read) |
| `db` | `migrations` and `scripts` (backup, restore, apply-migrations) | everyone (read) |
| `templates` | meter templates | everyone (read) |
| `config` | `api.env` (API settings, no password), `site.yaml` (collector) | SYSTEM and Administrators only |
| `secrets` | `db-password.txt` (database password of the application login) | SYSTEM and Administrators only |
| `data` | collector buffer | SYSTEM and Administrators only |
| `logs` | `api.log`, `collector.log`, installer logs | SYSTEM and Administrators only |
| `previous` | the last program files before an upgrade (for the way back) | everyone (read) |

Windows services (both start at boot, restart 10 seconds after a failure, run as LocalSystem):

| Service | Program | Health address |
|---|---|---|
| `QtechEmsApi` ("Q-Tech EMS API") | `bin\apihost.exe` starts `node api\dist\main.js` | `http://127.0.0.1:3000/api/v1/health` (port = `-ApiPort`) |
| `QtechEmsCollector` | `bin\collector.exe` | `http://127.0.0.1:9108/healthz` |

### Who may touch the install folder

The install root is under `ProgramData`, where ordinary users can create folders. The services run as LocalSystem and start programs from it, so the installer never trusts a folder, or anything inside one, that it did not make. A path is trusted when its owner is SYSTEM or Administrators, nobody else has a write-type right on it, and it is not a junction or symbolic link (private folders: nobody else may read it either).

- A missing folder is created already locked (the ACL is part of the create call, and is checked again afterwards). The root and the program folders: SYSTEM and Administrators full, Users read-only. `config`, `secrets`, `data`, `logs`: SYSTEM and Administrators only.
- The root is locked again if its permissions are too open (this also drops entries added by hand).
- `config`, `secrets`, `data`, `logs`, `templates` keep their content. If anything inside is owned by another account, or is a link, the installer **refuses** and names the item. Otherwise the folder's permissions are replaced and the installer walks the folder top-down, item by item, and resets each one to inherit again, which drops extra entries on single files. The walk never follows a junction or link: it looks at every item again right before it changes it, and stops with an error if something has turned into a link since the scan.
- `bin`, `api`, `web`, `db`, `previous` come from the release anyway. If anything inside has a problem (a planted file, a link, an open entry), the folder is moved to `quarantine\<time>\<name>` and made again, locked and empty. The services are stopped first. The quarantine folder is yours to inspect and delete (the installer checks that folder itself, not what is in it).
- Anything else in the root that the installer does not know (for example a stray `node_modules` next to `api`) is moved to quarantine too, when someone else owns it, it is a link, or others can write to it. Harmless extra files are left alone.
- Some PCs make the creating user the owner of new files. The installer sets the owner of every file it writes (config, secret, logs, program files) to Administrators, so the next run does not refuse them.
- `upgrade.ps1` repairs nothing: if a folder is not as the installer left it, it stops with "run install.ps1" before it stops any service, and install.ps1 does the quarantine and the locking.
- The upgrade locks every new empty folder before it copies anything into it. A preview (`-WhatIf`) without elevation skips these checks and says so, because it cannot read the private folders.

If the installer refuses a folder, inspect it, then as Administrator remove it or take ownership of it, and run again. `-RepairAcl` locks the root and the data folders again even when nothing looks wrong.

Database passwords: the installer sets the role password with statement logging switched off for that session (this needs the PostgreSQL superuser as `-AdminUser`). `pg_stat_statements`, if enabled with `track_utility`, can still keep the text of a `CREATE ROLE` or `ALTER ROLE` statement: if you use it, reset the statistics after the install (`SELECT pg_stat_statements_reset();`).

### How the API service works

Node.js cannot be a Windows service by itself, so `apihost.exe` (a small program in this repo, `edge/collector/cmd/apihost`, built with libraries the collector already uses) is the service. It starts `node main.js` with the settings of `config\api.env`, adds the database password from `secrets\db-password.txt` in memory only, and writes everything the API prints to `logs\api.log` (rotates at 50 MB, keeps 5 files, like the collector log). To stop, it closes the standard input of the API; the API sees that and shuts down by itself (alarm engine finishes, database connections close). It waits up to 40 seconds (never less than 35) and only then ends the process. If the API process ends by itself, the service fails and Windows restarts it after 10 seconds.

`Stop-Service QtechEmsApi` waits for that. The command `sc.exe stop` returns at once and the service shows "stop pending" for up to 40 seconds: this is normal. If the PC itself shuts down, Windows may give services less time than that (a machine setting, `WaitToKillServiceTimeout`; the installer does not change it).

## Before you start

On the site PC:

1. Windows 10/11 or Server with PowerShell 5.1 or newer, and an Administrator account.
2. PostgreSQL 15 or newer (the repo targets 17) with TimescaleDB installed and `timescaledb` in `shared_preload_libraries` (see `tools/dev-admin-setup.ps1`, step TimescaleDB, for how the dev PC was set up). The PostgreSQL client tools (`psql`) must be present.
3. Node.js 22 or newer for all users.
4. The password of the PostgreSQL administrator (`postgres`), and a password you choose for the application login. Put each in a one-line text file in a private folder, or type them when asked (the typing is hidden). Delete the files afterwards.
5. A release folder. On a build PC with git, Go, Node.js 22 and pnpm:

   ```powershell
   Set-ExecutionPolicy -Scope Process Bypass    # only for this PowerShell window, if scripts are blocked
   .\tools\install\build-release.ps1 -OutDir D:\Releases\ems-<date>
   ```

   The same `Set-ExecutionPolicy -Scope Process Bypass` line may be needed in the Administrator PowerShell on the site PC before `install.ps1`. It changes nothing outside that window.

   Copy that folder to the site PC (USB or share). It contains `VERSION.json` and `SHA256SUMS`; the installer refuses a folder that is incomplete or changed.
6. For the collector: the finished `site.yaml` of this site (meters, templates). It must use the install folders: `templates_dir: C:\ProgramData\QtecEMS\templates`, `buffer.path: C:\ProgramData\QtecEMS\data\buffer.db`, `logging.file: C:\ProgramData\QtecEMS\logs\collector.log` and `database.password_file: C:\ProgramData\QtecEMS\secrets\db-password.txt` (the database `name` and `user` as in the installer command). See `edge/collector/config/site.example.yaml` in the release's `config` folder. Never put a password in it.

## Install

Open PowerShell **as Administrator** in the release folder.

1. Preview. Nothing is changed (`-WhatIf` still reads the PC and the database server, and asks for the PostgreSQL administrator password; it also checks the install folders, which is why a folder created by another account makes even the preview stop):

   ```powershell
   Set-ExecutionPolicy -Scope Process Bypass
   .\install\install.ps1 -DbName <database-name> -CollectorConfig C:\secure\site.yaml -WhatIf
   ```

2. Install:

   ```powershell
   .\install\install.ps1 -DbName <database-name> -CollectorConfig C:\secure\site.yaml `
       -AdminPasswordFile C:\secure\pgadmin.txt -DbPasswordFile C:\secure\emsapp.txt
   ```

   Leave out the two `-...PasswordFile` options to be asked. If the database already holds data (a repair, or another release over an existing install), add `-BackupDir <folder>`: the services are stopped and the D-2 backup is taken before anything changes (`-NoBackup` if you have your own checked backup). For a new release use `upgrade.ps1`. Other options: `-InstallRoot`, `-PgHost`, `-PgPort`, `-DbUser` (default `ems`), `-ApiPort` (default 3000), `-ApiSettings @{ KEY = 'value' }` (extra API settings, see below), `-NodePath`, `-SkipDatabase`, `-SkipServices`, `-NoStart`, `-RepairAcl`. `Get-Help .\install\install.ps1 -Full` lists them all.

   What it does, in order: checks the release and the PC (Node.js, psql, free API port) → creates the folders and locks them → checks PostgreSQL and TimescaleDB, creates the application login, the group role `ems_app_rw` (granted to the login) and the database, creates the `timescaledb` extension → stores the application password in `secrets\db-password.txt` → applies the migrations → copies the program files → writes `config\api.env` (only if it does not exist) and `config\site.yaml` → registers and starts the services → waits for both health addresses → prints a summary and the log file name (`logs\install-<time>.log`).

3. Create the first administrator (asks for the password, hidden):

   ```powershell
   C:\ProgramData\QtecEMS\bin\ems-cli.ps1 users add <name> --role admin
   ```

4. Open `http://127.0.0.1:3000/` on that PC and sign in.

### Check it by hand

```powershell
Get-Service QtechEmsApi, QtechEmsCollector
curl.exe -s http://127.0.0.1:3000/api/v1/health      # {"status":"ok","db":"up",...}
curl.exe -s http://127.0.0.1:9108/healthz            # ok
Get-Content C:\ProgramData\QtecEMS\logs\api.log -Tail 20
sc.exe qfailure QtechEmsApi                          # restart after 10 s
```

### Running it again (repair)

The same command can be run again at any time. It keeps what is right and fixes what differs: missing folders, permissions (`-RepairAcl` for all), changed program files, a service registered with another command line, a stopped service. `config\api.env` and the stored password are kept unless you pass a new `-DbPasswordFile`; to regenerate `api.env`, delete it and run again. If the collector config changed, pass `-CollectorConfig` again.

### API settings

`config\api.env` is plain `KEY=VALUE` lines. The installer writes `DATABASE_URL` (no password), `API_PORT` and `WEB_DIST`. Everything else is the API default: it listens on `127.0.0.1` only, sign-in required. To change something, edit the file as Administrator and restart: `Restart-Service QtechEmsApi`. The keys are in `apps/api/src/config.ts` (for example `API_HOST`, `API_ALLOW_REMOTE`, `TLS_CERT_FILE`, `TLS_KEY_FILE`, `TLS_OFFLOAD`, `TRUST_PROXY`, `LIVE_URL`). Opening the web app from other PCs needs `API_HOST`, `API_ALLOW_REMOTE=1` and TLS (or a TLS proxy): the installer does not do this for you.

### Nightly backup

The installer does not schedule the backup. After the install, run the D-2 task installer once (see [../backup-restore.md](../backup-restore.md)):

```powershell
C:\ProgramData\QtecEMS\db\scripts\install-nightly-backup.ps1 -Dsn postgres://<db-user>@127.0.0.1:5432/<database-name> `
    -Dir D:\Backups\ems -PasswordFile C:\ProgramData\QtecEMS\secrets\db-password.txt
```

## Upgrade

1. Copy the new release folder to the PC. Do not unpack it over the install folder.
2. Preview, then run, as Administrator (needs a folder for the pre-upgrade backup; the preview reads `config\api.env`, which only Administrators can read, so run it elevated for a full preview):

   ```powershell
   .\install\upgrade.ps1 -BackupDir D:\Backups\ems -WhatIf
   .\install\upgrade.ps1 -BackupDir D:\Backups\ems
   ```

   Steps: check the release and the install → stop the collector, then the API → back up the database (`db\scripts\backup.ps1`, the D-2 backup; the upgrade stops if the backup fails) → move the old `bin`, `api`, `web`, `db` to `previous\<time>` and copy the new ones in → apply new migrations → start the API, then the collector → check `/api/v1/health` and `/healthz`. The health address comes from `config\api.env` (`API_HOST`, `API_PORT`; `https` when `TLS_CERT_FILE` is set). If the upgrade fails before anything was replaced (for example the backup fails), the services that were running are started again. The collector keeps readings in its buffer while it is stopped. `config`, `secrets`, `data`, `logs` and your own templates are not touched. Only the two newest `previous` folders are kept (`-KeepPrevious`).
3. If a check fails, the script puts the old program files back and starts them. **The database is not rolled back**: a migration that already ran stays. If a release with migrations must be reversed, restore the backup taken in step 2 of the upgrade as in [../runbooks/restoring-from-backup.md](../runbooks/restoring-from-backup.md), with the developer's agreement. Read [../runbooks/upgrading-the-software.md](../runbooks/upgrading-the-software.md) before a release that has migrations (the owner approves those first).

## Uninstall

```powershell
.\install\uninstall.ps1 -WhatIf
.\install\uninstall.ps1                       # removes only the two services; every file and the database stay
.\install\uninstall.ps1 -RemoveProgramFiles   # also bin, api, web, db, previous
.\install\uninstall.ps1 -RemoveData -ConfirmRemoveData C:\ProgramData\QtecEMS   # also config, secrets, buffer, templates, logs
```

The database and the nightly backup task are never removed by the script. To remove the task: `Unregister-ScheduledTask -TaskName QtecEMS-DB-Backup -Confirm:$false`. To drop the database, use `psql` as the PostgreSQL administrator, only after you are sure you have a backup.

## When something fails

| Message | Meaning and fix |
|---|---|
| `node.exe (Node.js 22 or newer) not found` | Install Node.js 22 LTS for all users, or pass `-NodePath`. |
| `TimescaleDB extension is not installed` / `not in shared_preload_libraries` | Install or enable TimescaleDB for your PostgreSQL version; the installer does not do it. |
| `TCP port ... is already used` | Another program uses the API port; pass another `-ApiPort`. |
| `release folder is incomplete or changed` | The copy is damaged. Copy the release again. |
| `apihost validate failed` | The message names the file or setting. Fix `config\api.env` (no password inside, `DATABASE_URL` required). |
| API does not become healthy | `Get-Content ...\logs\api.log -Tail 50`, and the Windows Event Log (source `QtechEmsApi`). The health answer is 503 when the database is down. See [../runbooks/database-down.md](../runbooks/database-down.md). |
| Collector problems | [../runbooks/collector-wont-start.md](../runbooks/collector-wont-start.md). |

## What this first part does not do

See the pull request for the list of what waits for the owner and what is left for the next part. In short: no IIS, no TLS certificate or remote access set-up, no custom service account, no installing of PostgreSQL, TimescaleDB or Node.js, no database rollback, and the service wrapper has been tested in the foreground and by unit tests but not yet as a registered Windows service. Open questions for the owner (one login or separate logins for migrations, API and collector; default retention numbers; install refusing a different release) are listed in the pull request.
