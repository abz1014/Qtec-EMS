# Clean-install checklist

Plan item E-2. For a person setting up Q-Tech EMS on a Windows PC that never had it. Tick each box in order. If you do not see what the step says, **stop** and ask the developer. The full reference is [install.md](install.md).

Nobody has yet run this whole list on a clean PC.

PC: ______________  Person: ______________  Date: ______________

In every command, write your own database name where you see `ems_site`, and your own backup folder where you see `D:\Backups\ems`. Replace everything in `<...>`, the two brackets included. "Admin PowerShell" means: right-click Windows PowerShell, then "Run as administrator".

If `PGHOSTADDR` or `PGSERVICE` is set on this PC, a `psql` command typed by hand goes to another server than the one in it: clear both first, in the same window, with `$env:PGHOSTADDR = $null; $env:PGSERVICE = $null` (see [restore-ownership.md](restore-ownership.md)).

## A. Before the install

- [ ] **A1. You have an Administrator account** on the PC. You should see: Admin PowerShell opens with "Administrator" in its title bar.
- [ ] **A2. The PC will stay on.** Sleep is off, and the PC is on a UPS. You should see: Settings, Power: sleep set to "Never".
- [ ] **A3. The clock is right.** Run `w32tm /query /status`. You should see: a "Source" that is your company time server, not "Local CMOS Clock".
- [ ] **A4. PostgreSQL 17 and TimescaleDB are on the PC.** The installer does not install them. On an empty PC: (1) install PostgreSQL 17 for Windows, keep port 5432, and put the password you give the `postgres` user in your password manager; (2) install TimescaleDB 2.32.1 for PostgreSQL 17 (Windows) as administrator, from the file the developer gives you; (3) open `C:\Program Files\PostgreSQL\17\data\postgresql.conf` as administrator, set `shared_preload_libraries = 'timescaledb'` (keep other names already there, separated by commas) and `listen_addresses = 'localhost'`, and run `Restart-Service postgresql-x64-17`. You should see: `Get-Service postgresql*` shows one service, "Running".
- [ ] **A5. TimescaleDB is switched on.** Run `& "C:\Program Files\PostgreSQL\17\bin\psql.exe" -h 127.0.0.1 -U postgres -d postgres -c "SHOW shared_preload_libraries;"` and type the password when asked. You should see: a line containing `timescaledb`.
- [ ] **A6. You have the release folder** (USB stick or share) from the developer. You should see: `VERSION.json`, `SHA256SUMS`, and folders `install`, `db`, `web`. Write the version here: ______________
- [ ] **A7. You have the collector settings file** `site.yaml` for this site from the developer. You should see: your meters listed in it, and no password. It must match this install: database name `ems_site`, user `ems`, and the folders under `C:\ProgramData\QtecEMS` listed in [install.md](install.md), "Before you start", point 6.
- [ ] **A8. The release folder has the drill script** `tools\rehearsal\restore-drill.ps1`. You need it in part F. If it is missing, ask the developer.
- [ ] **A9. The meter network works.** The PC's network card for the meters has the fixed address from your IT department. For each gateway: `Test-NetConnection <gateway address> -Port 502`. You should see: `TcpTestSucceeded : True`.
- [ ] **A10. The backup folders exist.** On this PC: `New-Item -ItemType Directory -Force D:\Backups\ems` in Admin PowerShell (the installer locks it). A second place too: another disk, or a NAS folder for this PC only. You should see: both open in File Explorer (after the install, only as administrator). Write the second place here: ______________
- [ ] **A11. With a NAS: you know whether the PC is in a domain.** `(Get-CimInstance Win32_ComputerSystem).PartOfDomain` prints `True` or `False`. `True`: the NAS administrator gives this PC's computer account `DOMAIN\PCNAME$` write access. `False`: choose now a password for the account `svc-qtec-backup` if you are asked for one, and have the NAS user name and password ready.
- [ ] **A12. The administrator password is in a private file.** In Admin PowerShell:
  ```powershell
  New-Item -ItemType Directory -Force C:\secure
  icacls C:\secure /inheritance:r /grant:r "*S-1-5-32-544:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F"
  notepad C:\secure\pgadmin.txt
  ```
  Type the `postgres` password on the first line and save. Copy `site.yaml` into `C:\secure` too. You should see: `Successfully processed 1 files`.

## B. The install

All in **Admin PowerShell**, opened in the release folder (for example `cd E:\ems-release`). Leave out ` -BackupCopyTo <second place>` only if there is no second place yet, and tell the developer.

- [ ] **B1. Allow scripts for this window only:** `Set-ExecutionPolicy -Scope Process Bypass`. You should see: nothing, or a question you answer with Y.
- [ ] **B2. Preview (changes nothing).**
  ```powershell
  .\install\install.ps1 -DbName ems_site -CollectorConfig C:\secure\site.yaml -AdminPasswordFile C:\secure\pgadmin.txt -BackupDir D:\Backups\ems -BackupCopyTo <second place> -WhatIf
  ```
  You should see: lines starting `[WHATIF]` and at the end `WhatIf: nothing was changed.` No red `ERROR`.
- [ ] **B3. Install.**
  ```powershell
  .\install\install.ps1 -DbName ems_site -CollectorConfig C:\secure\site.yaml -AdminPasswordFile C:\secure\pgadmin.txt -BackupDir D:\Backups\ems -BackupCopyTo <second place>
  ```
  You should see: a "Summary" with `ok` for Database, Config and Services, a line `Nightly backup  ok`, and no red `ERROR`. If that line says `NOT AS ASKED`, stop. It takes a few minutes.
- [ ] **B4. Only on a PC that is not in a domain, with a NAS:** the installer asks for a password for the account `svc-qtec-backup`, or makes one and shows it once. Keep it in your password manager. Then store the NAS login as in [../backup-restore.md](../backup-restore.md), "Workgroup PC".

## C. After the install

- [ ] **C1. Both services run:** `Get-Service QtechEmsApi, QtechEmsCollector`. You should see: two lines, both `Running`.
- [ ] **C2. The web part is healthy:** `curl.exe -s http://127.0.0.1:3000/api/v1/health`. You should see: `"status":"ok"` and `"db":"up"`.
- [ ] **C3. The meter reader is healthy:** `curl.exe -s http://127.0.0.1:9108/healthz`. You should see: `ok`.
- [ ] **C4. Create the first administrator:** `C:\ProgramData\QtecEMS\bin\ems-cli.ps1 users add <user name> --role admin` (3 to 64 letters, digits, `.`, `_` or `-`, no spaces). Type a password of at least 10 characters, twice. You should see: `created user "<user name>" (admin)`.
- [ ] **C5. Sign in on this PC.** Open `http://127.0.0.1:3000/` in a browser. You should see: a page with "Username" and "Sign in"; after signing in, the menu with "Dashboards" and "Trends".
- [ ] **C6. Meter values arrive.** Wait five minutes, then open "Trends" and choose each meter in turn. You should see: recent values, and for every meter a value that agrees with the meter's own display. If not, run `Get-Content C:\ProgramData\QtecEMS\logs\collector.log -Tail 30` and send it to the developer.

## D. Reboot

- [ ] **D1. Restart the PC** (Start, Restart). Do not sign in to the EMS yet; wait two minutes after Windows is back.
- [ ] **D2. Everything came back by itself.** Repeat C1, C2 and C3. You should see the same results without starting anything by hand.
- [ ] **D3. Values continue after the restart.** Open the same meter as in C6. You should see: new values after the restart. A short gap for the minutes of the restart is normal.

## E. Sign in from another PC

The installer does **not** set this up: after the install, the EMS can only be opened on its own PC. Other PCs need a secure (HTTPS) connection, which needs a certificate file and key file from your IT department or the developer. A certificate is not made by this software. These steps have not been tried on a real PC; do them with the developer. They are the test of owner answer 60: the software provides HTTPS itself first.

- [ ] **E1. You have the certificate and key files**, made for the name other people will type (the PC name): two text files in PEM form, the key without a password (a `.pfx` file does not work). The other PCs must trust whoever issued the certificate; ask your IT department. The office network address of this PC is fixed. Put both files in `C:\ProgramData\QtecEMS\config` (only Administrators can read it).
- [ ] **E2. Edit the settings:** `notepad C:\ProgramData\QtecEMS\config\api.env`. Change `API_PORT` to 443 and add these lines. Use the address of the **office** network card, never the meter network or guest Wi-Fi.
  ```text
  API_HOST=<office network address of this PC>
  API_ALLOW_REMOTE=1
  TLS_CERT_FILE=C:\ProgramData\QtecEMS\config\<certificate file>
  TLS_KEY_FILE=C:\ProgramData\QtecEMS\config\<key file>
  ```
- [ ] **E3. Open the Windows firewall for the office network only:**
  ```powershell
  New-NetFirewallRule -DisplayName "Q-Tech EMS web" -Direction Inbound -Protocol TCP -LocalPort 443 -LocalAddress <office network address of this PC> -Action Allow
  ```
  You should see: the new rule printed, with `Enabled : True`.
- [ ] **E4. Restart the web part:** `Restart-Service QtechEmsApi`, then `Get-Service QtechEmsApi`. You should see: `Running`. If it is not, run `Get-Content C:\ProgramData\QtecEMS\logs\api.log -Tail 30`.
- [ ] **E5. From another PC on the office network**, open `https://<PC name>/`. You should see: the sign-in page with a lock sign and **no** certificate warning, and you can sign in. If there is a warning, stop. Then open "Trends" there: you should see fresh values.
- [ ] **E6. On this PC too**, use `https://<PC name>/` from now on. The old `http://127.0.0.1:3000/` address no longer works, also in C2: use `curl.exe -s https://<PC name>/api/v1/health`.
- [ ] **E7. Restart the PC once more**, wait two minutes, and repeat E5. You should see the same result without starting anything by hand.

## F. First backup, and proof that it can be restored

**Part F6 stops both services for about 30 minutes: nobody can sign in and no meter is read.** If you opened a new window, allow scripts in it first (B1).

- [ ] **F1. The nightly backup is scheduled** (B3 did this): `Get-ScheduledTask -TaskName QtecEMS-DB-Backup*`. You should see: `QtecEMS-DB-Backup`, and on a workgroup PC with a NAS also `QtecEMS-DB-Backup-Copy`.
- [ ] **F2. Take the first backup now:** `schtasks /Run /TN "QtecEMS-DB-Backup"`, then `schtasks /Query /TN "QtecEMS-DB-Backup" /V /FO LIST`. Repeat the second line until "Status" is `Ready`. You should see: "Last Result: 0".
- [ ] **F3. Workgroup PC with a NAS only:** after F2, run `schtasks /Run /TN "QtecEMS-DB-Backup-Copy"` and query it the same way. You should see: "Last Result: 0".
- [ ] **F4. The files are in both places.** Open `D:\Backups\ems` and the second place. You should see: in each, a new file ending `.dump` and one ending `.dump.sha256`.
- [ ] **F5. Get the record file ready:** copy `docs\ops\restore-drill-record.md` of the release folder to `C:\secure`.
- [ ] **F6. Restore drill.** Follow [restore-drill-record.md](restore-drill-record.md). You should see: `Row counts : match`, `Energy totals : match` and `RESULT : PASS`. With an older release you see `EMS can run on it: NO` and `RESULT : FAIL` (see "An older release" there): write that down and tell the developer.

## G. Finish

- [ ] **G1. Delete the private files:** `Remove-Item C:\secure\pgadmin.txt, C:\secure\site.yaml`. You should see: the files are gone. Keep the drill record.
- [ ] **G2. Tell the developer** the version (A6), where backups go (A10), the drill result, and every step that did not match.
- [ ] **G3. The 7-day trial.** Leave the system running for 7 days. It passes when there are no unexplained gaps, no doubled readings, memory use grows by 10 % at most, and the energy shown equals what the meters counted (owner answer 67). The test with simulated meters and planned faults is a separate one, on another clean PC: ask the developer for `docs\ops\rehearsal.md`. Never run it on this PC.

**Important for later:** a backup restored with an older release cannot be used as the live database without a repair (see "An older release" in [restore-drill-record.md](restore-drill-record.md)).
