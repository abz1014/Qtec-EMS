# After a restore: may the services be started?

A restored database must belong to the application login (usually `ems`). If it belongs to the administrator instead, the EMS looks fine at first: you can sign in. But no meter reading is saved, energy is not calculated, and the next upgrade fails.

## Restoring with the current script

`restore.ps1` checks this itself and ends with one of two lines.

| Last line | What to do |
|---|---|
| `RESULT: ready to start the services` | Go on. |
| `RESULT: do not start the services` | Do **not** start them. The line, or the lines above it, give the reason. For a wrong owner, follow the repair below. For `run the migrations first`, `this database is newer than the software` or `stopped half way`, call the developer. |
| Any red error, or no `RESULT` line at all | Do **not** start the services. The copy may be only half restored: send the whole screen to the developer. |

If it stops with `these database logins do not exist on this server`, nothing was restored. This happens on a new PC. Run the installer first (it creates the logins), then run the restore again. If a name in the message is not one the installer creates, call the developer.

The restore must be run as the PostgreSQL administrator (`postgres`).

## A database restored with an older script

Use this for a copy restored before this check existed, or when the restore said `do not start the services`. It changes only who owns things. It does not change data, and running it twice does no harm.

1. Stop the services. In PowerShell opened with "Run as administrator":
   ```powershell
   Stop-Service QtechEmsCollector, QtechEmsApi
   ```
2. Open the folder with the scripts, and write your database name instead of `ems_site`. You are asked for the `postgres` password.
   ```powershell
   cd C:\ProgramData\QtecEMS\db\scripts
   & "C:\Program Files\PostgreSQL\17\bin\psql.exe" -X -q -At -h 127.0.0.1 -U postgres -d ems_site -f check-ownership.sql
   ```
   If the first line starts with `OK:`, stop here: nothing needs repair. Start the services (step 5).
3. Repair:
   ```powershell
   & "C:\Program Files\PostgreSQL\17\bin\psql.exe" -X -q -v ON_ERROR_STOP=1 -h 127.0.0.1 -U postgres -d ems_site -f repair-ownership.sql
   ```
   You should see `owner is now ems`. If it says `cannot tell which login the application uses`, add `-v app=ems` to the command (use your login name).
4. Run the check of step 2 again. It must print `OK: everything belongs to the application login ems`. If it does not, keep the services stopped and call the developer.
5. Start the services:
   ```powershell
   Start-Service QtechEmsApi, QtechEmsCollector
   ```

On a PC where `C:\ProgramData\QtecEMS\db\scripts` has no `check-ownership.sql` yet, copy the two `.sql` files from a newer release into a folder and run the commands there.

## Testing the restore scripts (for developers)

`db/tests/test-restore-ownership.sh` restores throwaway databases and fails if the result could not run the services. CI runs it for `restore.sh`. For `restore.ps1` run it by hand on Windows (Git Bash) against a test server:

```sh
export PGPASSWORD=...   # typed or read from a private file, never written into a script
ADMIN_DSN=postgres://postgres@127.0.0.1:5432/postgres RESTORE=ps1 bash db/tests/test-restore-ownership.sh
```
