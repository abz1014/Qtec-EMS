# Office pre-setup: design note

Status: **proposal only. Nothing here is built, scheduled or approved.** The owner approved writing this note (2026-12-18, part 2, answer 15). Any work that follows from it needs the owner's yes first.

## The idea

Before the edge device leaves the office, Qtec and the client agree the plant's hierarchy and meter list, and the software is set up with it. The site engineer then connects the meters and checks them, instead of building the plant from scratch. A full on-site wizard may come later.

## The flow

| Step | What happens | Who |
|---|---|---|
| 1. Collect | Client fills in the meter schedule (Excel) | Client's electrical engineer, helped by Qtec |
| 2. Build | The office PC or edge device is installed and loaded from the schedule | Qtec office engineer |
| 3. Values | Limits, tariff, shifts and supply types are entered | Qtec office engineer, from the client's figures |
| 4. Lock | Both sides agree the plan; it gets a version number and is locked | Qtec and client representative |
| 5. Ship and connect | Device is installed, meters are wired to it | Site engineer |
| 6. Check | Each meter is checked with the commissioning tool | Site engineer, client representative signs |
| 7. Record differences | Anything changed on site is written down as a deviation | Site engineer |
| 8. Hand over | Commissioning report and as-built list go to the client | Qtec |

## The meter schedule

One Excel file per site, one row per meter. The filled file holds client details, so it must never go into the code repository.

| Column | Example (made up) | Note |
|---|---|---|
| Meter ID | `mtr-03` | Fixed for the life of the position. History is stored under it, so it stays when a meter is replaced |
| Panel | Panel A | Becomes an area in the hierarchy |
| Feeder | Compressor | Becomes a feeder |
| Meter role | Incomer / feeder / sub-meter | An incomer is the total of its level |
| Supply type (incomers only) | Utility / Generator / Solar | Only Utility counts for billing demand |
| Meter model | PM5500 series | Selects the register template |
| Wiring | 3-wire / 4-wire | Decides which readings are shown |
| CT ratio | 800/5 | |
| PT ratio | 400/400 (direct) | |
| Line | Line 1 | One RS-485 line or one network device |
| Gateway or serial port | `192.0.2.10:502` or `COM3` | With baud, parity and stop bits for serial |
| Unit ID | 3 | 1 to 247, unique on its line. 255 is also accepted for direct network (Modbus TCP) meters |
| Expected serial number | 0000000000 | From the meter label or delivery note; may be blank until site |

Checks to make when the file is read: unique meter IDs; unique unit ID per line; each gateway belongs to one line only; a known template; a supply type on every incomer; no energy counted twice. A bad row is refused with its row number and nothing is loaded.

## What exists today and what is missing

Checked against `main` at `a0d85578`. "Open" means an open pull request or work in progress, not yet on `main`.

| Step | Today | Missing |
|---|---|---|
| Meter list | Meters are typed by hand into the collector's `site.yaml` (connections, unit ID, template, name). `collector.exe validate` checks it and refuses a duplicate gateway or serial port | No Excel import. No fields that are read for CT, PT or expected serial (each device has a free `meta` list that could hold them) |
| Register templates | One template: PM5500 series | Each other meter model needs a tested template. CT, PT, serial number and wiring mode registers are not filled in for PM5500 until the bench check |
| Hierarchy | Setup > Hierarchy: build by hand, or import and export a JSON file; every save is kept as a revision with history and restore. There is also a command-line import. Meters reach the database from `site.yaml` when the collector runs | Nothing builds the hierarchy from a schedule. No Excel import. No "agreed and locked" state |
| Meter settings | Per meter: rated current, nominal voltage, rated kVA, wiring | Must be typed one meter at a time. The per-meter "Max kW" for the bad-reading guard is decided but not built, and commissioning sign-off needs it (I-2) |
| Install | The installer accepts a finished `site.yaml` and checks it before changing anything | Nothing produces that file from the schedule |
| Lock and version | Hierarchy revisions, dated tariff versions, dated shift changes, audit log | No single version of "the plan", and nothing can be locked |
| Site checks | `collector.exe dump` and `commission` check one meter at a time, read-only, with the collector stopped. Results can be saved as text or JSON and turned into PDF and Excel. #322 (open) adds PASS / INCOMPLETE / FAIL and required and optional checks | Does not compare with expected serial or CT/PT. Nominal voltage is typed on each run. No "check all meters" run and no single site report |
| Deviations | None | No record of as-planned against as-built |

## Site checks and the commissioning report

The existing commissioning tool stays the only checker. In the plan it would:

1. take each meter's expected values (serial, CT, PT, wiring, nominal voltage) from the locked plan;
2. show expected and found side by side, with the existing column for the value on the meter's screen;
3. produce one site report: a summary table of all meters, then each meter's detail, then the deviations and the sign-off. Sign-off is not allowed until every meter has its Max kW set (I-2, 2026-12-17); the current tool does not check this.

Until the PM5500 register numbers are confirmed on the bench, serial number, CT/PT and wiring mode cannot be read, so those meters end INCOMPLETE (with #322). The engineer can still write the screen values on the report.

## Changes on site: deviations

The locked plan is never overwritten. A change on site creates an entry:

| Field | Example (made up) |
|---|---|
| Meter ID | `mtr-03` |
| What | Unit ID |
| As planned | 3 |
| As built | 13 |
| Why | ID already used by another device on the line |
| Who and when | Engineer name, date |

Meters added, removed or not connected are entries too. The report prints the list. A wrong CT ratio is a deviation and also a warning, because readings may need the meter's own setup corrected.

## Values to enter in the office

| Value | Where today | State |
|---|---|---|
| Contract maximum demand (MDI), CO2 factor | Setup > Site settings | On `main` |
| Normal voltage (L-N and L-L), voltage tolerance and unbalance, frequency and tolerance, current unbalance, minimum PF, MDI warning level | "Limits and targets" page | Approved, being built. Until entered, the built-in default is used and marked "default, not set for this site" |
| Max kW of each meter (bad-reading guard) | None | Decided, not built. Formula (Q5): sqrt(3) x line voltage x CT primary, for example 554 kW for an 800/5 CT at 400 V, never set near normal load. Until entered, the fallback in I-2 applies and Setup is to show "Max kW not set". Commissioning sign-off is not allowed until it is set (I-2, 2026-12-17) |
| Demand interval (15 or 30 min) and method | Setup > Site settings | Open (#325). Take it from the utility meter or the bill |
| Supply type of each incomer | Setup > Hierarchy | Open (#325) |
| Tariff: rates, peak hours, MDI charge, fixed charge | Setup > Tariff, with dated versions | On `main`. PKR only. It has no PF limit or penalty field |
| Production day start and shifts | Setup > Production day, dated | On `main` |
| Time zone | `site.yaml` (`site.timezone`) | On `main`. The first release is Pakistan time only (OD-10, 2026-12-14), and parts of the software assume it |
| Bill dates | None | Waits for plan item F-4 |
| Users and roles; alarm rules | Setup > Users; Setup > Alarms | On `main` |

Values that nobody can supply stay empty and are listed in the plan as "to be confirmed on site". Nothing is guessed.

## Smallest useful first version

Aim: no hand-typing of the meter list, and a written record of what changed.

1. A fixed Excel template for the schedule.
2. One office command that reads it, checks it and writes: the collector's `site.yaml`, the hierarchy JSON for the existing import, and a plan file with a version number, date and fingerprint (hash).
3. "Lock" means: the client signs a printed copy showing that version and fingerprint. A change makes a new version.
4. One compare command after site work: plan file against the live meter list and hierarchy, printing the deviations. The engineer adds the reason.

The Excel library is already part of the API, so no new dependency is expected. The commissioning tool is used as it is today; limits and tariff are typed into Setup by hand.

## Later steps

| Step | Adds |
|---|---|
| 2 | Commissioning takes expected values from the plan and flags differences |
| 3 | One site report for all meters, with deviations and sign-off |
| 4 | A plan page in Setup: upload the schedule, lock, list deviations, stored in the database with the audit log |
| 5 | On-site wizard: connect, test and accept meter by meter in the browser |

## Open questions for the owner

| # | Question | Suggestion |
|---|---|---|
| 1 | Who fills in the schedule? | Qtec fills it with the client's engineer during the survey; the client signs it |
| 2 | What exactly is "locked"? | Signed version and fingerprint in the first version; enforced by the software only in step 4 |
| 3 | May the site engineer change the plan on site? | Yes, but every change is a deviation with a reason; the client signs the list at handover |
| 4 | I-2 stands: no sign-off until Max kW is set. Can a site be handed over with other INCOMPLETE items? | Yes, if each open item is listed and signed, with a date to close it |
| 5 | Should a CT or PT ratio that differs from the plan be FAIL? | Yes |
| 6 | Should a serial number that differs be FAIL? | A warning and a deviation: a swapped meter can be correct |
| 7 | What if the serial number is not known in the office? | Leave it blank; the value found on site is recorded as as-built |
| 8 | Should the edge device be tested in the office with the simulator? | Yes, for the screens and reports; use a separate test database so no test data reaches the client |
| 9 | Should the client see the hierarchy before shipping? | Yes, as a printed tree with the schedule, in the signed plan |

## To check before building

- How meters that are configured but not yet connected look in the office: they may raise offline alarms or show as disabled or retired. The office steps must avoid leaving false history on the device.
- The hierarchy refuses a meter that is not yet in the database, and meters get there only when the collector runs with `site.yaml`. So the office steps are: install, run the collector once, then import the hierarchy.
