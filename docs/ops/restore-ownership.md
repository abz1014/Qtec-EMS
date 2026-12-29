# After a restore: may the services be started?

A restored database must belong to the application login (usually `ems`). If it belongs to the administrator instead, the EMS looks fine at first: you can sign in. But no meter reading is saved, energy is not calculated, and the next upgrade fails.

## Restoring with the current script

`restore.ps1` checks this itself and ends with one of two lines.

| Last line | What to do |
|---|---|
| `RESULT: ready to start the services that sign in as ems` | Go on. If the login named there is not the one your services use, do not start them. |
| `RESULT: do not start the services` | Do **not** start them. The line, or the lines above it, give the reason. For a wrong owner, follow the repair below. For `run the migrations first`, `this database is newer than the software` or `stopped half way`, call the developer. |
| Any red error, or no `RESULT` line at all | Do **not** start the services. The copy may be only half restored: send the whole screen to the developer. |

The check can also give one of these reasons. The repair below changes only who owns things, so by itself it does not clear them. If the owner is also wrong, do the repair first and check again: once the application login owns everything, missing group rights are only a note.

| Reason | What it means and what to do |
|---|---|
| `triggers are missing, so this copy is not complete` | Rules that the database applies by itself when data is written are not in the copy. Do not use the copy. Restore again from the same file, or from the next older one. If the live database gives the same line, call the developer. |
| `the table counter_reading has no primary key, so this copy is not complete` | The restore did not finish building the meter readings table. Do not use the copy. Delete it and restore again; if it happens again, send the screen to the developer. |
| `missing from the database, so this copy is not complete` | A table or another part that the software needs is not in the copy. Do not use the copy. Restore again from the same file, or from the next older one, and send the screen to the developer. |
| `triggers are switched off` | The rules are there but do not run. Do not start the services; call the developer. |
| `rights of ems_app_rw are missing and the login ... does not have them itself` | The services would be refused when they read or write. Do not start them; send the screen to the developer. |

A line that starts with `note:` does not stop the start. `note: rights of ems_app_rw are missing` and `note: the group ems_app_rw does not exist` mean that the group has lost rights which the application login has itself: this alone does not stop the start. Tell the developer.

If it stops with `these database logins do not exist on this server`, nothing was restored. This happens on a new PC. Run the installer first (it creates the logins), then run the restore again. If a name in the message is not one the installer creates, call the developer.

The restore must be run as the PostgreSQL administrator (`postgres`). Give the password in a file with `-PasswordFile`, not inside `-AdminDsn`. The server's address belongs in the address given to the script (`-AdminDsn`, or `-Dsn` for a backup): the scripts, `install.ps1` and `upgrade.ps1` ignore the Windows settings `PGHOSTADDR` and `PGSERVICE`.

A copy that failed is still on the server. Delete it before you try again: the script says how.

If your services really sign in as the administrator, name it with `-AppUser postgres` (`-u postgres` for `restore.sh`). Without that such a database ends in `do not start the services`.

A view in `public` that the administrator made also ends in `do not start the services`. The repair below clears it.

## A database restored with an older script

Use this for a copy restored before this check existed, or when the restore said `do not start the services`. It changes only who owns things. It does not change data, and running it twice does no harm.

**Not for a restore that ended with a red error** before any `RESULT` line. Delete that copy and restore again.

1. Stop the services. In PowerShell opened with "Run as administrator":
   ```powershell
   Stop-Service QtechEmsCollector, QtechEmsApi
   ```
2. Open the folder with the scripts, and write the name of the restored database instead of `<database>_restored`. You are asked for the `postgres` password. The commands you type by hand in steps 2 and 3 still follow `PGHOSTADDR` and `PGSERVICE`, which can send them to another server: clear both first, in this window, with `$env:PGHOSTADDR = $null; $env:PGSERVICE = $null`.
   ```powershell
   cd C:\ProgramData\QtecEMS\db\scripts
   & "C:\Program Files\PostgreSQL\17\bin\psql.exe" -X -q -At -h 127.0.0.1 -U postgres -d <database>_restored -f check-ownership.sql
   ```
   If the first line starts with `OK:`, nothing needs repair. `OK` covers the owner (and an obviously unfinished copy), not the version of the database. If the restore said `run the migrations first` or `newer than the software`, do not start them, even when this says OK: call the developer. Otherwise start the services (step 5).
3. Repair:
   ```powershell
   & "C:\Program Files\PostgreSQL\17\bin\psql.exe" -X -q -v ON_ERROR_STOP=1 -h 127.0.0.1 -U postgres -d <database>_restored -f repair-ownership.sql
   ```
   You should see `owner is now ems`. If it says `cannot tell which login the application uses`, add `-v app=ems` to the command (use your login name).
4. Run the check of step 2 again. It must print `OK: everything belongs to the application login ems`. If it does not, keep the services stopped and call the developer.
5. Start the services:
   ```powershell
   Start-Service QtechEmsApi, QtechEmsCollector
   ```

On a PC where `C:\ProgramData\QtecEMS\db\scripts` has no `check-ownership.sql` yet, copy the two `.sql` files from a newer release into a folder and run the commands there.

## Testing the restore scripts (for developers)

`db/tests/test-restore-ownership.sh` restores throwaway databases and fails if the result could not run the services. CI runs it for `restore.sh`. `db/tests/restore-scripts.Tests.ps1` (Pester, no database) tests `backup.ps1`, `restore.ps1` and `verify-restore.ps1` with stand-in tools; run it by hand with `Invoke-Pester db\tests\restore-scripts.Tests.ps1`. To test `restore.ps1` against a server, run the first script by hand on Windows (Git Bash):

```sh
export PGPASSWORD=...   # typed or read from a private file, never written into a script
ADMIN_DSN=postgres://postgres@127.0.0.1:5432/postgres RESTORE=ps1 bash db/tests/test-restore-ownership.sh
```
