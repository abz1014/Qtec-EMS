# Numbers look wrong

## Symptom

A kWh, kW, voltage, current, cost or demand value on a screen or report does not match what you expect or what the meter's own display shows.

## Checks

Work through these in order. Stop at the first one that explains it.

1. Compare with the meter's own display at the same moment. A small difference of a few seconds of lag is normal. Take a photo of the display and write the time.
2. Is the meter online and fresh? See [one-meter-offline.md](one-meter-offline.md). A gap or stale value is not a wrong value.
3. Is the meter set up the way the EMS expects? A wrong CT ratio or PT ratio in the meter, a wrong wiring type, or the wrong template for the meter model gives values that are consistently off by a factor. Use the checklist in [../ops/hardware-validation.md](../ops/hardware-validation.md) (a general check for any meter model, with the PM5560 as the first example).
4. Check the meter template in `site.yaml` (`template:`) matches the real meter model, and the meter's Modbus address matches `unit_id`.
5. Check the meter is assigned to the right place in Setup > Hierarchy. A meter that is "Unassigned" is not counted in any area. The site total uses the meters chosen for it; a parent and its child meter are never added together.
6. Check the time zone and clock. The site time zone is in `site.yaml` (`site.timezone`) and the PC clock should be right. Daily values use the site's day. A clock jump is written to the collector log as `system clock jump detected` (and recorded as a `clock_jump` event in the database):

   ```powershell
   w32tm /query /status
   Select-String -Path C:\ProgramData\QtecEMS\logs\collector.log -Pattern 'clock jump' | Select-Object -Last 10
   ```

7. Energy gaps: energy is computed from the meter's counter. After a communication gap, a meter reset or a counter roll-over the interval is marked as gap, reset or rollover (status 1, 2, 3 in `energy_1m`) instead of being guessed.
8. A total that is too low: an energy counter jump above the meter's Max kW limit is held out of every total until someone reviews it. Look at the list (`SELECT * FROM energy_held_open;`). If the meter really runs that high, its Max kW is missing or too low; entering it does not release what is already held, which needs a review. The list can only be cleared on screen with the review API (MK-3) and the review screen (MK-5).
9. Check the cost and emission factor settings (tariff, kgCO2e/kWh) in the settings pages.

## Fix

- Fix the setting that is wrong (meter CT/PT, template, address, hierarchy, time zone, tariff). If you edit `site.yaml`, run `collector.exe validate -config <path>` and restart `QtechEmsCollector`.
- Past data already stored is not rewritten automatically. Do not edit database tables by hand.
- Log line 'buffered counter rows could not be converted': free disk space, then restart the collector once. If it comes back, call the developer. Do not delete `buffer.db`.
- Re-check against the meter display after the fix.

## When to escalate

- The difference is a steady factor (for example 1.73, 10, 100, 1000) and the meter settings are right.
- Energy goes down, jumps up, or has a big gap with no outage.
- Numbers on reports differ from the screens.
- Always send: meter id, time, the value shown, the value on the meter display, and a photo.
