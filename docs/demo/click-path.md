# Demo click path (10 minutes)

For a sales person. Plan item B-7. Everything here is on `main` and was walked through by hand against the demo data set described below. Site name, load names and every number are neutral demo values: the EMS works with any meter, and the names only make the story easy to follow.

## The story in one minute

"Demo Plant" is a factory with one incomer and seven loads (two production lines, compressors, HVAC, lighting, water pumps, a warehouse). It has 35 days of history and live data on screen, and these things have happened:

- Energy: about 14,000 kWh a day on a working day, less at the weekend.
- Cost: time-of-use tariff, peak hours 18:00 to 22:00.
- Losses: the incomer reads about 5 % more than the loads add up to. That gap is the loss the plant pays for and cannot see.
- Demand: on a recent afternoon (the peak day) the plant came within a few percent of its 1,100 kW contract demand (MDI). One alarm was raised and acknowledged.
- Data health: on the day before the seeding command ran, the Compressors meter lost communication for 3 hours 20 minutes (3.3 h). The gap is flagged, not hidden.
- Alarms: a voltage dip, a low power factor on the Compressors, the demand alarm and the communication loss are in the history. The Compressors power factor is low right now (live alarm).

## Before the audience arrives (not timed)

The owner prepares this once, on the demo PC. Commands are in "How to load the story" below. Check these things:

1. The seeding window is open and says "Follow mode ... Press Ctrl+C to stop". It keeps the meters live. If you close it, the meters go "offline" after a minute.
2. The API is running with login on, and you are signed in (any role works, a viewer can download reports).
3. **Wait about 5 minutes after "Follow mode" appears and the API is up before you open the Alarms screens.** The alarm engine needs a few minutes of live readings after a start: every start of the API writes a short system row "Alarm evaluation paused" (it clears after seconds and stays in History), and the live power-factor alarm is raised after its delay of about a minute. On the test PC it had settled after about 4 minutes; keep the 5-minute wait as the margin. Running the seeding command again while the API stays up is safe: the live feed is served again at once, with the story values for the moment, while the data is rewritten, so the API sees all 8 meters online and raises no new alarm (tested: 15 alarm rows before and after). Do not leave the seeding window stopped for long while the API is up: while the feed is gone the API raises "Live data source unavailable", and when the feed returns it raises and clears a "Communication loss" alarm for each of the 8 meters within seconds. Those rows stay in History, unacknowledged, and you would see 8 extra rows. If it happened, reload the story into a fresh database or stop the API first, run the seeding command, then start the API again.
4. Use Chrome, window about 1440 px wide, page zoom 100 %.

Top bar to know: site name, alarm counters (red = high, amber = medium, blue = low), meter health in %, clock.

## The click path

| # | Time | Screen | What to click | What the audience should notice |
|---|------|--------|---------------|---------------------------------|
| 1 | 0:00 - 1:00 | **Dashboards**, Plant Summary (the page you land on) | Nothing yet. Point at the tiles. | One page for the whole plant: carbon, energy this week against last week, and the cost split (off-peak, peak, demand charge, fixed charge). Say: "energy, cost and carbon from the same meters". Ignore the Weather tile (it needs a site location, not part of this story). The Compressors outage is not shown here; it is shown in step 7 (Data Health). If an orange "Energy data is incomplete" note shows on a tile, it is not about the Compressors; it can appear while the newest hour of the incomer is still being summarised. Reload after a few minutes. |
| 2 | 1:00 - 2:30 | **Dashboards**, left list, "7 - Plant - Sankey Diagram" | Click the list item. Wait a second for the chart. | Energy flows from the incomer to the areas and loads. The red band at the bottom is "Unmetered / losses", about 5 %. Read the footer line: incomer = metered areas + unmetered/losses. Say: "the balance never hides the difference". The area and its one meter are both called "Warehouse", so the chart shows "Warehouse (2)" for one of them; just say "the warehouse". |
| 3 | 2:30 - 4:00 | **Diagrams**, One-line Diagram | Click **Diagrams** in the top bar. Hover over the **Main incomer** meter (the box shows status, power, voltage, current, power factor and energy this shift). Click that meter. | The plant from the utility and transformer down to every meter, with the bus voltage. Each meter shows power, current and energy this shift; power and current are live. Compressors has a coloured frame and a priority letter for its alarm, with the alarm in words under it. Breakers are green with the note "Position not monitored": say that their position is not read. The box "Recent Voltage Alarms" shows the last voltage alarm. |
| 4 | 4:00 - 5:00 | Device page of Main incomer | Click the tab **Energy & Demand**. | Energy today and this month, **peak demand this month** against the contract MDI (1,100 kW). Say: "this is the number the contract is measured against". Other tabs (Volts / Amps, Power Quality, Logs, Setup) exist; do not open them unless asked. |
| 5 | 5:00 - 6:00 | **Trends**, "5 - Demand vs MDI" | Click **Trends**, then the list item "Demand vs MDI". Open the period list at the top left and choose **Last 7 Days**. | A daily peak line and the red dashed contract line. One day (the peak day) rises almost to the line; the Sunday is low. Say: "you see it before the utility bill does". |
| 6 | 6:00 - 7:30 | **Alarms** | Click **Alarms**: the Active list shows the live power-factor alarm on the Compressors. Click "3 - History" in the left list. | Active versus history. History (Last 30 days, all states) lists six rows once the API has run for a few minutes: the four story alarms (communication loss 3.3 h, red H; demand above limit, M; voltage low on phase L2, red H; an earlier low power factor, L), the live power-factor alarm on the Compressors (the top row, state "Active", not acknowledged), and one short grey "System - Alarm evaluation paused" row (state "Cleared", not acknowledged). The API writes that grey row every time it starts; it is not part of the story, say "that is the system noting its own start". The Active list shows only the live power-factor alarm. Each story alarm has the value against its limit and a duration. Acknowledged alarms show a tick. To show the voltage dip, click the blue meter name **Main incomer** on the voltage row: the device page opens. Click its **Logs** tab: the same events are listed for this meter (voltage 204.0 V two days before the run day, demand 95 %). Do not use the **Open trend** button on a row, and not the Trends item "2 - Site Voltages L-N", for now: with the seeded hierarchy (the incomer sits under the transformer, so no meter is the site total) they open an empty chart saying "No site total meter configured". |
| 7 | 7:30 - 8:30 | **Reports**, "4 - Data Health" | Click **Reports**, then "4 - Data Health" in the left list. Open **Preset**, choose **Yesterday** (the outage is on the day before the seeding command ran, so use Yesterday only if you seeded today; otherwise pick that day with a custom range). Click **Generate report**. | Average availability and one meter at about 86 % (Compressors): "the meter was out for 3 hours 20 minutes, and the system says so instead of guessing". Everything else is 100 %. |
| 8 | 8:30 - 9:30 | **Reports**, "1 - Energy Usage" | Click "1 - Energy Usage". Keep Last 30 Days and Day. Click **Generate report**. Then **Download** and choose **PDF (A4)**, later **Excel (.xlsx)**. | Total kWh, cost in PKR and carbon in one report, branded for print. The PDF and the Excel file download in a few seconds. Open the Excel file: same numbers. |
| 9 | 9:30 - 10:00 | **Saved Reports** | Click **Saved Reports**. | "Recent files": every PDF and Excel file made, kept 90 days, download again with one click. |

Optional if there is time left (not counted in the 10 minutes): **Setup > Tariff** (gear icon, then Tariff) shows the peak window 18:00 to 22:00, the rates in PKR and a cost preview for last month; **Setup > Hierarchy** shows how meters are placed under areas (the user decides, the EMS does not assume).

Not shown on purpose: retirement dates and "partial totals" notes are not part of this path, and the Weather tile needs a site location.

## If something goes wrong

| What you see | What to do |
|--------------|------------|
| Meters show "Offline", power is "-" | The seeding window was closed or stopped. Start the same command again (step 3 below). It rewrites the whole story first, so the meters stay offline for about 1 to 2 minutes (about 1 minute of work measured on the test PC), then come back. Refresh after "Follow mode" is printed. If you start a second copy while the first is still running, the second refuses to start and writes nothing. |
| Alarm counter shows a red 1 and an alarm "Live data source unavailable" | Same cause, the live feed was interrupted. It clears by itself after the feed is back; click Acknowledge if you want it gone. |
| A chart says "Loading" for a long time | Refresh the page once. Do not click around while it loads. |
| Download does nothing | You are not signed in, or the browser blocked the download (allow it for the site, click again). Files made earlier are under Saved Reports, "Recent files". |
| Data is a day old or the "this month" numbers look small | The data set ends when the seeding command was run. Run the seeding command again before the demo (about 1 to 2 minutes, safe to repeat). On the first days of a month the monthly peak is small because the month is young. |
| The page shows the wrong site | Use the site name in the top bar to pick "Demo Plant". |
| Anything else | Do not debug in front of the client. Go to Diagrams > One-line Diagram, it is the most robust screen, and note the problem for the owner. |

## How to load the story (owner, once; again before a demo)

The generator is `tools/demo/seed-demo-story.mjs`. It writes only to the database you name, never to a default. It needs the database schema at version 16 or newer (see `tools/demo/README.md` and `db/scripts/apply-migrations.ps1`) and a built checkout (`pnpm install`, `pnpm -r build`).

0. Only if you have no demo database yet: create an empty one and apply the migrations (the first migration creates the TimescaleDB extension, which needs a superuser, so use the `postgres` login; the password is read from a file into `PGPASSWORD` without being typed or shown; the file holds only the password, readable only by you as in step 1):

   If `PGHOSTADDR` or `PGSERVICE` is set on this PC, a `psql` command typed by hand goes to another server than the one in it: clear both first, in the same window, with `$env:PGHOSTADDR = $null; $env:PGSERVICE = $null` (see [restore-ownership.md](../ops/restore-ownership.md)).

   ```powershell
   $env:PGPASSWORD = (Get-Content "$env:USERPROFILE\.qtech-ems\pg-superuser.txt" -Raw).Trim()   # prints nothing
   & "C:\Program Files\PostgreSQL\17\bin\psql.exe" -h 127.0.0.1 -p <port> -U postgres -d postgres -c "CREATE DATABASE <demo database name>"
   .\db\scripts\apply-migrations.ps1 -Dsn postgres://postgres@127.0.0.1:<port>/<demo database name> -Direction up
   Remove-Item Env:PGPASSWORD
   ```

   To make `pg-superuser.txt` without typing the password into a command: run `notepad "$env:USERPROFILE\.qtech-ems\pg-superuser.txt"` (create the `.qtech-ems` folder first if it does not exist), type the password as the only line, save, close Notepad, then lock the file like step 1: `icacls "$env:USERPROFILE\.qtech-ems\pg-superuser.txt" /inheritance:r /grant:r "$($env:USERNAME):(R,W)"`. When step 0 is done, the `Remove-Item Env:PGPASSWORD` line has cleared the password from that window; still close the window, and delete the file if you do not need it again.

   The server must have the TimescaleDB extension installed. An existing demo database only needs to be at schema version 16 or newer.

1. Make a file only you can read, for example `%USERPROFILE%\.qtech-ems\demo-story.env`, with one line (the password stays in this file, never on a command line), then remove everybody else's access to it:

   ```
   DATABASE_URL=postgres://<user>:<password>@127.0.0.1:<port>/<demo database name>?sslmode=disable
   ```

   ```powershell
   icacls "$env:USERPROFILE\.qtech-ems\demo-story.env" /inheritance:r /grant:r "$($env:USERNAME):(R,W)"
   ```

   The flag is called `--dsn-file`, not `--env-file`, on purpose: Node itself reads `--env-file` and would print its own error for a wrong path.

2. Make a login if you do not have one yet (it only needs the database, so do it before the API starts). Set `DATABASE_URL` from the file, then add the admin user (the password comes from a file or a hidden prompt, never from an argument):

   ```powershell
   $env:DATABASE_URL = (Get-Content "$env:USERPROFILE\.qtech-ems\demo-story.env" | Where-Object { $_ -like 'DATABASE_URL=*' }) -replace '^DATABASE_URL=', ''
   $env:EMS_ADMIN_PASSWORD_FILE = '<file with the password>'
   .\tools\demo\seed-demo.ps1 -Site demo-plant -Steps Admin
   ```

3. Load the data and keep it live. In a PowerShell window in the repo, leave it open for the whole demo:

   ```powershell
   node tools\demo\seed-demo-story.mjs --dsn-file "$env:USERPROFILE\.qtech-ems\demo-story.env" --confirm-db <demo database name> --follow
   ```

   `--confirm-db` must be the database name written in the file; the run stops with nothing written if it differs. It takes about 1 to 2 minutes (about 1 minute measured), then prints a "Story summary" and says "Follow mode". Running it again gives the same data (it replaces its own demo rows; the same `--end <time>` gives identical results). Without `--follow` it writes the history and stops, and the live tiles stay offline.

   It creates the site `demo-plant` and meters `dm-01` to `dm-08`, and refuses to run on any site that already exists unless the script itself created it (it sets a marker, `demo_story_marker`, on the site it creates, and every meter must be `dm-NN`). A real site, even an empty one, is never renamed, rewritten or given meters: pick a new `--site`. Hierarchy, contract MDI, emission factor, events, alarms and counters are written only for `demo-plant`. Two things are database-wide and are stated here on purpose: (a) the interval-energy recompute (`ems_compute_energy`) has no meter filter, so for the story window it recomputes the energy of every counter meter in the database (the result for other meters is the same numbers computed again; the way energy is calculated is not changed), and (b) the aggregate refresh is limited to the story window. Do not run it against a database where a recompute of the last 35 days of energy is not acceptable. Only one copy can run per database. The tariff is shared by the whole database: it is written only when none exists (add `--overwrite-tariff` to replace it). The tariff the API reads is tariff version 1 (migration 0019), so the seed writes and compares version 1 and keeps the old `tariff_doc` setting in step; with `--overwrite-tariff` it refuses when the database has more than one tariff version. It also sets the contract demand (1,100 kW) and the emission factor (0.45) of the demo site.

4. Start the API with login on, pointing at the live feed of step 3. The feed listens on `127.0.0.1:9108` like the real collector. If the port is taken (a real collector), step 3 stops before it writes anything; add `--live-port 9109` to step 3 and add `-LiveUrl http://127.0.0.1:9109/live/stream` to the command below (a different port changes what this API reads: it then reads the story feed, not the collector). **Warning: stop any other API on this database first** (for example the D-1 Windows service). Two APIs on one database run two alarm engines: every alarm would be raised twice and the counters would be wrong. Also stop the real collector if it writes meters into this database, or at least do not point the API at it. Use a **second** PowerShell window (the first one is busy keeping the feed live; use a third one for the login command of step 2 if you run it later):

   ```powershell
   $env:DATABASE_URL = (Get-Content "$env:USERPROFILE\.qtech-ems\demo-story.env" | Where-Object { $_ -like 'DATABASE_URL=*' }) -replace '^DATABASE_URL=', ''
   .\tools\demo\start-loopback-demo.ps1 -Port 3118 -Auth on
   ```

   Open `http://127.0.0.1:3118`, sign in, pick "Demo Plant" in the top bar if it is not shown.

To stop: Ctrl+C in each window. The data stays; only the live feed stops.

## Mock mode

`pnpm --filter @qtech-ems/web dev:mock` uses its own, older fixture (a different site, other load names, 1,100 kW contract, same tariff and peak hours). It is not this story and this path does not apply to it. Making the mock tell the same story is a separate, optional change (it drives the fidelity and QA baselines) and was left alone.
