# Golden numbers

Ten small examples that protect the figures a client compares with the bill (plan item E-1). Each one can be
checked by hand. They run on a real PostgreSQL database in `apps/api/test/golden-numbers.e2e-spec.ts` (CI job
`api`), with the same number as below.

**If a test here fails, do not change the expected number to what the program now shows.** Work the sum below
again. If the sum is right, the program is wrong. If a rule has changed, the owner must have decided it: change
the sum, the test and `docs/decisions.md` together.

## Words used

- **kvarh**: reactive energy, which loads such as motors draw but which does no useful work (kWh is the useful
  energy).
- **Lagging**: reactive energy drawn by loads such as motors and transformers.
- **Leading**: reactive energy in the opposite direction, typically from capacitors.
- **MDI**: maximum demand, the highest demand (kW) in the billing period, which has its own charge on the bill.

## The rates and settings used

All times are Pakistan time, November 2026 (30 days). Peak hours are 18:00 to 22:00.

| | 1 to 20 November | from 21 November |
|---|---|---|
| Peak rate, PKR per kWh | 40 | 50 |
| Off-peak rate, PKR per kWh | 30 | 35 |
| MDI rate, PKR per kW per month | 1,000 | 1,200 |
| Fixed charge, PKR per month | 30,000 | 60,000 |

CO2 factor: 0.5 kg of CO2 for each kWh.

A meter's energy counter only goes up. The energy used between two readings is the later reading minus the
earlier one.

## 1. A flat day

A meter uses 1 kWh every minute for the whole of 10 November.

- One hour: 60 minutes x 1 kWh = 60 kWh.
- One day: 24 hours x 60 kWh = **1,440 kWh**.

## 2. Peak and off-peak

A meter uses 60 kWh every hour from 17:00 to 23:00 on 12 November.

- Peak hours are those starting at 18:00, 19:00, 20:00 and 21:00: 4 x 60 = **240 kWh**.
- Off-peak hours are those starting at 17:00 and 22:00: 2 x 60 = **120 kWh**.
- Peak cost: 240 x 40 = **9,600**.
- Off-peak cost: 120 x 30 = **3,600**. Energy together: 9,600 + 3,600 = 13,200.
- Fixed charge for one day of November: 30,000 / 30 = 1,000.
- Total for the day: 13,200 + 1,000 = **14,200**. This meter has no demand reading, so there is no MDI charge.

## 3. A gap across the peak start

On 13 November a meter is read at 17:00 and next at 19:00. The counter went up by 120 kWh. Nothing was read in
between, so the energy is shared evenly over the minutes of the gap.

- The gap is 120 minutes: 120 kWh / 120 = 1 kWh per minute.
- 17:00 to 18:00 is off-peak: **60 kWh** x 30 = **1,800**.
- 18:00 to 19:00 is peak: **60 kWh** x 40 = **2,400**. Energy together: 1,800 + 2,400 = 4,200.
- Total for the day, with 30,000 / 30 = 1,000 of fixed charge and no MDI charge: **5,200**.

## 4. A counter reset

On 10 November a meter counts 1 kWh a minute from 10:00, when its counter shows 5,000 kWh. At 10:29 it shows
5,029 kWh. At 10:30 it shows 5 kWh (a meter replaced or reset), and counts 1 kWh a minute up to 11:00, when it
shows 35 kWh.

- 10:00 to 10:29: 5,029 - 5,000 = 29 kWh.
- 10:29 to 10:30: the counter went backwards, so this minute cannot be measured. It counts nothing (never a
  negative figure, and not the 5 kWh the counter shows).
- 10:30 to 11:00: 35 - 5 = 30 kWh.
- Total: 29 + 30 = **59 kWh**, and the day is marked as incomplete with one reset.

## 5. A retired meter

Two meters in one area each use 60 kWh from 10:00 to 11:00 on 10 November, and 60 kWh again from 00:00 to 01:00
on 11 November. One of them is retired at the start of 11 November (00:00).

- The meter still in use: 60 + 60 = 120 kWh.
- The retired meter: 60 kWh for 10 November, nothing afterwards.
- Area total for the two days: 120 + 60 = **180 kWh**.

## 6. A rate change in the month, with fixed charge and MDI

One meter, the whole month of November. The rates change on 21 November.

- 10 November: 10:00 to 11:00 at a steady 120 kW = 120 kWh.
- 22 November: 10:00 to 11:00 at a steady 240 kW = 240 kWh.

Energy (both hours are off-peak), each at the rate of its own day:

- 120 x 30 = 3,600.
- 240 x 35 = 8,400.
- Energy: 360 kWh, **12,000**. Peak energy: none.

MDI is the highest demand of the whole month, **240 kW**. There is one MDI for the month, not one for each
rate. Its charge is shared by days: 20 days (1 to 20) at the old rate and 10 days (21 to 30) at the new one.

- Old: 240 x 1,000 x 20/30 = 160,000.
- New: 240 x 1,200 x 10/30 = 96,000.
- MDI charge: **256,000**.

Fixed charge, shared by days in the same way:

- 30,000 x 20/30 + 60,000 x 10/30 = 20,000 + 20,000 = **40,000**.

Total: 12,000 + 256,000 + 40,000 = **308,000**.

## 7. Energy balance

On 10 November, over the same 100 minutes, the incoming meter counts 100 kWh and its two feeders count 60 kWh
and 30 kWh.

- Feeders together: 60 + 30 = **90 kWh**.
- Not accounted for: 100 - 90 = **10 kWh**.
- As a share of the incomer: 10 / 100 = **10 %**.

## 8. Average per production day

A production day runs from 06:00 to 06:00. A meter uses 1 kWh a minute from 06:00 on 3 November to 18:00 on
4 November, then has no readings. The report covers 3 November 06:00 to 5 November 06:00 (2 production days).

- Total: 36 hours x 60 kWh = **2,160 kWh**.
- Days with data: 36 hours / 24 = **1.5 of 2**.
- Average: 2,160 / 1.5 = **1,440 kWh per day** (not 2,160 / 2 = 1,080).

## 9. Power factor

On 14 November, for one hour, two meters run:

| Meter | Active energy | Reactive energy | Its own power factor |
|---|---|---|---|
| First | 60 x 4 = 240 kWh | 60 x 3 = 180 kvarh | 240 / 300 = 0.8 |
| Second | 60 x 1 = 60 kWh | 0 | 1.0 |

The energies are added first, and the power factors are never averaged.

- Active: 240 + 60 = 300 kWh. Reactive: 180 + 0 = 180 kvarh.
- 300 x 300 + 180 x 180 = 90,000 + 32,400 = 122,400. Its square root is 349.86.
- Power factor: 300 / 349.86 = **0.857** (the average of 0.8 and 1.0 would be 0.9, which is wrong).

This example has lagging reactive energy only. See "Not covered" below.

## 10. CO2

A meter uses 10 kWh a minute for 100 minutes on 10 November.

- Energy: 100 x 10 = **1,000 kWh**.
- CO2: 1,000 x 0.5 kg = 500 kg = **0.50 tonnes**.

## Not covered

These are left out on purpose, because other work is changing them or has not built them yet:

- A meter retired in the middle of an hour.
- Demand calculated from the kWh counters (part 2 of plan item F-2). Example 6 uses the meter's own demand
  reading, and its counters run at the same steady load.
- Bill meter-reading dates. Example 6 uses the calendar month.
- Leading reactive energy. The owner decided (OD-12) that power factor uses lagging minus leading kvarh. The
  Power Factor report does not use the leading counter today, so no golden number for it is fixed here yet.

Other numbers rules of the plan that no example here protects:

| Plan item | Rule | Where it is tested today |
|---|---|---|
| C-1 | Bad-reading guard: an impossible jump of the counter is held for review. In progress. | No test yet; the guard is not built. |
| C-7 | A cost period longer than 62 days counts no hour twice. | `apps/api/test/cost-chunks.e2e-spec.ts`, `apps/api/src/cost/cost.chunks.spec.ts` |
| C-8 | Wh, kWh and MWh counters give the same kWh. | `packages/contracts/src/energyUnits.test.ts`, `apps/api/src/hierarchy/node-energy.spec.ts`, `edge/collector/test/dbschema/query/counter_units_test.go` |
| C-9 | Readings that arrive late are counted again. | `edge/collector/test/dbschema/energy/late_test.go`, `late2_test.go`, `spread_late_test.go` |
