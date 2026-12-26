# Installing and upgrading Q-Tech EMS on a Windows PC

Plan item D-1 (gap G4), extended by plan item F-14 (part 1: random database password, no silent password change, bundled Node.js, release version, weather off, one version per install; part 2: nightly backup, services after a failure, pinned Node.js, tagged builds only, password rules). Scripts: `tools/install/`. Status of each part is in the last section.

The installer puts the whole system on one Windows PC: the database objects, the **API service** (it also serves the web app), the **collector service**, the config files and their permissions. It repairs when run again, it upgrades with a backup and a way back for the program files, and it removes the services without touching data.

It does **not** install PostgreSQL or TimescaleDB. They must be there first (it checks). Node.js comes inside the release (see "Bundled Node.js").

## What ends up where

Default install root `C:\ProgramData\QtecEMS` (the same folder `tools/dev-admin-setup.ps1` and the runbooks already use; change it with `-InstallRoot`).

| Folder | Content | Who can read it |
|---|---|---|
| `bin` | `collector.exe`, `apihost.exe`, `ems-cli.ps1` | everyone (read, run) |
| `api` | the API (`dist`, production `node_modules`) | everyone (read) |
| `node` | the bundled Node.js (`node.exe`) the API service runs on | everyone (read, run) |
| `web` | the built web app (the API serves it) | everyone (read) |
| `db` | `migrations` and `scripts` (backup, restore, apply-migrations) | everyone (read) |
| `templates` | meter templates | everyone (read) |
| `config` | `api.env` (API settings, no password), `site.yaml` (collector) | SYSTEM and Administrators only |
| `secrets` | `db-password.txt` (database password of the application login), `db-backup-password.txt` (read-only backup login) | SYSTEM and Administrators only |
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

`Stop-Service QtechEmsApi` waits for that. The command `sc.exe stop` returns at once and the service shows "stop pending" for up to 40 seconds: this is normal. If the PC itself shuts down or restarts, the API and collector services get the Windows pre-shutdown notice first, and Windows then waits for each one up to its own pre-shutdown time limit (about 10 seconds on current Windows unless set). The installer does not set that limit yet, so a slow API stop can still be cut off.

**Do not restart the API service (`QtechEmsApi`) or the PC while the database is down: alarms waiting to be stored can be lost.** Start the database first (see [../runbooks/database-down.md](../runbooks/database-down.md)).

## Before you start

On the site PC:

1. Windows 10/11 or Server with Windows PowerShell 5.1 (the one built into Windows; the folder-permission code is written and tested for it only, not for PowerShell 7), and an Administrator account.
2. PostgreSQL 15 or newer (the repo targets 17) with TimescaleDB installed and `timescaledb` in `shared_preload_libraries` (see `tools/dev-admin-setup.ps1`, step TimescaleDB, for how the dev PC was set up). The PostgreSQL client tools (`psql`) must be present.
3. Node.js is **not** needed on the site PC when the release bundles it (`node\node.exe`, the default of `build-release.ps1`). A release without it needs Node.js 22 or newer for all users, or `-NodePath`.
4. The password of the PostgreSQL administrator (`postgres`): in a one-line text file in a private folder, or typed when asked (hidden). Delete the file afterwards. The password of the application login is **made by the installer** (see "Database password"); you do not choose or type one. First make and lock the folder: `New-Item -ItemType Directory -Force C:\secure`, then the `icacls C:\secure` line under "Before a failure".
5. A release folder. On a build PC with git, Go, Node.js 22 and pnpm:

   ```powershell
   Set-ExecutionPolicy -Scope Process Bypass    # only for this PowerShell window, if scripts are blocked
   .\tools\install\build-release.ps1 -OutDir D:\Releases\ems-<date>
   ```

   The same `Set-ExecutionPolicy -Scope Process Bypass` line may be needed in the Administrator PowerShell on the site PC before `install.ps1`. It changes nothing outside that window.

   The build PC needs a stand-alone `node.exe` of **exactly** the version in `tools/install/node-version.txt` (the one on PATH, or `-NodeExe <path>`): it is copied into the release and written to `VERSION.json` (`bundledNode`). To move to a newer Node.js, change that file (and tag again). The release version is the git tag of the commit, and **a commit without a tag, or with local changes, is refused**; the same text is written into the API's `package.json`, so `/api/v1/health` shows it.

   Copy that folder to the site PC (USB or share). It contains `VERSION.json` and `SHA256SUMS`; the installer refuses a folder that is incomplete or changed.
6. For the collector: the finished `site.yaml` of this site (meters, templates). It must use the install folders: `templates_dir: C:\ProgramData\QtecEMS\templates`, `buffer.path: C:\ProgramData\QtecEMS\data\buffer.db`, `logging.file: C:\ProgramData\QtecEMS\logs\collector.log` and `database.password_file: C:\ProgramData\QtecEMS\secrets\db-password.txt` (the database `name` and `user` as in the installer command). A database on another PC also needs a secure connection: see `collector-db-tls.md`. Make the `certs` folder and put the CA file there **before** you run `install.ps1`; its check stops if the file is missing. Give the server's name with `-PgHost`. See `edge/collector/config/site.example.yaml` in the release's `config` folder. Never put a password in it.

## Install

Open PowerShell **as Administrator** in the release folder.

1. Preview. Nothing is changed (`-WhatIf` still reads the PC and the database server, and asks for the PostgreSQL administrator password; it also checks the install folders, which is why a folder created by another account makes even the preview stop):

   ```powershell
   Set-ExecutionPolicy -Scope Process Bypass
   .\install\install.ps1 -DbName <database-name> -CollectorConfig C:\secure\site.yaml -BackupDir D:\Backups\ems -WhatIf
   ```

2. Install:

   ```powershell
   .\install\install.ps1 -DbName <database-name> -CollectorConfig C:\secure\site.yaml `
       -AdminPasswordFile C:\secure\pgadmin.txt -BackupDir D:\Backups\ems
   ```

   Leave out `-AdminPasswordFile` to be asked for the administrator password. Normally do **not** pass `-DbPasswordFile`: the application login then gets a random password. (`-DbPasswordFile` is only for a password you must choose yourself; it needs at least 16 characters.) `-BackupDir <folder>` is required (see "Nightly backup"). If the database already holds data (a repair), the services are stopped and the D-2 backup is taken into that folder before anything changes (`-NoBackup` if you have your own checked backup). For a new release use `upgrade.ps1`. Other options: `-InstallRoot`, `-PgHost`, `-PgPort`, `-DbUser` (default `ems`), `-ResetDbPassword` (see "Database password"), `-ApiPort` (default 3000), `-ApiSettings @{ KEY = 'value' }` (extra API settings, see below), `-NodePath`, `-SkipDatabase`, `-SkipServices`, `-NoStart`, `-RepairAcl`. `Get-Help .\install\install.ps1 -Full` lists them all.

   What it does, in order: refuses when another version is installed (see "One version per install") → checks the release and the PC (Node.js, psql, free API port) → creates the folders and locks them → checks PostgreSQL and TimescaleDB, decides what happens to the application login's password (and refuses before anything is stopped when it would change one silently), creates the application login, the group role `ems_app_rw` (granted to the login) and the database, creates the `timescaledb` extension → stores the application password in `secrets\db-password.txt` → applies the migrations → copies the program files → writes `config\api.env` (only if it does not exist) and `config\site.yaml` → registers and starts the services → waits for both health addresses → prints a summary and the log file name (`logs\install-<time>.log`).

3. Create the first administrator (asks for the password, hidden):

   ```powershell
   C:\ProgramData\QtecEMS\bin\ems-cli.ps1 users add <name> --role admin
   ```

4. Open `http://127.0.0.1:3000/` on that PC and sign in.

### Database password

The installer makes a strong random password (32 letters and digits, from the operating system's random number generator) for the application login (`ems`). It is written once to `secrets\db-password.txt` (SYSTEM and Administrators only) and is **never** shown, logged, put on a command line or written into the repo. Both services read it from that file. If you need it for another tool, read the file as Administrator.

The installer never changes the password of a database login that already exists unless you pass `-ResetDbPassword`, because other tools may use that login:

| Situation | Result |
|---|---|
| Login does not exist | Created with the file password (`-DbPasswordFile`), else the stored one, else a random one. |
| Login exists, password stored | Kept, and tested: if it no longer logs in, the run is refused. A different password in `-DbPasswordFile` is refused. |
| Login exists, nothing stored, `-DbPasswordFile` holds its current password | Stored as it is (the installer checks that it logs in to the site database, or to `postgres` when that does not exist yet; if `pg_hba.conf` blocks the check the message says it could not be verified); the database is not changed. |
| Login exists, nothing stored, no working password | Refused. |
| `-ResetDbPassword` | A new password (from `-DbPasswordFile`, else random) is set on the existing login and stored. Every other tool that uses the login must get the new password. |

A refusal happens before any service is stopped or any backup is taken, and changes nothing in the database.

A password you bring yourself (`-DbPasswordFile`) needs at least 16 characters. A password that is already stored on an existing site is not measured, only tested; existing sites keep their settings.

### If an install or upgrade fails

| What happened | Services |
|---|---|
| No database migration was applied, or the failing one was rolled back, and the program files are whole | The services that ran before are started again (`upgrade.ps1` first puts the old program files back). |
| A migration was applied (or the database state cannot be read), or `install.ps1` had only half copied the program | **Left stopped on purpose.** An older program on a newer database is worse than being down. The script says what to do. They are set to **start by hand**, so a restart of the PC does not start them; a later successful install or upgrade sets them back to automatic, and both say so on screen. While they are stopped no meter is read. |

When they are left stopped: fix the error, then run `install\install.ps1 -DbName <database-name> -BackupDir <folder>` of the **new** release. To go back instead, follow "Restoring after a failed install" in [../backup-restore.md](../backup-restore.md). The services are set to start by hand until then; if you go back by hand, run `Set-Service <name> -StartupType Automatic` for both.

### One version per install

`install.ps1` refuses to put a different version over an existing one (it compares `VERSION.json`) and points to `upgrade.ps1`, which takes a backup first. Running `install.ps1` again with the **same** version is a repair, as before.

### Bundled Node.js

A release made by `build-release.ps1` contains `node\node.exe`. `install.ps1` copies it to `<install root>\node` and registers the API service with that copy; nothing needs to be installed on the PC. `-NodePath` overrides this. `upgrade.ps1` replaces the `node` folder together with `bin`, `api`, `web` and `db` (the old one goes to `previous\<time>`, so the way back works for it too). If the API service is still registered with another `node.exe` (an install made before the release bundled Node.js), the upgrade says so and keeps it; run `install.ps1` of that release to switch.

### Check it by hand

```powershell
Get-Service QtechEmsApi, QtechEmsCollector
curl.exe -s http://127.0.0.1:3000/api/v1/health      # {"status":"ok","db":"up",...}
curl.exe -s http://127.0.0.1:9108/healthz            # ok
Get-Content C:\ProgramData\QtecEMS\logs\api.log -Tail 20
sc.exe qfailure QtechEmsApi                          # restart after 10 s
```

### Running it again (repair)

The same command can be run again at any time. It keeps what is right and fixes what differs: missing folders, permissions (`-RepairAcl` for all), changed program files, a service registered with another command line, a stopped service. `config\api.env` and the stored password are kept (a different password in `-DbPasswordFile` is refused unless you also pass `-ResetDbPassword`); to regenerate `api.env`, delete it and run again. If the collector config changed, pass `-CollectorConfig` again.

With the database on another PC, first run `C:\ProgramData\QtecEMS\bin\collector.exe validate -config C:\ProgramData\QtecEMS\config\site.yaml`. `install.ps1` stops on result 3 (for example an expired certificate) and can leave the services stopped. Fix the certificate first.

### API settings

`config\api.env` is plain `KEY=VALUE` lines. The installer writes `DATABASE_URL` (no password), `API_PORT`, `WEB_DIST` and `WEATHER_ENABLED=0` (weather is off by default because plant PCs usually have no internet; turn it on with `-ApiSettings @{ WEATHER_ENABLED = '1' }` on a first install, or edit the file: an existing `api.env` is never rewritten). Everything else is the API default: it listens on `127.0.0.1` only, sign-in required. To change something, edit the file as Administrator and restart: `Restart-Service QtechEmsApi`. The keys are in `apps/api/src/config.ts` (for example `API_HOST`, `API_ALLOW_REMOTE`, `TLS_CERT_FILE`, `TLS_KEY_FILE`, `TLS_OFFLOAD`, `TRUST_PROXY`, `LIVE_URL`). Opening the web app from other PCs needs `API_HOST`, `API_ALLOW_REMOTE=1` and TLS (or a TLS proxy): the installer does not do this for you.

### Nightly backup

With `-BackupDir` the installer schedules the task `QtecEMS-DB-Backup` (daily 02:00, `-BackupTime`, runs as SYSTEM). The dump uses its own read-only database login (`ems_backup`, `pg_read_all_data`); its random password is in `secrets\db-backup-password.txt`. **This also happens on a repair of an existing site run with `-BackupDir`**: the login and the task are created if they are not there. Without `-BackupDir` (or with `-SkipDatabase`) nothing is scheduled and the run says so.

An existing task is never replaced. The installer checks the dump task and the copy task separately, makes the one that is missing, tests the stored backup password, and names in its summary every option it did not apply. A `-BackupDbUser` that is the administrator, the application login, or a role with more than read rights is refused. `-BackupCopyTo` must be `\\server\share` or a folder on a fixed local drive.

**A backup folder is required** (`-BackupDir`): the installer stops before it changes anything without one. This holds with `-NoBackup` (no backup is taken before the change; the nightly one is still set up) and with `-SkipDatabase` (the folder must be given, but no login or task is set up and nothing is locked).

The installer locks the backup folder: only SYSTEM, Administrators and the backup account can read it (details and the NAS: [../backup-restore.md](../backup-restore.md)). Weekly copies kept 8 weeks and the 36-hour alert are not built yet.

Second copy on a NAS (create the folder first; one folder per site and server):

```powershell
.\install\install.ps1 -DbName <database-name> -BackupDir D:\Backups\ems -BackupCopyTo \\nas\qtec-ems\<site>\<server>
```

- **Domain PC:** the SYSTEM task copies too. On the NAS, give the computer account `DOMAIN\PCNAME$` write access.
- **Workgroup PC:** the installer asks for a password for the local account `svc-qtec-backup`, creates it, and registers a second task for the copy. You then store the NAS login for that account once.

Both cases, step by step, and how to test them: [../backup-restore.md](../backup-restore.md). On a site that is already installed, run `install.ps1` of the **same** version again with these options.

## Before a failure

The nightly dump holds the database only. It does **not** hold:

- `config\site.yaml` and `config\api.env`,
- meter templates you added yourself (in `templates`),
- TLS certificate and key files,
- passwords (database administrator, application login, backup login, NAS),
- readings still waiting in the collector buffer (`data\buffer.db`).

Copy the files and templates to the safe place after every change, and keep the passwords in the password safe. The readings in the buffer cannot be copied ahead: they are lost with the disk.

Write down the versions; a restore needs the same ones (in `psql`, connected to the EMS database):

```sql
SELECT version();
SELECT extversion FROM pg_extension WHERE extname='timescaledb';
```

**Every week:** Last Result 0, and the newest dump is from last night (Administrator PowerShell):

```powershell
schtasks /Query /TN "QtecEMS-DB-Backup" /V /FO LIST
Get-ChildItem D:\Backups\ems | Sort-Object LastWriteTime -Descending | Select-Object -First 4 Name, LastWriteTime
```

Workgroup PC with a NAS: also `schtasks /Query /TN "QtecEMS-DB-Backup-Copy" /V /FO LIST`, Last Result 0. Look in the second location too: the newest dump there is from last night (workgroup PC: at most one day older).

Keep the release folder of the running version, in a place only administrators can write. Do the same for `C:\secure` (your `site.yaml` and password files):

```powershell
New-Item -ItemType Directory -Force C:\ems-releases
icacls C:\ems-releases /inheritance:r /grant:r "*S-1-5-18:(OI)(CI)F" "*S-1-5-32-544:(OI)(CI)F"
icacls C:\secure /inheritance:r /grant:r "*S-1-5-18:(OI)(CI)F" "*S-1-5-32-544:(OI)(CI)F"
```

## Upgrade

**Before anything is stopped**, in an Administrator PowerShell, run the **new** release's check on the installed settings: `<release>\bin\collector.exe validate -config C:\ProgramData\QtecEMS\config\site.yaml`, then `$LASTEXITCODE`. `upgrade.ps1` does not do this itself yet. What to do for each result: [upgrade runbook](../runbooks/upgrading-the-software.md#check-the-new-release-before-anything-is-stopped).

Meters that count in kWh, MWh or with a scale: read [Meters that do not count in Wh](../runbooks/upgrading-the-software.md#meters-that-do-not-count-in-wh) first.

1. Copy the new release folder to the PC. Do not unpack it over the install folder. If the release brings database version 0029 (the Max kW guard), first run `db\scripts\energy_guard_precheck.sql`, and straight after the upgrade enter Max kW and look at the held list: see [the upgrade runbook](../runbooks/upgrading-the-software.md).
2. Preview, then run, as Administrator (needs a folder for the pre-upgrade backup; the preview reads `config\api.env`, which only Administrators can read, so run it elevated for a full preview):

   ```powershell
   Set-ExecutionPolicy -Scope Process Bypass
   .\install\upgrade.ps1 -BackupDir D:\Backups\ems -WhatIf
   .\install\upgrade.ps1 -BackupDir D:\Backups\ems
   ```

   An upgrade changes no settings and creates no backup login or task. Steps: check the release and the install → stop the collector, then the API → back up the database (the new release's `db\scripts\backup.ps1`; nothing is pruned; the upgrade stops if the backup fails) → move the old `bin`, `api`, `web`, `db` to `previous\<time>` (the templates are copied there) and copy the new ones in → apply new migrations → start the API, then the collector → check `/api/v1/health` and `/healthz`. The health address comes from `config\api.env` (`API_HOST`, `API_PORT`; `https` when `TLS_CERT_FILE` is set). If the upgrade fails before anything was replaced (for example the backup fails), the services that were running are started again. A stopped collector reads no meters: readings of the time the services are stopped are **not recorded**. Meter counters keep counting, so energy totals catch up; power, voltage and other momentary values of that time are missing. Before anything is stopped the database state is read, and a database that cannot be read or is marked dirty is refused. `config`, `secrets`, `data`, `logs` and your own templates are not touched. Only the two newest `previous` folders are kept (`-KeepPrevious`).
3. **The database, the API and the collector are upgraded together** (`upgrade.ps1` does this): do not replace one of them alone, and do not run an older collector or API on a newer database.
4. **After going back to older program files while the database keeps migration `0026`** (the time of each meter's last good reading): run `0026` down and then up again before the next upgrade, or the stored times are too old. Ask the developer to do it. Restoring the backup taken before the upgrade removes `0026`, so this is not needed then.
5. If a step fails, see "If an install or upgrade fails". After an applied migration the new program files stay, the old ones are in `previous\<time>`, and the services are left stopped. **The database is not rolled back** by the script: restore the backup taken in step 2 of the upgrade as in [../backup-restore.md](../backup-restore.md), with the developer's agreement. Read [../runbooks/upgrading-the-software.md](../runbooks/upgrading-the-software.md) before a release that has migrations (the owner approves those first).

### Interrupted upgrade (power cut)

From the replacing of the program files until the new release is healthy, both services are set to start by hand, so EMS does **not** start by itself after a power cut in that time. Run `upgrade.ps1` again **with the same release**. `previous\upgrade-in-progress.json` says how far the run got: with the database unchanged it first puts the old files back and then upgrades; with the database already changed it keeps the new files, finishes the upgrade and never puts the old ones back. If PostgreSQL is not running at that moment, it puts nothing back and says so. `install.ps1` refuses while files are half copied; after the database step has started, `install.ps1` of the same release can also finish it (not with `-SkipDatabase`). A release that knows fewer migrations than the database has is refused before anything is stopped. When an upgrade stopped on an error it reported itself (not a power cut), a newer, corrected release may be used. Every run ends by naming any service that is still set to start by hand.

```powershell
Set-ExecutionPolicy -Scope Process Bypass
.\install\upgrade.ps1 -BackupDir D:\Backups\ems
```

**When the old files go back and the new collector had already run**, `upgrade.ps1` still starts the old collector, and says so. Only a site with a kWh, MWh or scaled counter: stop the collector at once and follow "Before an old collector starts" in [../runbooks/upgrading-the-software.md](../runbooks/upgrading-the-software.md).

By hand, only when the database was not changed: stop both services; for each of `bin`, `api`, `web`, `db`, `node` that is still in `previous\<time>`, rename the folder of the same name in the install root and move the old one there; copy `previous\<time>\VERSION.json` and the content of `previous\<time>\templates` back; delete `previous\upgrade-in-progress.json`; then for both services `Set-Service <name> -StartupType Automatic` and `Start-Service <name>`.

Database, API and collector are upgraded together (`upgrade.ps1` does this). With an old collector the time shown as "No data received since" can be too old; without migration 0026 the overview and topology requests fail, so the dashboards' live values, the Diagrams pages, Communications, the Trends status dots and Data Health (tile and report) do not work. After a rollback where the database was not restored from the backup, run 0026 down and up from the new release before upgrading again; if the backup was restored, skip this (the command and the check are in [../runbooks/upgrading-the-software.md](../runbooks/upgrading-the-software.md)).

## Uninstall

```powershell
.\install\uninstall.ps1 -WhatIf
.\install\uninstall.ps1                       # removes only the two services; every file and the database stay
.\install\uninstall.ps1 -RemoveProgramFiles   # also bin, api, web, db, node, previous and VERSION.json
.\install\uninstall.ps1 -RemoveData -ConfirmRemoveData C:\ProgramData\QtecEMS   # also config, secrets, buffer, templates, logs
```

The database, the backup tasks, the account `svc-qtec-backup`, its NAS login and the database login `ems_backup` are never removed by the script: see "Removing the backup setup" in [../backup-restore.md](../backup-restore.md). To drop the database, use `psql` as the PostgreSQL administrator, only after you are sure you have a backup.

## When something fails

| Message | Meaning and fix |
|---|---|
| `node.exe (Node.js 22 or newer) not found` | The release has no bundled Node.js: use a release made by the current `build-release.ps1`, install Node.js 22 LTS for all users, or pass `-NodePath`. |
| `install.ps1 does not put a different version over an existing one` | Another version is installed. Use `upgrade.ps1` (it takes a backup). |
| `does not work for the database login` | The stored password no longer matches. Put the login's password back, or use `-ResetDbPassword`. |
| `SERVICES LEFT STOPPED on purpose` | A migration ran before the failure. Follow the two ways in the message. |
| `has no git tag` / `Node.js ... exactly` / `-SkipBuild is refused` (build PC) | Tag the commit, use the Node.js version in `tools/install/node-version.txt`, and build without `-SkipBuild`. |
| `the database is marked dirty` / `could not read the state of the database` | Nothing was stopped. Start PostgreSQL, or ask the developer about the half-applied migration. |
| `-BackupDbUser ... is refused` | Choose a new name; the installer makes a read-only login. |
| `refusing to change the database login` | The login exists and the password would change or is not known. Read the message; `-ResetDbPassword` sets a new one on purpose. |
| `TimescaleDB extension is not installed` / `not in shared_preload_libraries` | Install or enable TimescaleDB for your PostgreSQL version; the installer does not do it. |
| `TCP port ... is already used` | Another program uses the API port; pass another `-ApiPort`. |
| `release folder is incomplete or changed` | The copy is damaged. Copy the release again. |
| `The audit log could not be written, so nothing was saved` | The database refuses the audit log. Until it is repaired no account can be added, changed or unlocked in the web pages and no password set. See `logs\api.log` and [../runbooks/database-down.md](../runbooks/database-down.md). |
| `apihost validate failed` | The message names the file or setting. Fix `config\api.env` (no password inside, `DATABASE_URL` required). |
| API does not become healthy | `Get-Content ...\logs\api.log -Tail 50`, and the Windows Event Log (source `QtechEmsApi`). The health answer is 503 when the database is down. See [../runbooks/database-down.md](../runbooks/database-down.md). |
| Collector problems | [../runbooks/collector-wont-start.md](../runbooks/collector-wont-start.md). |

## What is not done yet

Left for later parts of F-14 (see the pull request for why each waits):

- HTTPS on the LAN (answers 160, 189): needs a reverse proxy, a new dependency the owner must confirm first.
- Setting the Windows pre-shutdown time limit (answer 166): the API and collector services accept the notice, but the installer does not yet set how long Windows waits for them.
- Weekly backup copies kept 8 weeks, and an alert when the newest copy is older than 36 hours (answers 5, 188). Only the workgroup copy task reports a stale dump (exit code 3).
- The nightly backup of part 2 has been tested with stand-in commands only: not on a real domain or workgroup PC, NAS or database.

Also not done: no IIS, no custom service account, no installing of PostgreSQL or TimescaleDB, no database rollback, and the service wrapper has been tested in the foreground and by unit tests but not yet as a registered Windows service on a clean PC.
