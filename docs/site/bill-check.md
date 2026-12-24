# Bill check sheet

Plan item F-4. This page is for the plant engineer. It compares the EMS with the utility bill, so that both sides know what "matching" means before the pilot.

**This repository is public.** Keep filled-in sheets, bills, client names, account numbers and meter numbers in the client's own records. Never put them in this repository. Every number on this page is made up.

There are two separate checks:

| Check | Question it answers | Needs our meters? |
|---|---|---|
| Rules check (section 2) | Does our calculation give the same money as the bill, from the bill's own quantities? | No |
| Meter check (section 3) | Do our meters count the same energy and demand as the utility's meter? | Yes |

## 1. What to collect

- [ ] One normal monthly bill.
- [ ] One bill with a power factor penalty.
- [ ] One bill from a month when the rates changed.
- [ ] The sanctioned load: `[FILL IN: kW]`.
- [ ] Where the utility's meter sits: `[FILL IN: 11 kV side / low voltage side]`.
- [ ] Where our meter sits: `[FILL IN: 11 kV side / low voltage side]`, and on which incomers.
- [ ] The table of seasons and peak hours, as the utility applies them to this connection.
- [ ] The date and time the utility read its meter, at the start and at the end of each bill, if known.
- [ ] Is the client on the incremental-consumption package (extra units at a different price)? `[FILL IN: yes / no]`. If yes, the EMS cost will not match the bill without it.

Cover the names and account numbers before a copy of a bill is sent to anyone.

## 2. Rules check (waits for the calculation program)

**This step cannot be run yet.** The bill calculation program is still being built (job B4) and is not merged. Do it when it is. The amount of the power factor penalty also waits until a real bill shows the rule; until then it says "penalty rule not set", with no amount.

When it is ready:

1. Type in the bill's own quantities: peak and off-peak kWh, MDI in kW and kvarh, with the bill's dates and rates and the sanctioned load.
2. Compare each line of the result with the same line on the bill: off-peak energy, peak energy, demand charge, any fixed charge and any power factor penalty.
3. Leave taxes and fuel adjustments out. The EMS does not calculate them.
4. If the client is on the incremental-consumption package (section 1), expect the money lines not to match, and write that on the sheet.

Allowed difference for money lines: **within 1 rupee per line**, using the bill's own quantities.

This proves the formula without using our meters. If a line is wrong here, correct the rules before looking at the meters.

## 3. Meter check

### Before you start

Check what the installed EMS version can do. In the current version:

- **Bill dates cannot be stored yet.** In Reports, choose "Custom range" and enter the dates yourself. The range is in whole days, Pakistan time, and includes both dates. The meter reading day belongs to the new bill, starting at midnight, so end the range on the day before the next reading day. Write down the dates you used.
- **Use "Custom range", not a named period.** A custom range runs from midnight at the start of the first date to midnight at the end of the last date. Named periods such as "Last month" are due to move to the 06:00 production day, so they will not match a bill that is cut at midnight. If the utility read its meter at another time of day, write that time on the sheet: it can explain part of the difference.
- **Do not judge MDI yet.** The demand calculation from the kWh counters is still being built. Until it is installed, the EMS demand can differ from what the utility records.
- **With several incomers on one bill**, the Demand / MDI report adds each meter's own peak. That can be higher than what one billing meter records, because the peaks need not happen at the same time.
- **The cost screens work on calendar months**, not bill dates, and have no power factor penalty line.

### Where to read the EMS numbers

Select only the incomers that the bill covers. Leave out generator and solar meters.

| Bill quantity | EMS report |
|---|---|
| kWh | Reports > Energy Usage, total energy |
| Peak and off-peak kWh | Energy Usage with "Hour" chosen under "Rollup", adding up the hours inside and outside the peak window. It covers at most 7 days at a time, so run the bill in parts. This report cannot split a peak window that starts or ends on a half hour; if the window does, write that on the sheet |
| MDI (kW) | Reports > Demand / MDI, peak demand (read "Before you start" first) |
| kvarh | Reports > Power Factor, add up the "Reactive (kvarh)" column. This is the "delivered" kvarh, taken as lagging (still to be confirmed in the hardware test), so compare it with the lagging kvarh on the bill |

On each report, read the "Data quality notes" and, on Energy Usage, the small text under "Total energy". "Unallocated energy: X kWh" there means a gap of more than 7 days, and that energy is **not** in the total. Write such lines, and any note about missing or incomplete data, on the sheet.

If the bill shows meter readings and a multiplying factor, compare with the final kWh and kW after the factor, not with the raw readings.

### How to work out the difference

    difference (%) = (EMS number - bill number) / bill number x 100

A minus sign means the EMS reads lower than the bill.

For monthly kWh and MDI the plan is **about ±3 %**. The exact figure is agreed with the client before the pilot: `[FILL IN: agreed %]`. For peak and off-peak kWh taken separately and for kvarh, record the difference, with no pass or fail until the first bill. Money lines are checked in section 2.

The difference is measured against the bill's figure. A difference exactly on the limit passes: exactly 3 % passes.

### Example (made-up numbers)

The MDI row shows the working only. Do not pass or fail a real MDI until demand from the kWh counters is installed.

| Quantity | Bill | EMS | Working | Difference | Result at ±3 % |
|---|---|---|---|---|---|
| kWh | 500,000 | 487,500 | (487,500 - 500,000) / 500,000 x 100 | -2.5 % | Pass |
| MDI (kW) | 1,100 | 1,040 | (1,040 - 1,100) / 1,100 x 100 | -5.5 % | Fail: find the reason |

## 4. Usual reasons for a difference

| Reason | What you see | What to check |
|---|---|---|
| Different bill dates | kWh is out, sometimes by about a whole day's use | The dates and times of the utility's readings against the dates you chose |
| Transformer losses (our meter and the utility's are on different sides of the transformer) | A steady difference every month. With the utility meter on the 11 kV side and ours on the low voltage side, the EMS reads lower | The meter positions in section 1, and which side each meter and its CTs are really on |
| A generator | The EMS reads higher if our incomer meter also sees generator power | Which meters were selected, and where the generator connects |
| Solar | The EMS and the bill differ if our meter and the utility's meter do not see solar power in the same way | Where the solar connects compared with both meters, and any exported energy |
| Missing readings | kWh or MDI is lower, or the report has a note about gaps or estimated energy | The report notes and the Data Health report |
| Wrong CT or PT ratio | The difference is large and is about the same percentage in every period | The ratio set in our meter against the CT and PT nameplates |

Do not change readings or settings only to make a number match. Find the reason first and write it down.

## 5. Sheet to fill in

One sheet for each bill. Keep the filled copy out of this repository.

| Item | Entry |
|---|---|
| Bill (normal / with PF penalty / rates changed) | `[FILL IN]` |
| Bill dates, from and to | `[FILL IN]` |
| Dates used in the EMS, from and to | `[FILL IN]` |
| Utility meter position (11 kV / low voltage) | `[FILL IN]` |
| Our meter position and incomers selected | `[FILL IN]` |
| Sanctioned load (kW) | `[FILL IN]` |
| Season and peak hours in this bill | `[FILL IN]` |
| Generator or solar running in this period | `[FILL IN]` |
| Notes shown under the EMS reports | `[FILL IN]` |

**Meter check**

| Quantity | Bill | EMS | Difference (%) | Allowed | Pass / fail |
|---|---|---|---|---|---|
| kWh, total | | | | `[agreed %, about 3]` | |
| MDI (kW) | | | | record only | no pass or fail until demand from the kWh counters is installed |
| kWh, peak | | | | record only | no pass or fail until the first bill |
| kWh, off-peak | | | | record only | no pass or fail until the first bill |
| kvarh | | | | record only | no pass or fail until the first bill |

**Rules check** (when the calculation program is ready)

| Bill line (PKR) | Bill | Our calculation | Difference | Allowed | Pass / fail |
|---|---|---|---|---|---|
| Off-peak energy | | | | within 1 rupee | |
| Peak energy | | | | within 1 rupee | |
| Demand charge | | | | within 1 rupee | |
| Fixed charge, if any | | | | within 1 rupee | |
| Power factor penalty | | | | within 1 rupee, once the penalty rule is set | |

Reasons found for any difference: `[FILL IN]`

Checked by (name): `[FILL IN]`  Date: `[FILL IN]`
