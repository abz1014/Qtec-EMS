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
| DEV-009 | THD "(not measured)" | Preview | Same until B1.3 and PM5500 soak sign-off (the title and badge are superseded by DEV-036) | Meter template | B1.3 | Match |
| DEV-010 | Utility 11 kV and Transformer 11/0.4 kV | Always shown | From hierarchy kinds `supply`/`transformer`; hidden on unconfigured sites | Meter-agnostic | A2 | Match in the demo |
| DEV-011 | Temperature beside the utility supply | 19 C | From the weather feed | Owner decision | W1 | Match; real data |
| DEV-012 | Reports other than Energy Usage | Preview | Same until B5.4/B5.5 | Engine not built | B5 | Match |
| DEV-013 | Setup home: extra tiles; alarms | Four Setup cards; no Incidents, saved alarm views, Audit, Security or KPI inputs | Six extra Setup tiles below the mockup's four cards (`SetupHome/model.ts`): Supply & transformer, Tariff and Weather location (live, link to their pages); Audit (live, links to the Audit viewer, needs `audit.read`); Security and KPI inputs (non-clickable, "Preview - coming later"). The Alarm Library holds only the mockup's five items (Active, Unacknowledged, History, By Priority, System Events). Incidents appear only as a read-only line in the alarm drawer; there are no saved alarm views. _Superseded in part by DEV-032 once B2.3 and B2.5b land: the library then also shows Incidents and a "My views" folder; this row's decision is unchanged._ _Wording corrected in the redesign deviation-rows PR; the earlier text claimed Alarms library items for incidents and saved views, which are not in the code._ | Phase B scope | Phase B (Incidents, saved views, Security, KPI inputs) | Approved (owner 2026-12-07, corrected text) |
| DEV-014 | Status Table (08), Communications (12) | Separate | B2.4 System Health merged into them | Avoids a duplicate build | B2.4 | Approved |
| DEV-015 | Routes | `#/` hash routes | History routes, same paths plus redirects | SPA routing | none | Record only |
| DEV-016 | Kiosk mode | None | `?kiosk=1` hides top bar and library | B5.3 | B5.3 | Approved |
| DEV-017 | Date ranges: "This week" | Week starts on Sunday | Week starts on Monday everywhere: periods, weekly reports, calendar pickers (contracts `periods.ts`, PKT) | Contracts and the mockup disagree; owner picked Monday | none | Approved (owner 2026-12-04) |
| DEV-018 | THD readings | Preview value | "Not measured" when the meter does not report THD (display rule only, no schema change) | Optional meter feature; provisional | M1, D3, G2 | Approved (owner 2026-12-04, provisional) |
| DEV-019 | Top bar: tab text and health-pill text | #e7efe8 on #377D3F (4.29:1); health pill 3.69:1 | Tab text alpha .88 to .92 (4.55:1 measured); health pill wash changed from white .16 to black .14 so white text reaches 6.32:1 (WCAG AA 4.5:1) | Accessibility (axe color-contrast) | P2 | Approved (owner 2026-12-04) |
| DEV-020 | Alarm header chip and alarm summary counts | H/M/L counts of active alarms (fixture shows 2/2/2) | Counts follow AD-B3: active or unacknowledged, so cleared-but-unacknowledged alarms are counted; fixture demo shows H3/M2/L3 | Plan B alarm model (AD-B3) | none | Approved (owner 2026-12-04) |
| DEV-021 | Kit fidelity pages (`/__fidelity/kit-*`) | Real chart bodies | Dev-only pages with placeholder bodies; mask cap 70 % allowed | Frames and headers are what the kit is checked on | none | Record only (orchestrator 2026-12-04) |
| DEV-022 | One-line diagram (`/diagrams/one-line`): offline meters and loads | Offline meter or load icon greyed only (`grayscale(1) opacity(.45)`) | Same grey, plus a diagonal hatch overlay on the meter (`.dg-hatch`, pattern line `#6b7480` 1.4 px every 5 px at 45 degrees, opacity .35) so the state is not colour alone (WCAG 1.4.1) | Accessibility; PR #150 (G1) | none | Approved (owner 2026-12-07) |
| DEV-023 | One-line diagram: kW text of an offline meter | `#8a929c` (3.15:1 on white) | `#6b7480` (4.74:1 on white, WCAG AA 4.5:1) | Accessibility (axe color-contrast); PR #150 (G1) | none | Approved (owner 2026-12-07) |
| DEV-024 | One-line diagram: Recent Voltage Alarms navigator, "Alarm n of m" line | `#8a929c` (3.15:1 on white) | `#6b7480` (4.74:1 on white). Only this line changed; the navigator title (`#1a2230`) and the "who" line (`#5f6b7d`) are as in the mockup | Accessibility (axe color-contrast); PR #150 (G1) | none | Approved (owner 2026-12-07) |
| DEV-025 | One-line diagram: footer line | "Load names are examples. Values are live (5 s)." | "Values are live (5 s)." The footer is kept; only the demo sentence is dropped, because load names come from the site hierarchy | Demo text does not apply to real data; PR #150 (G1) | none | Approved (owner 2026-12-07) |
| DEV-026 | Trends: "Historical" badge (`.trends-live.off`) | Text `#6b7280` on `#eef0f3` (4.23:1) | Text `#596273` on `#eef0f3` (5.38:1, WCAG AA 4.5:1) | Accessibility (axe color-contrast); PR #151 (T1) | none | Approved (owner 2026-12-07) |
| DEV-027 | Reports and What's New: source summary line (`.rep-srcsum`) | `#377D3F` on `--brand-bg` `#ecf4ed` (4.49:1, below AA) | `#2F6B36` on `#ecf4ed` (5.72:1), via `--brand-text-on-tint` in `r1a-tokens.css` (also used by What's New); the token is local to R1a and not yet in `tokens.css` | Accessibility; PR #156 (R1a) | Move the token into `tokens.css` when the kit owner takes it | Approved (owner 2026-12-07) |
| DEV-028 | What's New: release 0.3 tag | "Mockup" | "Preview" (`apps/web/src/content/releases/0.3.md`); 0.1 and 0.2 stay "Released" | The screen is no longer a mockup; PR #156 (R1a) | Change to "Released" at release | Approved (owner 2026-12-07) |
| DEV-029 | Summary gadget: Carbon Emissions note | "Grid factor 0.4 kg/kWh (example)" | "Grid factor {factor} kg/kWh", with the site emission factor from Setup (Site settings); "Emission factor not set" with a link when it is empty | The factor is a real setting, not an example; PR #143 (D1) | none | Approved (owner 2026-12-07) |
| DEV-030 | Plant gadget: Meter status, offline row | Flat tint `rgb(16 24 40 / .035)` on the row, muted text, no hatch | Same flat tint and colours as the mockup (`.pl-row.offline`), no hatch. This matches the mockup, but it is not the hatched offline style of the one-line diagram (DEV-022); recorded so the owner can decide whether the two should agree | Consistency question; PR #155 (D2) | Owner decides: keep flat tint, or add a hatch (wave 4) | Match (owner 2026-12-07); hatch decision deferred to Wave 4. The app uses the mockup's own flat tint, and the status column shows the text "offline" |
| DEV-031 | Priority badge letters (one-line `.dg-badge` H/M/L, device page `.dv-prio`) | White text on `--p-hi`, `--p-med`, `--p-lo` (3.76:1, 2.17:1, 3.66:1; all below AA 4.5:1) | Letters are `#111` instead of white (`.dg-bt` fill, `.dv-prio` color); backgrounds and the global priority tokens are unchanged. Measured: `#111` on `--p-hi` `#da5a5a` 5.03:1, on `--p-med` `#e6a423` 8.72:1, on `--p-lo` `#4f86d9` 5.17:1 (all at least 4.5:1; pure black would give 5.59, 9.70 and 5.74). The alarms list `.alarms-pri` badges already use darker backgrounds with white text and are unchanged | Accessibility (WCAG AA 4.5:1); found while reviewing G1 | none | Approved (owner 2026-12-07): fix with dark letters |
| DEV-032 | Alarm library: Incidents item, My views folder | Five items (Active, Unacknowledged, History, By Priority, System Events); no Incidents, no saved views | The Alarm library also shows an "Incidents" item, and a "My views" folder once a user saves a view | Phase B scope (decision 4 of 2026-12-03) | Wave 3 tasks B2.3 (Incidents) and B2.5b (saved views) | Approved (owner 2026-12-07) |
| DEV-033 | Trend library: My trends folder | No saved trends | The Trend library shows a "My trends" folder once a user saves a trend | Phase B scope | Wave 3 task B3.4 | Approved (owner 2026-12-07) |
| DEV-034 | Built-in system trends: where defined | Six built-in system trends | The six built-in system trends stay defined in the web app, not as API `trend` docs, because `TrendDoc` v1 cannot express their constant reference lines. No visual effect | `TrendDoc` v1 format limit | None (recorded for Wave 3) | Record only (owner 2026-12-07) |
| DEV-035 | Communications page: System Health panel | No System Health panel | A System Health panel on the Communications page, below the diagram | Phase B scope | Wave 3 task G3c, deferred to Wave 4 | Approved (owner 2026-12-07); task G3c deferred to Wave 4 |
| DEV-036 | Operations gadget: THD title | "THD (not measured)" with a Preview badge | Title is "THD" with no Preview badge; "Not measured" is shown per meter where THD is not measured (PM556x meters measure THD, so the old title misled) | Real meter capability | Wave 3 task X3.0 | Approved (owner 2026-12-07) |
| DEV-037 | Phones (up to 767 px): top bar | Clock and wordmark shown in the top bar | Phones (up to 767 px): the shell hides the clock and wordmark; the top bar keeps tabs, alarms and user menu | Narrow screens have no room for the clock and wordmark next to the scrolling tab row (A8) | none | Approved (owner 2026-12-07) |
| DEV-038 | Communications (`/diagrams/comms`, page 12): status icons instead of dots, per-type line styles and type tags, DEV-022 hatch on offline nodes, alarm/quality tags, legend wording, darker amber link | Coloured dot in each node; links solid (dashed red when offline); no type or alarm text; legend "Online / Degraded (some meters offline) / Offline"; column heading "Connections (Modbus TCP gateways)"; amber `#c98c14` | A check, amber "!" or red "!" icon in place of the dot; a short type tag in each connection node ("Modbus TCP", "Modbus RTU", "RTU over TCP", "Type n/a") and a line style per type on the collector link; "n alarms", "Bad value", "Config error" or "Offline" tags on meters; offline nodes get the DEV-022 hatch (`#6b7480` 1.4 px every 5 px at 45 degrees, opacity .35) and the word "Offline"; a neutral "no meters" state; legend with icons, line types and a note when types are not reported; heading "Connections"; amber for links, frames and icons is `#a87000` (4.2:1 on white, WCAG 1.4.11) | State must not rely on colour alone (WCAG 1.4.1); the collector does not report connection types yet, and types are meter-agnostic; amber was 2.9:1; PR G3b | none | Approved (owner 2026-12-08) |
| DEV-039 | Trends: Save / Save as buttons, Live/Paused badge and Resume live (no mockup source) | Builder actions are Plot and Export CSV; the toolbar shows Live or Historical only | Builder has Save and Save as buttons (and a name field when saving); the toolbar can show a Paused badge and a Resume live button after the chart is zoomed on a live range; "Edit in builder" link on a saved trend | Saved trends (T5) and live mode (T4) have no mockup source; the two buttons add a small area to page 16 (0.06 to 0.09 points of pixel difference) | Wave 3 task B3.4 | Approved (owner 2026-12-08) |
| DEV-040 | Alarms (`/alarms/*`, pages 17 and the alarm list routes): shelve controls | No shelve action; no shelved state | Shelve in the drawer and in a row "⋯" menu at the end of the message cell (dialog: 15 min to 24 h, default 30 min, note required); a "Shelved (N)" chip shown only when N > 0 or pressed; shelved rows show the time left; Unshelve in the drawer and row menu; viewers see Shelve disabled with "Operators can shelve alarms" | Shelving (ISA-18.2) has no mockup source; the controls sit in menus and the fixture has no shelved alarm, so fidelity is unchanged | Wave 4 task B2.6b | Approved (owner 2026-12-09) |
| DEV-041 | Dashboard library menu: "Copy to Shared Dashboards" | No such action | New action on system items and the user's own dashboards. Engineer and admin only; for an operator it is disabled and reads "(engineers and admins only)", with the tooltip "Only engineers and admins can save shared dashboards." | Restores v1's "Save as Shared" (GAP decision G3); the mockup has no equivalent | Wave 4 task X4.2g (#233) | Record: not visible on any fidelity shot |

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
