# Redesign deviation register

The approved mockup is the binding spec. Every place where a ported screen differs from it is recorded here.
The fidelity harness (`pnpm fidelity`, see `tools/redesign/fidelity.mjs`) fails a route that differs beyond its thresholds;
a row in this register is the only way to waive a failure.

## Rules

1. **Every deviation needs a row** and the owner's sign-off (status `Approved`). No row, or a row that is not `Approved`, means the harness failure stands and the PR does not merge.
2. A PR that differs from the mockup links its row ids in the PR description and lists them as `allow` entries in its route config file (see "Referencing a row from a route config" below). The harness rejects an entry whose row is missing or not waiving.
3. Nothing ships "default on" until its row is `Approved`. Rows go to the owner at the end of each wave.
4. Ids are `DEV-NNN`, never reused. A row is closed (status `Closed`), never deleted.
5. Status values: `Proposed` (worker wrote it), `Approved` (owner signed off, date and initials in Decision), `Rejected` (fix the code), `Match` (planned difference that renders identically), `Record only` (no visual effect), `Closed` (fixed or removed).
6. Mockup constants that are placeholders (for example sample PKR values behind a Preview badge) are deviations only when the real value differs from what the mockup shows in a way the harness can see.
7. Only the owner approves. A worker or reviewer agent may add `Proposed` rows but never change `Decision`.

## Register

| Id | Screen / gadget | Mockup | Real | Cause | Fix / wave | Decision |
|---|---|---|---|---|---|---|
| DEV-000 | _template: route id and gadget_ | _what the mockup shows_ | _what the app shows_ | _why it cannot match_ | _planned fix and wave, or "none"_ | _Proposed / Approved by NAME on YYYY-MM-DD_ |

### Rows carried over from the port plan (section 7)

| Id | Screen / gadget | Mockup | Real | Cause | Fix / wave | Decision |
|---|---|---|---|---|---|---|
| DEV-001 | Library panel | 300 px open at every width | Stays open at all widths; user may collapse | No auto-collapse | none | Match |
| DEV-002 | Theme | Light only | Light only; dark toggle and dark styles removed | Owner decision 2026-12-03 | X3.1, wave 4 | Match |
| DEV-003 | Area bus voltage | Voltage on every bus | Average of the meters on the bus; dash only with no online meter; tooltip "avg of N meters" | Meters on one bus share its voltage | none | Match (computed) |
| DEV-004 | V/I/Hz/PF/unbalance histories | Sample series | Real values from A1 | none | wave 1 | Match |
| DEV-005 | Data health %, health by meter, comms events | Sample | Existing `GET /data-health` and events | none | none | Match |
| DEV-006 | ITIC scatter | Sample points | Points from voltage alarms (duration = cleared - raised, magnitude = `extreme_value`), mockup note kept; events under about 5 s missing | Meter limit | none | Match (owner agreed) |
| DEV-007 | Cost tiles and Cost dashboard | Sample PKR + Preview badge | Real cost via K1/K2 once tariff rates are set; until then "Set tariff rates in Setup", badge and sample values | Rates are user-configurable | K1/K2 | Match; real data once tariff set |
| DEV-008 | Weather tile | Sample values + badge | Real Open-Meteo data every 15 min from the Setup location; greyed offline | Owner decision | W1 | Match; real data |
| DEV-009 | THD "(not measured)" | Preview | Same until B1.3 and PM5500 soak sign-off | Meter template | B1.3 | Match |
| DEV-010 | Utility 11 kV and Transformer 11/0.4 kV | Always shown | From hierarchy kinds `supply`/`transformer`; hidden on unconfigured sites | Meter-agnostic | A2 | Match in the demo |
| DEV-011 | Temperature beside the utility supply | 19 C | From the weather feed | Owner decision | W1 | Match; real data |
| DEV-012 | Reports other than Energy Usage | Preview | Same until B5.4/B5.5 | Engine not built | B5 | Match |
| DEV-013 | Incidents, saved alarm views, Audit, Security, KPI inputs | Absent | Alarms library items and Setup tiles; mockup components only | Phase B scope | Phase B | Approved |
| DEV-014 | Status Table (08), Communications (12) | Separate | B2.4 System Health merged into them | Avoids a duplicate build | B2.4 | Approved |
| DEV-015 | Routes | `#/` hash routes | History routes, same paths plus redirects | SPA routing | none | Record only |
| DEV-016 | Kiosk mode | None | `?kiosk=1` hides top bar and library | B5.3 | B5.3 | Approved |
| DEV-017 | Date ranges: "This week" | Week starts on Sunday | Week starts on Monday everywhere: periods, weekly reports, calendar pickers (contracts `periods.ts`, PKT) | Contracts and the mockup disagree; owner picked Monday | none | Approved (owner 2026-12-04) |
| DEV-018 | THD readings | Preview value | "Not measured" when the meter does not report THD (display rule only, no schema change) | Optional meter feature; provisional | M1, D3, G2 | Approved (owner 2026-12-04, provisional) |
| DEV-019 | Top bar: tab text and health-pill text | #e7efe8 on #377D3F (4.29:1); health pill 3.69:1 | Tab text alpha .88 to .92 (4.55:1 measured); health pill wash changed from white .16 to black .14 so white text reaches 6.32:1 (WCAG AA 4.5:1) | Accessibility (axe color-contrast) | P2 | Approved (owner 2026-12-04) |
| DEV-020 | Alarm header chip and alarm summary counts | H/M/L counts of active alarms (fixture shows 2/2/2) | Counts follow AD-B3: active or unacknowledged, so cleared-but-unacknowledged alarms are counted; fixture demo shows H3/M2/L3 | Plan B alarm model (AD-B3) | none | Approved (owner 2026-12-04) |
| DEV-021 | Kit fidelity pages (`/__fidelity/kit-*`) | Real chart bodies | Dev-only pages with placeholder bodies; mask cap 70 % allowed | Frames and headers are what the kit is checked on | none | Record only (orchestrator 2026-12-04) |

## Referencing a row from a route config

Every fidelity check is one file, `apps/web/e2e/fidelity/routes/<name>.json` (format in `apps/web/e2e/fidelity/README.md`). A check that cannot match the mockup exactly waives the difference with an `allow` entry that cites a row of this register:

```json
"allow": [
  { "row": "DEV-016", "box": "tabs#2", "note": "kiosk hides the third tab" },
  { "row": "DEV-007", "maxMaskedPct": 5, "maxUnmaskedPct": 10, "note": "cost tiles show real values" }
]
```

- `row` is the register id (`DEV-016`; `16` also works).
- `box` waives the failing element boxes with that name (`tabs`) or one index (`tabs#2`). `maxMaskedPct` / `maxUnmaskedPct` raise the pixel limits for this route only, never above what the row justifies.
- `note` is required and says in one line why the difference is accepted.
- The harness reads this file at run time. A row is usable only when its Decision starts with `Match`, `Approved` or `Record only`. A row that is `Proposed`, `Pending owner sign-off`, `Rejected` or `Closed`, a missing row, or an entry that waives nothing fails the run with a message naming the entry.
- An entry that waived nothing in the last run is listed as stale in the report; remove it.
- Adding or changing a row is still the owner's call (rule 7); a worker adds `Proposed` rows and links them in the PR.
