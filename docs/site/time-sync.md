# Time sync

Plain rule: the EMS PC clock must be right and must stay right. The EMS stamps every reading with the PC's clock, not the meter's.

Status: **Proposed (awaiting owner/engineer confirmation)** (register line "Time sync", and N-9 for meter clocks). The Windows commands below are standard Windows tools. The EMS facts come from `docs/collector-design.md` section 9 and `edge/collector/internal/clockwatch/clockwatch.go`.

## 1. Why correct time matters

- **Tariff periods.** Peak and off-peak hours are cut by clock time. A PC that is 20 minutes off books energy into the wrong period and the cost is wrong.
- **Demand intervals.** Peak demand is found in fixed 15-minute slots aligned to the clock. A wrong clock shifts the slots.
- **Alarms.** The time on an alarm, and how long it lasted, come from the clock. Wrong time makes it hard to match an alarm to what happened on the plant.
- **Daily values.** Daily totals use the site's day (site time zone). The first release supports Pakistan time only (UTC+5, no daylight saving; decision OD-10 in docs/decisions.md).

## 2. What the EMS does with time (facts)

- Each reading is stamped with the **collector PC's clock when the answer arrived**, in UTC, to the millisecond. The meter's own clock is not used for stamping.
- The site time zone is set in the collector configuration (`site.timezone`, example value `Asia/Karachi`).
- **Clock watch:** every 5 seconds the collector compares how far the wall clock moved with how far the PC's steady timer moved. If they differ by more than 2 seconds, it writes the warning `system clock jump detected` to the collector log and records a `clock_jump` event (with the size of the jump in milliseconds) in the database.
- What the EMS does **after** a jump: the readings keep the stamps of the PC clock as it was. The design note says the event exists so a later phase can discount the affected window. In the code read for this page, nothing uses the event to correct energy or demand, and no alarm is raised for it. So: the jump is recorded and logged, nothing is corrected automatically. **To be confirmed** by the owner/engineer: whether a jump should raise an alarm or flag the affected energy.
- Treat any `clock_jump` entry as a reason to look at the numbers of that period (see [../runbooks/numbers-look-wrong.md](../runbooks/numbers-look-wrong.md), step 6).

## 3. Where the EMS PC gets its time

Proposed (awaiting owner/engineer confirmation):

- PC on a domain: use the domain's time (the domain controller).
- PC with internet access: a public time server.
- Isolated network: the client's own time server or a local time source. `[FILL IN: time source for this site]`.
- Do not change the clock by hand to "fix" a few minutes while the EMS is running; let Windows correct it slowly, or stop the collector first.

## 4. Check Windows time sync

Run in PowerShell (Administrator for the changes):

```powershell
w32tm /query /status          # Source must be a time server, not "Local CMOS Clock"; last successful sync should be recent
w32tm /query /source          # which server is used
w32tm /query /configuration   # settings (type NTP or NT5DS)
w32tm /stripchart /computer:<time-server> /samples:5 /dataonly   # how far off the PC is (needs the server name)
```

To set a time server and force a sync (the server name is a blank for the site: `[FILL IN: time server]`):

```powershell
w32tm /config /manualpeerlist:"<time-server>" /syncfromflags:manual /reliable:no /update
Restart-Service w32time
w32tm /resync
```

Pass: source is the intended time server, last sync is recent, offset is under 1 second (the same check the soak test uses, docs/soak-test-2a.md).

Look for past jumps:

```powershell
Select-String -Path C:\ProgramData\QtecEMS\logs\collector.log -Pattern 'clock jump' | Select-Object -Last 10
```

## 5. Meter clocks

The EMS does not use meter clocks for stamping, but the meter's own demand and logs do. Proposed (N-9): set the meter clocks at commissioning, use the same demand method and interval on every incomer of one bill, and check the drift monthly. How the EMS reads the meter time is not covered by this page (**to be confirmed**).

## 6. Site values and checks (fill in)

| Item | Value |
|---|---|
| Time source | `[FILL IN]` |
| Checked by / date | `[FILL IN]` |
| Offset measured at commissioning | `[FILL IN]` |
| Time zone setting | `[FILL IN]` |
| Who checks monthly | `[FILL IN]` |
