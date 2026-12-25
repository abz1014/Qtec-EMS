# Disk full

## Symptom

Windows warns about low disk space, PostgreSQL stops or refuses writes, backups fail, or the collector log shows write errors.

## Checks

1. Free space on each drive:

   ```powershell
   Get-PSDrive -PSProvider FileSystem | Select-Object Name, @{n='FreeGB';e={[math]::Round($_.Free/1GB,1)}}, @{n='UsedGB';e={[math]::Round($_.Used/1GB,1)}}
   ```

2. Find what is big. These are the usual places:

   ```powershell
   Get-ChildItem 'C:\ProgramData\QtecEMS' -Recurse -File | Sort-Object Length -Descending | Select-Object -First 10 FullName, @{n='MB';e={[math]::Round($_.Length/1MB)}}
   Get-ChildItem D:\Backups\ems -File | Sort-Object Length -Descending | Select-Object -First 10 Name, @{n='MB';e={[math]::Round($_.Length/1MB)}}
   ```

   - The collector buffer `data\buffer.db` is capped by `buffer.max_size_mb` (default 2048). The collector log is rotated by size (`logging.max_size_mb` 50, `max_backups` 5).
   - Backup dumps are kept by count: `backup.ps1 -Keep` (default 14).
   - The PostgreSQL data folder (`C:\Program Files\PostgreSQL\17\data`) is the biggest user over time. Raw samples are kept 90 days and 1-minute samples 730 days by the database's retention rules; energy history is kept forever.

## Fix

- Remove only things that are safe: old backup dumps (keep the newest, and keep each `.dump` together with its `.sha256`), and old rotated log files (`collector-<timestamp>.log` in the logs folder). Copy backups to another disk before deleting if you are unsure.
- Do NOT delete files inside the PostgreSQL `data` folder by hand. Never delete `buffer.db` (or its `-wal` / `-shm` files). It holds readings not yet saved to the database and limits its own size. The one exception is for moving, not deleting: [before an old collector starts](upgrading-the-software.md#before-an-old-collector-starts) on a site with a counter that does not count in Wh.
- If PostgreSQL stopped because the disk was full, free space first, then `Start-Service postgresql-x64-17`.
- Old dumps are removed only after a new one succeeds, so a full disk does not clear itself.
- To move the backup folder to a bigger or separate disk, remove the task and run `install.ps1` of the installed release with the new `-BackupDir` (admin PowerShell, in the release folder; add `-BackupCopyTo` again if there is a second copy, and remove the task `QtecEMS-DB-Backup-Copy` too if there is one):

  ```powershell
  Unregister-ScheduledTask -TaskName QtecEMS-DB-Backup -Confirm:$false
  .\install\install.ps1 -DbName <database-name> -BackupDir <new folder>
  ```

  Run `Set-ExecutionPolicy -Scope Process Bypass` first. Give the same `-BackupTime`, `-KeepBackups` and other options as at the first install, else the defaults (02:00, 14) apply. The old dumps stay in the old folder.

- Adding a disk or changing the retention rules is a developer decision - ask the developer.

## When to escalate

- The PostgreSQL data folder is the part that fills the disk.
- PostgreSQL will not start after you freed space.
- The disk fills again within days.
