# Clean-install checklist

Plan item E-2. For a person setting up Q-Tech EMS on a Windows PC that never had it. Tick each box in order. If you do not see what the step says, **stop** and ask the developer. The full reference is [install.md](install.md).

**Steps marked [#328]** depend on installer part 2 (pull request #328), which was not yet merged when this list was written. Check them again once it has merged. Until then, follow the line marked "Before #328".

Nobody has yet run this whole list on a clean PC.

PC: ______________  Person: ______________  Date: ______________

In every command, write your own database name where you see `ems_site`, and your own backup folder where you see `D:\Backups\ems`. "Admin PowerShell" means: right-click Windows PowerShell, then "Run as administrator".

## A. Before the install

- [ ] **A1. You have an Administrator account** on the PC. You should see: Admin PowerShell opens with "Administrator" in its title bar.
- [ ] **A2. The PC will stay on.** Sleep is off, and the PC is on a UPS. You should see: Settings, Power: sleep set to "Never".
- [ ] **A3. The clock is right.** Run `w32tm /query /status`. You should see: a "Source" that is your company time server, not "Local CMOS Clock".
- [ ] **A4. PostgreSQL 17 is installed.** Run `Get-Service postgresql*`. You should see: one service, "Running".
- [ ] **A5. TimescaleDB is installed and switched on.** Run `& "C:\Program Files\PostgreSQL\17\bin\psql.exe" -h 127.0.0.1 -U postgres -d postgres -c "SHOW shared_preload_libraries;"` and type the password when asked. You should see: a line containing `timescaledb`.
- [ ] **A6. You have the release folder** (USB stick or share) from the developer. You should see: `VERSION.json`, `SHA256SUMS`, and folders `install`, `db`, `web`. Write the version here: ______________
- [ ] **A7. You have the collector settings file** `site.yaml` for this site from the developer. You should see: your meters listed in it, and no password.
- [ ] **A8. You have the file `restore-drill.ps1`** (not inside the release folder). You need it in part F.
- [ ] **A9. A second place for backups exists:** another disk, or a NAS folder for this PC only. You should see: the folder opens in File Explorer. Write it here: ______________
- [ ] **A10. The administrator password is in a private file.** In Admin PowerShell:
  ```powershell
  New-Item -ItemType Directory -Force C:\secure
  icacls C:\secure /inheritance:r /grant:r "*S-1-5-32-544:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F"
  notepad C:\secure\pgadmin.txt
  ```
  Type the `postgres` password on the first line and save. Copy `site.yaml` into `C:\secure` too. You should see: `Successfully processed 1 files`.

## B. The install

All in **Admin PowerShell**, opened in the release folder.

- [ ] **B1. Allow scripts for this window only:** `Set-ExecutionPolicy -Scope Process Bypass`. You should see: nothing, or a question you answer with Y.
- [ ] **B2. Preview (changes nothing).**
  ```powershell
  .\install\install.ps1 -DbName ems_site -CollectorConfig C:\secure\site.yaml -AdminPasswordFile C:\secure\pgadmin.txt -WhatIf
  ```
  You should see: lines starting `[WHATIF]` and at the end `WhatIf: nothing was changed.` No red `ERROR`.
- [ ] **B3. Install.** [#328] The part `-BackupDir ... -BackupCopyTo ...` is new.
  ```powershell
  .\install\install.ps1 -DbName ems_site -CollectorConfig C:\secure\site.yaml -AdminPasswordFile C:\secure\pgadmin.txt `
      -BackupDir D:\Backups\ems -BackupCopyTo <second place>
  ```
  Before #328: run the same command **without** `-BackupDir` and `-BackupCopyTo`.
  You should see: a "Summary" with `ok` for Database, Config and Services, and no red `ERROR`. It takes a few minutes.
- [ ] **B4. [#328] Only on a PC that is not in a domain, with a NAS:** the installer asks for a password for the account `svc-qtec-backup`. Choose one and keep it in your password manager. Then store the NAS login as in [../backup-restore.md](../backup-restore.md), "Workgroup PC". On a domain PC, the NAS administrator must give this PC's computer account write access instead.

## C. After the install

- [ ] **C1. Both services run:** `Get-Service QtechEmsApi, QtechEmsCollector`. You should see: two lines, both `Running`.
- [ ] **C2. The web part is healthy:** `curl.exe -s http://127.0.0.1:3000/api/v1/health`. You should see: `"status":"ok"` and `"db":"up"`.
- [ ] **C3. The meter reader is healthy:** `curl.exe -s http://127.0.0.1:9108/healthz`. You should see: `ok`.
- [ ] **C4. Create the first administrator:** `C:\ProgramData\QtecEMS\bin\ems-cli.ps1 users add <your name> --role admin`. Type a password of at least 10 characters, twice. You should see: no error.
- [ ] **C5. Sign in on this PC.** Open `http://127.0.0.1:3000/` in a browser. You should see: a page with "Username" and "Sign in"; after signing in, the menu with "Dashboards" and "Trends".
- [ ] **C6. Meter values arrive.** Wait five minutes, then open "Trends" and choose a meter. You should see: recent values. If not, run `Get-Content C:\ProgramData\QtecEMS\logs\collector.log -Tail 30` and send it to the developer.

## D. Reboot

- [ ] **D1. Restart the PC** (Start, Restart). Do not sign in to the EMS yet; wait two minutes after Windows is back.
- [ ] **D2. Everything came back by itself.** Repeat C1, C2 and C3. You should see the same results without starting anything by hand.
- [ ] **D3. No gap stays open.** Open the same meter as in C6. You should see: new values after the restart.

## E. Sign in from another PC

The installer does **not** set this up: after the install, the EMS can only be opened on its own PC. Other PCs need a secure (HTTPS) connection, which needs a certificate file and key file from your IT department or the developer. A certificate is not made by this software. These steps have not been tried on a real PC; do them with the developer.

- [ ] **E1. You have the certificate and key files**, made for the name other people will type (the PC name). Put both in `C:\ProgramData\QtecEMS\config` (only Administrators can read it).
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
- [ ] **E5. From another PC on the office network**, open `https://<PC name>/`. You should see: the sign-in page with a lock sign and **no** certificate warning, and you can sign in. If there is a warning, stop.
- [ ] **E6. On this PC too**, use `https://<PC name>/` from now on. The old `http://127.0.0.1:3000/` address no longer works.

## F. First backup, and proof that it can be restored

- [ ] **F1. The nightly backup is scheduled.** [#328] B3 already did this; go to F2.
  Before #328, run once in Admin PowerShell:
  ```powershell
  C:\ProgramData\QtecEMS\db\scripts\install-nightly-backup.ps1 -Dsn postgres://ems@127.0.0.1:5432/ems_site `
      -Dir D:\Backups\ems -CopyTo <second place> -PasswordFile C:\ProgramData\QtecEMS\secrets\db-password.txt
  ```
  You should see: the task `QtecEMS-DB-Backup` named, and no error. With a NAS, the account that runs the task needs write access to it; see [../backup-restore.md](../backup-restore.md).
- [ ] **F2. Take the first backup now:** `schtasks /Run /TN "QtecEMS-DB-Backup"`, wait, then `schtasks /Query /TN "QtecEMS-DB-Backup" /V /FO LIST`. You should see: "Last Result: 0".
- [ ] **F3. [#328] Workgroup PC with a NAS only:** after F2, run `schtasks /Run /TN "QtecEMS-DB-Backup-Copy"` and query it the same way. You should see: "Last Result: 0".
- [ ] **F4. The files are in both places.** Open `D:\Backups\ems` and the second place. You should see: in each, a new file ending `.dump` and one ending `.dump.sha256`.
- [ ] **F5. Restore drill.** Follow [restore-drill-record.md](restore-drill-record.md). You should see: `Row counts : match` and `Energy totals : match`. Until the "Known gap" in that document is fixed you will also see `EMS can run on it: NO` and `RESULT : FAIL`; write that down and tell the developer. After the fix: `RESULT : PASS`.

## G. Finish

- [ ] **G1. Delete the private files:** `Remove-Item C:\secure\pgadmin.txt, C:\secure\site.yaml`. You should see: the files are gone. Keep the drill record.
- [ ] **G2. Tell the developer** the version (A6), where backups go (A9), the drill result, and every step that did not match.

**Important for later:** a restored backup cannot yet be used as the live database without the developer's help (see "Known gap" in [restore-drill-record.md](restore-drill-record.md)).
