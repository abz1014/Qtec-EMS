# Golden numbers

Twenty-three small examples that protect the figures a client compares with the bill (plan item E-1). Each one can be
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
- **Power factor (PF)**: how much of the total is useful energy, from 0 to 1.
- **MDI**: maximum demand, the highest demand (kW) in the billing period, which has its own charge on the bill.

## The rates and settings used

All times are Pakistan time, November 2026 (30 days) unless a date says otherwise. Peak hours are 18:00 to 22:00.

| | 1 to 20 November | from 21 November |
|---|---|---|
| Peak rate, PKR per kWh | 40 | 50 |
| Off-peak rate, PKR per kWh | 30 | 35 |
| MDI rate, PKR per kW per month | 1,000 | 1,200 |
| Fixed charge, PKR per month | 30,000 | 60,000 |

CO2 factor: 0.5 kg of CO2 for each kWh. Contract MDI: 600 kW.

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
- Total for the day: 13,200 + 1,000 = **14,200**. This meter has no demand reading, so there is no MDI figure
  (a dash, not 0).
- The fixed share is what the software shows today. Owner answer 168 (2026-12-17): "fixed charges belong to the
  utility connection (the bill), not to meters". Without it the figure for this meter is **13,200**.

## 3. A gap across the peak start

On 13 November a meter is read at 17:00 and next at 19:00. The counter went up by 120 kWh. Nothing was read in
between, so the energy is shared evenly over the minutes of the gap.

- The gap is 120 minutes: 120 kWh / 120 = 1 kWh per minute.
- 17:00 to 18:00 is off-peak: **60 kWh** x 30 = **1,800**.
- 18:00 to 19:00 is peak: **60 kWh** x 40 = **2,400**. Energy together: 1,800 + 2,400 = 4,200.
- Total for the day, with 30,000 / 30 = 1,000 of fixed charge and no MDI charge: **5,200**.
- As in example 2, owner answer 168 puts the fixed charge on the bill, not on a meter. Without it: **4,200**.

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

Three meters are in one area.

- Two of them each use 60 kWh from 10:00 to 11:00 on 10 November, and 60 kWh again from 00:00 to 01:00 on 11
  November. One of the two is retired at the start of 11 November (00:00).
- The third is retired with no retirement date and counted 60 kWh on 10 November. A meter like that is never
  counted.

Then:

- The meter still in use: 60 + 60 = 120 kWh.
- The retired meter: 60 kWh for 10 November, nothing afterwards.
- Area total for the two days: 120 + 60 = **180 kWh**. Off-peak cost: 180 x 30 = **5,400**.
- A period of 11 November only: **60 kWh**, cost 60 x 30 = **1,800**, and the retired meter is not reported as
  missing.

## 6. A rate change in the month, with fixed charge and MDI

One meter, the whole month of November. The rates change on 21 November.

- 10 November: 10:00 to 11:00 at a steady 120 kW = 120 kWh.
- 22 November: 10:00 to 11:00 at a steady 240 kW = 240 kWh.
- 22 November: 18:00 to 19:00 (peak hours) at a steady 120 kW = 120 kWh.

Energy, each hour at the rate of its own day and time:

- 120 x 30 = 3,600.
- 240 x 35 = 8,400.
- Off-peak: 360 kWh, **12,000**.
- Peak, at the new rate: 120 x 50 = **6,000**.

The demand here is the meter's "present demand" reading, which the software uses today. Owner answer N-1 says MDI
never uses it (demand is to be worked out from the kWh counter). The loads are steady, so the counters give the
same 240 kW.

MDI is the highest demand of the whole month, **240 kW**. There is one MDI for the month, not one for each
rate. Its charge is shared by days: 20 days (1 to 20) at the old rate and 10 days (21 to 30) at the new one.
Sharing by days is owner answer 147 (2026-12-17), "to be checked against a client bill from a month where rates
changed".

- Old: 240 x 1,000 x 20/30 = 160,000.
- New: 240 x 1,200 x 10/30 = 96,000.
- MDI charge: **256,000**.

Fixed charge, shared by days in the same way:

- 30,000 x 20/30 + 60,000 x 10/30 = 20,000 + 20,000 = **40,000**.

Total: 12,000 + 6,000 + 256,000 + 40,000 = **314,000**.

## 7. Energy balance

On 10 November, over the same 100 minutes, the incoming meter counts 100 kWh and its two feeders count 60 kWh
and 30 kWh.

- Feeders together: 60 + 30 = **90 kWh**.
- Not accounted for: 100 - 90 = **10 kWh**.
- As a share of the incomer: 10 / 100 = **10 %**.
- The area's own energy is its incoming meter, **100 kWh**, not 100 plus the feeders. Its off-peak cost is
  100 x 30 = **3,000**.

## 8. Average per production day

A production day runs from 06:00 to 06:00. A meter uses 1 kWh a minute from 06:00 on 3 November to 18:00 on
4 November. It is not read from 12:00 to 15:00 on 4 November, but its counter keeps counting, so the energy of
those 3 hours is known and is marked as estimated. The report covers 3 November 06:00 to 5 November 06:00.

- Total: 36 hours x 60 kWh = **2,160 kWh**.
- Days with data (the estimated hours count as data): 36 hours / 24 = **1.5 of 2**.
- Average: 2,160 / 1.5 = **1,440 kWh per day** (not 2,160 / 2 = 1,080).
- The report says the figure includes **3 h** of estimated energy.

## 9. Power factor

| Hour | Meter | Active energy | Reactive energy (lagging) | Its own power factor |
|---|---|---|---|---|
| 14 November | First | 60 x 4 = 240 kWh | 60 x 3 = 180 kvarh | 240 / 300 = 0.8 |
| 14 November | Second | 60 x 1 = 60 kWh | 0 | 1.0 |
| 14 November | Third | 60 x 1 = 60 kWh | no reading | none: left out |
| 15 November | Second | 60 x 3 = 180 kWh | 60 x 4 = 240 kvarh | 180 / 300 = 0.6 |

The energies are added first, and power factors are never averaged. A meter with no reactive reading is left
out; it is never taken as power factor 1.

14 November:

- Active: 240 + 60 = 300 kWh. Reactive: 180 + 0 = 180 kvarh.
- 300 x 300 + 180 x 180 = 90,000 + 32,400 = 122,400. Its square root is 349.86.
- Power factor: 300 / 349.86 = **0.857**.

Both days together:

- Active: 300 + 180 = 480 kWh. Reactive: 180 + 240 = 420 kvarh.
- 480 x 480 + 420 x 420 = 230,400 + 176,400 = 406,800. Its square root is 637.81.
- Power factor: 480 / 637.81 = **0.753** (the average of 0.857 and 0.6 would be 0.729, which is wrong).
- Lowest day: **0.600**.

**Which power factor this is.** The owner's answers of 2026-12-17 (`docs/decisions.md`):

- Q3: "show a billing PF (kWh / sqrt(kWh squared + lagging kvarh squared) over the billing period; leading
  kvarh gets no credit) for the penalty, and the net or instant PF separately for engineering".
- Q4: "\"reactive delivered\" is lagging and \"reactive received\" is leading for an importing site; confirmed in
  the hardware test with the capacitor bank switched in and out, and the register numbers checked against the
  PM5500 list".

The Power Factor report uses delivered (lagging) kvarh only, so it matches the billing formula of Q3. For
example, 400 kWh with 500 kvarh lagging and 200 kvarh leading is 400 / 640.31 = 0.625 for billing. The net
figure, 400 / 500 = 0.800, is the engineering one and this report does not show it. Which register is lagging
and which is leading **still awaits the hardware test**.

## 10. CO2

A meter uses 10 kWh a minute for 100 minutes on 10 November.

- Energy: 100 x 10 = **1,000 kWh**.
- CO2: 1,000 x 0.5 kg = 500 kg = **0.50 tonnes**.

## 11. Which readings count

On 10 November a meter counts 1 kWh a minute from 10:00 to 11:00 (0 to 60 kWh). Inside the minute 11:00 there
are two more readings: 60.5 kWh at 11:00:30, and at 11:00:45 a reading of 9,000 kWh marked as a bad value.

- A bad reading is never counted.
- In each minute the last good reading is used: 60.5 kWh.
- Total: 60.5 - 0 = **60.5 kWh**.

## 12. A counter that rolls over

A meter's counter goes back to 0 after 999.999 kWh. On 10 November it counts 1 kWh a minute.

- 990 to 999 kWh: 9 kWh.
- 999 to 0 kWh: the counter passed 1,000, so 1 kWh.
- 0 to 10 kWh: 10 kWh.
- Total: 9 + 1 + 10 = **20 kWh**.

## 13. A counter in MWh

A meter that counts in MWh reads 100 MWh at 10:00 and 101 MWh at 11:00: 1 MWh = **1,000 kWh**.

## 14. A gap over 7 days

A meter counts 1 kWh in the minute from 10:00 on 1 November, then is silent until 10:01 on 10 November, when
its counter is 100 kWh higher, and counts 1 kWh in the next minute.

- In the days: 1 + 1 = **2 kWh**.
- Too long ago to say which day: **100 kWh**, shown apart and in no day's figure.

## 15. Shifts and the production day

A meter uses 1 kWh a minute in shift A (06:00 to 14:00) of 5 November, 2 in shift B (14:00 to 22:00), 3 in
shift C (22:00 to 06:00), and 1 again in shift A of 6 November.

- Shift A: 8 x 60 x 1 = **480 kWh**. Shift B: **960 kWh**. Shift C: **1,440 kWh**.
- The production day of 5 November: 480 + 960 + 1,440 = **2,880 kWh**, the highest day of the report.
- Both days: 2,880 + 480 = **3,360 kWh**.
- At 13:30 the running shift is A, at 14:30 B, at 23:00 C.

No screen or report gives an energy figure per shift today. The test reads the hours of each shift.

## 16. Changing demand

One meter runs at 240 kW from 10:00 and at 120 kW from 11:00 on 18 November. Its "present demand" reading says
the same. Its instant power reaches 300 kW for a moment. (Owner answer N-1: MDI never uses present demand; the
kWh counter of this meter gives the same 240 kW.)

- Highest demand: **240 kW** (not the average, 180, and not the instant power, 300).
- MDI charge for that day: 240 x 1,000 / 30 = **8,000**.

## 17. Two meters that peak at different times

On 18 November the meter of example 16 runs beside a second meter, which reports its demand in W.

| Hour | First | Second | Together |
|---|---|---|---|
| 10:00 | 240 kW | 60 kW | 300 kW |
| 11:00 | 120 kW | 180 kW (180,000 W) | 300 kW |

- Energy: 240 + 60 + 120 + 180 = 600 kWh, off-peak cost 600 x 30 = **18,000**.
- What the software does today: it adds each meter's own highest, 240 + 180 = **420 kW**.
- MDI charge: 420 x 1,000 / 30 = **14,000**. Fixed charge: **1,000**. Total: **33,000**.
- The demand readings are "present demand", which owner answer N-1 says MDI never uses.
- Owner answer 168 puts the fixed charge on the bill, not on an area. Without it: **32,000**.
- Against the 600 kW contract: 420 / 600 = **70 %**. This is the figure for the whole site, not for the area:
  answer 21 shows "% of contract" only for the whole site. (With the calculated figure it becomes 50 %.)

**This differs from the owner's decision.** The answer of 2026-12-18 (A7) is one bill figure, the
minute-by-minute sum of the Utility incomers, which here is **300 kW** (MDI charge 10,000, total 29,000, 50 %).
Answer 21 (2026-12-24, provisional) says the same for one area: add its meters minute by minute. The screens, the
cost and the Demand report do not use that figure yet (part 2 of plan item F-2). When they do, this example must
change, on purpose. The calculated figure for the whole site counts only Total meters on a Utility supply (or
under no supply), so for the "% of contract" line these two meters must be set up that way.

## 18. The 5-minute job

Every 5 minutes a job works out the energy of the last 2 hours. 61 readings, one a minute and 1 kWh apart, are
stored from 90 to 30 minutes ago (by the database's own clock, so no date is involved). The job is run once.

- 61 readings make 60 steps of 1 kWh: **60 kWh**.

## 19. Two peak windows in one day

From 1 January 2027 the tariff has two peak windows, 07:00 to 09:00 and 18:00 to 22:00, at the same rates as
from 21 November (peak 50, off-peak 35). A meter uses 60 kWh every hour from 06:00 to 23:00 on 5 January.

- Hours: 17. Peak hours: 07, 08, 18, 19, 20 and 21 = 6 hours = **360 kWh**.
- Off-peak: 17 - 6 = 11 hours = **660 kWh**.
- Peak cost: 360 x 50 = **18,000**. Off-peak cost: 660 x 35 = **23,100**.

## 20. November into December

One meter, from 1 November to 31 December (30 and 31 days). It runs at 300 kW from 10:00 to 11:00 on 30 November
and at 180 kW from 10:00 to 11:00 on 10 December. Both hours are off-peak, at the rate from 21 November.

- Energy: 300 + 180 = 480 kWh x 35 = **16,800**.
- Each month has its own highest demand: November 300 kW, December 180 kW.
- November's charges are shared by days between the two rate sets: owner answer 147, "to be checked against a
  client bill from a month where rates changed".
- November MDI: 300 x 1,000 x 20/30 + 300 x 1,200 x 10/30 = 200,000 + 120,000 = 320,000.
- December MDI: 180 x 1,200 x 31/31 = 216,000.
- MDI charge: **536,000**.
- Fixed charge: November 30,000 x 20/30 + 60,000 x 10/30 = 40,000; December 60,000. Together **100,000**.
- Total: 16,800 + 536,000 + 100,000 = **652,800**.

## 21. The hour the price changes

The new rates start at 00:00 on 21 November. A meter uses 1 kWh a minute from 23:00 on 20 November to 01:00 on
the 21st. Both hours are off-peak.

- 23:00 to 00:00 on the 20th: 60 kWh x 30 (old rate) = 1,800.
- 00:00 to 01:00 on the 21st: 60 kWh x 35 (new rate) = 2,100.
- Off-peak cost: **3,900**.

A price starting one day early would give 4,200, and one day late 3,600.

## 22. A meter retired in the middle of an hour

One meter runs at a steady 60 kW from 10:00 to 11:00 on 26 November. It is retired at 10:30 (owner answers 80 and 89:
counted up to exactly 10:30).

- 10:00 to 10:30: 30 minutes at 60 kW = **30 kWh**, for the hour and for the day. The hour is complete: nothing is
  missing before the date.
- Off-peak cost: 30 x 35 = **1,050**.

Before this rule the whole hour counted: 60 kWh.

## 23. A replaced meter

The old and the new meter run at a steady 60 kW. The old one counts to 10:30 and the new one from 10:50 on
27 November (owner answer Q7; items 58 and 59 of 24 December, provisional).

- 10:00 to 10:30 on the old meter: **30 kWh**.
- 10:50 to 11:00 on the new meter: **10 kWh**.
- The hour of the place: 30 + 10 = **40 kWh**, with data for **40 of 60 minutes**, so it is not complete. The 20
  minutes in between are missing and are never filled in.

The energy screens show this, and so do the kWh and the average of the Energy usage report on the page. Its cost
tile, Cost and the server-made reports do not follow the link until plan piece R5-4: they count only the new meter,
and it for the whole hour (60 kWh) only if it already sent before its start.

## Changes expected on purpose

| Change | Examples that will need new figures |
|---|---|
| F-2 part 2: screens and cost use the calculated demand | 17 (420 becomes 300 as above; MDI charge 10,000, total 29,000, 50 %). 6, 16 and 20 feed "present demand", which answer N-1 rules out: the figures (240, 240, 300 and 180 kW) stay right because the counters run at the same loads, but the test meters may first need to be set up as Total meters. |
| F-4: the fixed charge belongs to the bill (answer 168) | Without the fixed share: 2 becomes 13,200, 3 becomes 4,200, 17 becomes 32,000 (28,000 with F-2 part 2 as well). Examples 6 and 20 charge a meter too: 6 becomes 274,000 and 20 becomes 552,800. |

## Not covered

No example here protects these:

- Turning raw demand readings into one value a minute. The collector writes that table; this test writes it
  itself.
- When the 5-minute and daily energy jobs are scheduled, and how far back the daily one looks. Example 18
  proves only that the 5-minute job reaches readings 90 minutes old: not the documented 2 hours, and nothing about
  the newest 30 minutes.
- The date from which gaps are shared over their minutes (this test moves it back; whether sharing is on by
  default is covered by examples 3, 8 and 14).
- Changes to the collector only: they do not start the CI job that runs this file.
- Net power factor, and a case with leading reactive energy.
- Bill meter-reading dates (examples use calendar months), and a figure for a whole bill.
- Demand calculated from the counters (`GET /demand`, 30-minute blocks).
- Partial totals when a meter has no data.
- Periods longer than two months.
- Gaps between 24 hours and 7 days.
- Amounts with paisa.
- The minimum charge on sanctioned load.
- The power factor penalty.
- Generator and solar supplies.

Later examples, once the work is in place: demand in 30-minute blocks (F-2), late readings (F-7), the billing
and net power factor of 800 kWh, 600 kvarh lagging, 200 kvarh leading (billing 0.800, net 0.894), and bills
once there is a bill API.

Other numbers rules of the plan:

| Plan item | Rule | Where it is tested today |
|---|---|---|
| C-1 | Bad-reading guard: an impossible jump of the counter is held for review. In progress. | No test on main; the guard is not built yet. |
| C-7 | A cost period longer than 62 days counts no hour twice. | `apps/api/test/cost-chunks.e2e-spec.ts`, `apps/api/src/cost/cost.chunks.spec.ts` |
| C-8 | Wh, kWh and MWh counters give the same kWh. | Example 13; `packages/contracts/src/energyUnits.test.ts`, `apps/api/src/hierarchy/node-energy.spec.ts`, `edge/collector/test/dbschema/query/counter_units_test.go` |
| C-9 | Readings that arrive late are counted again. | `edge/collector/test/dbschema/energy/late_test.go`, `late2_test.go`, `spread_late_test.go` |
