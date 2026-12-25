# v1 test coverage port (X4.2)

Before X4.1 deletes the v1 specs, every test in the 13 v1-pinned e2e specs and in the v1 parts of `routes`, `shell-v2`, `v2-alarm-views` and `redirects` has a row here. A row names the v2 test that proves the behaviour, or says it is removed with v1 and why, or is a **GAP**: the behaviour exists in v1, v2 does not implement it, and a decision is open.

New tests are in `apps/web/e2e/v2-retire-coverage.spec.ts` (short name **RC** below). They run with `ui: 'v2'` on the default mock site. All use `freezeMockupClock`, except the two alarm engine tests: the mock engine raises an alarm only after its "raise after" delay has passed on the page clock, and a frozen clock never gets there, so those two keep the ticking clock of `support/test`.

Number checks that `consistency.spec.ts` already makes are linked, not repeated (C1 to C9 are its tests 1 to 9).

## Gap rows (all closed)

| Id | v1 behaviour | Decision | Test |
|---|---|---|---|
| G1 | The device page header shows the meter's active alarm count | Fixed in X4.2g. The header shows an "N active alarm(s)" pill, only while the meter has one, with the AD-B3 count of `GET /topology` (the one Status Table and Communications use). Shot 14 is unchanged | `v2-gap-fixes.spec.ts` (G1), `DeviceAlarmCount.test.tsx` (cleared and unacknowledged; threshold and stale alarms; none) |
| G2 | `MockFaultPanel`, the demo buttons on Active alarms (mock mode only) | Removed with v1. The demo uses demosim, and `?mockFault=` and `window.__qtecMock.setFault` stay and are tested | `v2-retire-coverage.spec.ts` (mockFault, widen the band) |
| G3 | "Save as" a dashboard as Shared (engineer); Shared disabled with a reason (operator) | Fixed in X4.2g. The dashboard library menu has "Copy to Shared Dashboards" (system items and the user's own dashboards). An operator sees it disabled, with "(engineers and admins only)" in the label and the reason as its tooltip. A DEV row (Record, no mockup shot) is needed | `v2-gap-fixes.spec.ts` (G3 engineer, G3 operator) |
| G4 | The device page of an unassigned offline meter (Workshop, `mtr-13`) | Fixed in X4.2g. A meter that exists, is not retired and is not in the hierarchy shows its normal device page with the area "Unassigned". A retired or unknown meter keeps "Meter not found" | `v2-gap-fixes.spec.ts` (G4: link from Status Table) |

## alarms.spec.ts

| v1 test | v2 test or reason |
|---|---|
| alarm raise, acknowledge and clear (1440) | Raise: RC "?mockFault=undervoltage:mtr-10 raises an alarm". Acknowledge: `v2-alarms.spec.ts:47`, `role-gating.spec.ts:151`. Clear on restore: `src/shared/api/mock/alarms.test.ts:23` (engine) |
| alarm raise, acknowledge and clear (390) | `v2-s1-header.spec.ts:45` (phone chip shows the worst priority); acknowledge as above |
| a viewer cannot acknowledge or edit rules and is told why | RC "a viewer cannot acknowledge or edit rules"; `role-gating.spec.ts:87` and `:163` for all roles |
| an engineer changes a rule: a wider voltage band stops the alarm | RC "an engineer widens the voltage band"; `rule-editor.spec.ts:101` (edit and save with If-Match) |
| the device page header shows its active alarm count | G1, fixed: `v2-gap-fixes.spec.ts`, `DeviceAlarmCount.test.tsx` |
| `?mockFault=...` raises an alarm through "/" and a reload | RC "?mockFault=undervoltage:mtr-10 raises an alarm" |

## dashboards.spec.ts

| v1 test | v2 test or reason |
|---|---|
| Carbon gadget today and this month, or the emission factor | `v2-d1.spec.ts:14`, `summary.test.tsx` (Carbon Emissions with the grid factor) |
| Carbon gadget without a factor shows the empty state, never 0 | RC "an empty hierarchy and a missing emission factor are explicit states" (`?ef=off`) |
| Plant Summary shows every gadget, with MDI set | `v2-d1.spec.ts:14`, `v2-d3.spec.ts:23`; C2 |
| MDI not configured is an explicit state | `EnergyBodies.test.tsx` (Demand vs MDI body) |
| an empty hierarchy points engineers to Setup and falls back to listing meters | RC "an empty hierarchy ... explicit states" (one-line and meter list say so). The Setup pointer and the meter-list fallback on the summary are removed with v1: the v2 summary has no hierarchy-dependent KPI row |
| no overlap or overflow, light, 1440 and 390 | `v2-d1.spec.ts:14,31`, `v2-d2.spec.ts:25`, `v2-d3.spec.ts:23`, `v2-d4.spec.ts:52` and the `qa` suite (`layout:outside-parent`, axe) |

## data-rules.spec.ts

| v1 test | v2 test or reason |
|---|---|
| Operations overview shows the same load and Energy today as Plant Summary | C2, C6 (empty selection is the site total) |
| the Diagrams tree counts live meters only | RC "a retired meter is listed but not counted on the meter list"; C5 |

## diagrams.spec.ts

| v1 test | v2 test or reason |
|---|---|
| landing (light, 1440 and 390) | `v2-oneline.spec.ts:19,88`, `v2-comms.spec.ts:14,90,99`, `v2-g2.spec.ts:13` |
| device tabs (light, 1440 and 390) | `v2-g2.spec.ts:13,44` |
| retired device page shows the Retired badge | Changed in v2: the page of a retired meter says "Meter not found" (`DevicePageV2.tsx`), there is no Retired badge. The retired meter is listed under "Retired meters (not counted)" on the meter list: RC "a retired meter is listed but not counted" (Old Chiller sits in that section) |

## energy-truth.spec.ts

| v1 test | v2 test or reason |
|---|---|
| Main Incomer energy today is identical on dashboards, diagrams, trends and the device tab | C1, C2 for the dashboard, one-line and trend numbers. The device Energy tab: RC "the device Energy tab and the meter list read the same energy today" |
| the Energy page draws the Total meter as a line and shares add up to 100 % | `view.test.ts` "share column" (shares, signed values), `v2-d2.spec.ts:55` (ranking sums), C4 |

## gadget-detail.spec.ts

| v1 test | v2 test or reason |
|---|---|
| every gadget's maximize shows a real chart and numbers (light, 1440 and 390) | `v2-d2.spec.ts:183`, `v2-d3.spec.ts:79`, `v2-dashboards.spec.ts:46` |
| Device status opens its detail from an unsaved dashboard | `v2-d2.spec.ts:202` (status table opens the meter page). The unsaved "New dashboard" flow is removed with v1: v2 copies a dashboard instead (`v2-dashboards.spec.ts:21`) |
| the detail is linkable; Back closes it; period and compare change the data; CSV downloads | CSV: `v2-d2.spec.ts:183`, `v2-d3.spec.ts:79`. The linkable URL goes to the dashboard (`redirects.spec.ts`, `/dashboards/plant-summary/gadgets/g1`). Removed with v1: v2 Maximize is a dialog (Escape closes it, `v2-dashboards.spec.ts:46`) and the period lives on the gadget card, as in the mockup |
| Back closes the detail opened from the dashboard | Removed with v1, same reason: a v2 dialog has no URL |
| Trends opens with the meters and period from the link | `v2-t1.spec.ts:193` (`trendsHref` preset 7d) |

## library.spec.ts

| v1 test | v2 test or reason |
|---|---|
| save as, edit, reload keeps the dashboard (engineer, shared) | RC "copy a dashboard, edit it, reload"; `v2-dashboards.spec.ts:21`. Copy to Shared: G3, fixed (`v2-gap-fixes.spec.ts`) |
| edit a gadget period, save, reload; no raw tag keys | `v2-dashboards.spec.ts:21` (edit and persist); `periodRules.test.ts` (Compare locked with a comparison period); `GadgetEditForm` is unchanged and stays |
| operator: Shared is disabled with a reason, My works | RC "copy a dashboard ... an operator cannot share a view"; `v2-alarm-views.spec.ts:239`; `role-gating.spec.ts:312`. For dashboards: G3, fixed (`v2-gap-fixes.spec.ts`) |

## mobile-v1.spec.ts

All five tests are removed with v1. The v1 menu sheet has no v2 place: the phone header of v2 is one chip with the worst priority (`v2-s1-header.spec.ts:45`) and the library is the navigation. Owner answer A8 of 2026-12-07 (v1 phone menu not carried over).

| v1 test | Reason |
|---|---|
| desktop nav is hidden and the menu button opens a full navigation list | removed with v1 (A8) |
| choosing an activity navigates and closes the menu | removed with v1 (A8) |
| tapping the link of the page you are already on closes the menu | removed with v1 (A8) |
| menu button toggles closed again | removed with v1 (A8) |
| phone header is one compact bar; full status lives in the menu sheet | `v2-s1-header.spec.ts:45` for the chip; the menu sheet is removed with v1 (A8) |

## reports.spec.ts

The legacy Energy Usage page and the legacy Reports landing were removed ahead of X4.1 (plan item T4.1, owner answer 7 of 2026-12-18, part 2). `?ui=v1` now opens the new report at both Reports addresses. The legacy Saved Reports screens stay, so their checks are ported inside `reports.spec.ts`: they store a midnight-day run in the mock library instead of generating one.

| v1 test (removed) | Replacement |
|---|---|
| generate Last month by day, totals match the Energy page, CSV, save, reopen | Generate, total, save and reopen: `v2-r1a.spec.ts` "Energy Usage: generate, total equals /energy/nodes, save, open the saved run". CSV download: `v2-r1a.spec.ts` "Save from the parameter card generates and saves, and Export CSV downloads". CSV header, totals row, carbon: `energy-usage/model.test.ts`. Same figure on other pages: C1, C8. Legacy reopen: `reports.spec.ts` "a stored midnight-day run opens unchanged from Saved Reports, and downloads its CSV" |
| landing lists templates; Generate explains why it is off until a source is picked | Templates are listed in the library panel: `v2Scaffold.test.tsx` "serves every tab from the static spec". Both addresses: `routes.test.tsx` "opens the new report under the legacy override". The new report needs no source (empty is the site total); its off state: RC "the energy report cannot be generated for an end date before the start date, and says why" |
| prints on A4 without clipping | New report: `v2-reports-print.spec.ts`. Legacy saved run: ported, same name, in `reports.spec.ts` |
| report and saved list render cleanly (light, 1440 and 390) | New report: `v2-r1a.spec.ts` "phone width: parameters, report, saved reports and what's new have no axe violations". Legacy screens: ported as "stored report and saved list render cleanly" in `reports.spec.ts` |

Unit tests of the removed page:

| Removed test | Replacement |
|---|---|
| a second run over the same period but other sources is not saved with the first one's average | `useEnergyAverage.test.tsx` "never gives the previous request's basis as the answer to the new one" (the new report cannot save before the average has answered) |
| asks only for meters that have the energy series | `useEnergyReport.average.test.tsx` "asks only for meters that have the energy series" (added) |
| `model.test.ts`: the `defaultRollup` assertions | Removed with the function. The new report's rollup limit: `periods.test.ts` "hourly rollup is limited to 7 days" |
| `model.test.ts`: `reportRange` "Last month is the previous calendar month" and "custom needs a valid range" (function removed, used only by the removed page) | `periods.test.ts` "Last month is the previous calendar month, also across the year" (added) and "custom takes inclusive site dates and rejects an end before the start" |
| `routes.test.tsx`: Reports lists the Energy usage template | `routes.test.tsx` "opens the new report under the legacy override" |

## singleline.spec.ts

| v1 test | v2 test or reason |
|---|---|
| single-line (light, 1440 and 390) | `v2-oneline.spec.ts:19,43,52,88` and `oneline/layout.test.ts` (no overlap) |
| single-line alarm badge (390) | `v2-oneline.spec.ts:66` (the voltage alarm navigator replaces the node badge, as in the mockup) |

## sources.spec.ts

| v1 test | v2 test or reason |
|---|---|
| mock mode renders the sources picker and resolves a selection | RC "/dev/sources renders the sources picker" |

## status-v1.spec.ts

| v1 test | v2 test or reason |
|---|---|
| Workshop reads the same on header, dashboards, diagrams, device page and events | RC "Workshop reads the same on the status table, communications, alarms and system events" (06:55 on all four, stable across a reload). Device page of the unassigned meter: G4, fixed (`v2-gap-fixes.spec.ts`). The header carries alarm counters, not "Offline meters" (`v2-s1-header.spec.ts`) |

## trends.spec.ts

| v1 test | v2 test or reason |
|---|---|
| overlay two meters and export CSV (1440 and 390) | `v2-t1.spec.ts:35,65,137` |
| an event opens the trend centred on it, +/- 1 h | `v2-alarms.spec.ts:107` (drawer links to the trend window), `v2-t1.spec.ts:99,161` |

## v1 parts of the mixed specs

| v1 test | v2 test or reason |
|---|---|
| `routes.spec.ts` v1 mode: render the 8 legacy routes | The `v2 mode` loop of the same file renders every v2 route |
| `routes.spec.ts` v1 mode: shell chrome on every activity | `routes.spec.ts:40` |
| `routes.spec.ts` v1 mode: unknown device shows a not-found state | `routes.spec.ts:69`, `v2-g2.spec.ts:44` |
| `shell-v2.spec.ts`: each top tab follows its flag; `?ui=v1` opens the old page and persists; `?ui=reset` | Removed with v1: X4.1 deletes the switch and adds the check that `?ui=v1` is stripped (plan section 4, step 5) |
| `shell-v2.spec.ts`: legacy shell is untouched with `?ui=v1` | Removed with v1 |
| `v2-alarm-views.spec.ts`: the v1 screen sends the path to the dashboards | The v2 half stays in the same test; the v1 half goes with X4.1 |
| `redirects.spec.ts`: the 17 legacy paths in v1 mode | The v2 loop of the same file (same table, v2 column) |
