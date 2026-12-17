# Decisions log

One line per decision, oldest first. Add a line whenever a decision is made. Sources for the first entries: the orchestrator's system overview and status board (decisions section) and `docs/redesign/deviations.md` (Approved rows). Entries dated 2026-12-02 are the Phase A defaults accepted together. "orchestrator" means the lead AI agent decided within the owner's delegation.

| Date | Decision | Reason | Who decided |
|---|---|---|---|
| 2026-12-01 | Phase 2a plan approved (tasks T0 to T22) and the build started | Agreed scope before building | owner |
| 2026-12-02 | EMS is meter-agnostic: any Modbus meter through a register template; the owner states which meter serves which system; the PM5500 is the first validated template, not the target | Correction to the first requirements document | owner |
| 2026-12-02 | Phase A defaults accepted: local accounts (AD/LDAP later), four roles, TLS certificate files plus a self-signed script, configurable-lite dashboards, 12 h idle / 7 d absolute session, 5-try / 15 min lockout | Standard defaults for a first release | owner |
| 2026-12-02 | UI is built as a permanent foundation, not a throw-away demo | Avoid rework after the demo | owner |
| 2026-12-02 | TimescaleDB stays the system of record; SQL Server is a reporting copy only (hybrid) | Keep one source of truth | owner |
| 2026-12-02 | Every user sees the whole site; per-area scoping waits for multi-site | Simplest rule for one site | owner |
| 2026-12-03 | Phase A+ "demo readiness" (waves W1 to W12) approved after the PME gap review | App was "a step down from Schneider PME" | owner |
| 2026-12-03 | Light theme only; dark mode and toggle removed (DEV-002) | owner preference | owner |
| 2026-12-03 | Brand colour is white plus Q-Tech green, not orange | brand | owner |
| 2026-12-03 | Old dashboard and diagram UI rejected; the PME-style mockup is the binding visual spec ("port, don't redesign") | Owner rejected the old look | owner |
| 2026-12-03 | Meter selection rule: an empty selection means the site total; never sum an ancestor with its descendant (the ancestor wins); retired meters are never counted | correct totals | owner (the "retired meters are never counted" part is replaced by OD-05, 2026-12-14) |
| 2026-12-03 | Tariff and cost built now (PKR time-of-use, MDI on the monthly peak, fixed charge), reversing the earlier non-goal | Needed for the demo | owner |
| 2026-12-03 | Weather and supply temperature come from Open-Meteo (DEV-008, DEV-011) | Real data instead of placeholders | owner |
| 2026-12-03 | Extra Phase B pages shown as library items and Setup tiles; System Health merged into Status Table and Communications (DEV-014); kiosk mode `?kiosk=1` (DEV-016) | Keep to the mockup layout | owner |
| 2026-12-03 | Built-in dashboards are read-only with a Copy action; the library panel stays open at all widths (DEV-001) | Protect the shipped dashboards | owner |
| 2026-12-03 | Alarm output that writes a coil or register to a non-meter device (admin only, audited, opt-in) approved, then put on hold the same day; nothing merged | Reads-only rule kept until further notice | owner |
| 2026-12-03 | Plan B question 13: extend the existing alarm tables rather than add new ones (AD-B13) | Smaller change | owner |
| 2026-12-04 | "Merge and don't stop" for the redesign waves | speed | owner (withdrawn 2026-12-10) |
| 2026-12-04 | Retired meters are excluded from history too | correct totals | owner (replaced by OD-05, 2026-12-14) |
| 2026-12-04 | Demand alarms sum all incomers by default; an engineer may pin one meter | Matches how supplies are metered | owner |
| 2026-12-04 | Weeks start on Monday everywhere (DEV-017) | Contracts and the mockup disagreed; owner chose Monday | owner |
| 2026-12-04 | THD shows "Not measured" when the meter does not report it (DEV-018, provisional) | Optional meter feature | owner |
| 2026-12-04 | Top-bar tab text and health pill adjusted for contrast (DEV-019); alarm header counts follow the active-or-unacknowledged rule (DEV-020) | Accessibility; alarm model | owner |
| 2026-12-07 | Wave 3 defaults accepted, including DEV-013 (extra Setup tiles), DEV-032 and DEV-033 (Incidents, My views, My trends folders), DEV-035 (System Health panel), DEV-036 (THD title), DEV-037 (phones hide clock and wordmark) | Keep Wave 3 moving | owner |
| 2026-12-07 | One-line diagram, Trends, Reports and What's New contrast and wording fixes approved (DEV-022 to DEV-029) | Accessibility; real data instead of demo text | owner |
| 2026-12-07 | Priority badges use dark letters, contrast at least 4.5:1 (DEV-031) | readability | owner |
| 2026-12-08 | A retired meter that is the only selected source shows its own history with a note; retired meters are never counted in multi-source sums; an empty selection means the site total; never sum a meter and its parent | correct totals | owner (the "retired meters are never counted in multi-source sums" part is replaced by OD-05, 2026-12-14) |
| 2026-12-08 | A sole retired meter also shows its own cost, with a warning | Consistent with the history rule | owner |
| 2026-12-08 | Communication-loss alarm raises after 30 s and clears after 10 s; not lowered to 15 s | Avoid flapping | owner |
| 2026-12-08 | Communications page icons, line styles and tags (DEV-038); Trends Save / Save as and Live/Paused (DEV-039) approved | Usability | owner |
| 2026-12-08 | Branch protection turned on: fidelity and consistency checks required, branch must be up to date before merging | Two PRs that were green alone broke main together | owner |
| 2026-12-09 | Worker cap raised to 3 | speed | owner (lowered to 1 on 2026-12-10) |
| 2026-12-09 | Open items delegated ("whatever is best for the software"): admin tested from pass 4; old W5 demand rule migrated and retired; stale scratch folders deleted | Reduce questions to the owner | owner |
| 2026-12-09 | Shelve controls on the Alarms pages approved (DEV-040), moving to Wave 5 if late | Operators need to silence known alarms | owner |
| 2026-12-09 | The owner, not the agents, applies migrations to the demo database with the supplied script | Database changes stay in the owner's hands | owner |
| 2026-12-09 | Kiosk wall displays use a viewer account; the 10-minute session heartbeat applies to the viewer role only | Keep wall displays logged in | owner (changed 2026-12-10: every role, 2-minute check-in) |
| 2026-12-09 | Wave 4 plan rev 2 approved; owner accepted all 5 default answers | Plan reviewed | owner |
| 2026-12-09 | Wave 5 answers: PDF/Excel libraries (A1), Download menu and Recent files (A2), Preview badges off (A3), migration 0015 at Wave 5 start (A5), audit retention minimum 30 days (A6) approved; three new gadgets (A4) on hold | report plan | owner |
| 2026-12-09 | Average power factor in reports is the aggregate of the period: sum kWh / sqrt(sum kWh^2 + sum kvarh^2) | matches the mockup and utility billing | orchestrator |
| 2026-12-09 | react-router security upgrade (v6 to v7) deferred until after the demo; none of the 4 advisories is reachable in the app | risk versus a major upgrade before the demo | orchestrator |
| 2026-12-10 | "Merge and don't stop" withdrawn; every merge needs the owner's approval in chat after a plain summary | control | owner |
| 2026-12-10 | Worker cap lowered to 1 | control | owner |
| 2026-12-10 | Only open or approved work is finished; no new feature cards | focus | owner |
| 2026-12-10 | Wave 4: only removal/cleanup cards (X4.1, X4.3, X4.6, X4.7) and already-found bugs; K4, X4.5a, X4.5b, B4.3b on hold | focus | owner |
| 2026-12-10 | Wave 5 (reports) paused until the real-meter hardware test passes | validate on hardware first | owner |
| 2026-12-10 | No new SQL Server work; existing code and CI kept as they are | focus | owner |
| 2026-12-10 | Owner approval required before work on the collector, meter templates, migrations, or energy/cost/demand calculations | risk control | owner |
| 2026-12-10 | Every PR starts with a plain-English summary | owner can review | owner |
| 2026-12-10 | No new dependency, database engine, service, CI workflow or feature area without approval | control | owner |
| 2026-12-10 | Build a feature only when a client or sale needs it; matching PME is not a reason by itself | focus | owner |
| 2026-12-10 | The hardware checklist (#260) becomes a general checklist for any meter model, with the PM5560 as the first example | works with any meter | owner |
| 2026-12-10 | Runbooks go in the public repo for now | owner choice; no secrets in them | owner |
| 2026-12-10 | Keep the demand speed fix, L5.2b work and drafts #250, #252, #257 until Wave 5 restarts | Wave 5 paused | owner |
| 2026-12-10 | Worker cap raised from 1 to 2 | speed | owner |
| 2026-12-10 | Every PR gets 2 independent reviewers before it is offered for merge | quality | owner |
| 2026-12-10 | Wave 5 reports restarted before the hardware test; X4.5a, X4.5b, B4.3b and K4 approved; A4 gadgets stay on hold | demo ready right after the hardware test | owner |
| 2026-12-10 | X4.1, X4.3 and X4.7 wait for the hardware test | old device screen shows tags needed during the test | owner |
| 2026-12-10 | PDF reports show Urdu text later, when a client needs it | needs a new font and library | owner |
| 2026-12-10 | A missing reading is an empty cell in Excel exports, a dash in PDF and on screen | Excel SUM and AVERAGE stay correct | owner |
| 2026-12-10 | Kiosk keep-alive applies to every role, bounded by the absolute session limit (replaces the 2026-12-09 viewer-only rule) | wall screens run under any account | owner |
| 2026-12-10 | Idle logout ignores auto-refresh; only requests a person makes count as activity, and kiosk keeps its own check-in | a dashboard left open kept the session alive, so idle logout never happened (only the 7-day absolute limit ended it) | owner |
| 2026-12-10 | Kiosk check-in: once on start, then every 2 minutes (owner confirmed 2 minutes on 2026-12-15) | idle logout can be set as low as 5 minutes and the server notes activity at most once a minute, so 4 minutes could log a wall screen out | owner |
| 2026-12-10 | Kiosk mode keeps a slim strip with the High/Medium/Low alarm counters, data health, the clock and an Exit button | operators still see alarms on a wall screen | owner |
| 2026-12-14 | X4.5b keeps SetupLayout.tsx and setup.css; they are deleted with X4.1 | still used by the v1 routes and other pages; X4.1 waits for the hardware test (owner 2026-12-10) | orchestrator, following owner's X4.1 hold |
| 2026-12-14 | KPI inputs: the id is made from the name (a name with no A-Z or digit gets a hash id); Edit changes the value only, so name, unit and period are locked (to change them, remove the entry and add it again); one period type per KPI, and the API refuses (400) an entry whose type differs from the one stored | the API id must be ASCII (SQL Server varchar), one id must never carry two names, units or period types so energy per unit stays comparable | orchestrator (owner confirms at merge) |
| 2026-12-14 | Demand / MDI reads the per-period maximum demand with one aggregate query per period grid instead of one stats call per period and meter; values, times, ties, gaps and meter selection unchanged | speed: a month of hours for 4 meters was about 3,000 queries | owner (rule 2 approval for a speed-only change, 2026-12-10) |
| 2026-12-14 | Reopened saved reports have no Download menu; Export CSV of the saved copy stays | a download would rebuild from today's data and differ from the saved copy | owner |
| 2026-12-14 | OD-01 Bad-reading guard: each meter has a Max kW and the site has a tolerance (1.5), both settings, editable any time; a counter jump bigger than Max kW x hours between readings x tolerance is held out of totals and shown for review (accept, reject or meter replaced, each logged); with no Max kW set, big jumps are held for review | one bad reading can add a lifetime of kWh in one minute; details wait for the engineer's answers | owner |
| 2026-12-14 | OD-02 Demand / MDI comes from the meter's own demand register, with the register interval matching the bill; it never falls back to instant kW, and meters with no demand register are not used. Incomers on separate bills each keep their own peak; incomers on the same bill are added interval by interval and the highest sum is the peak. A missing meter gives no number and a notice ("communication lost"). A partly missing month shows the peak from the days with data plus "data for N of M days". Every screen says which reading it used | five demand calculations disagree today and one shared rule is needed; details wait for the engineer's answers | owner |
| 2026-12-14 | OD-03 Gap energy is the counter after minus the counter before, spread evenly over the gap minutes, each minute going to its own tariff period, and labelled estimated | today the whole gap lands in the minute before it, often in the wrong tariff period | owner |
| 2026-12-14 | OD-04 Average per day is total energy divided by the days with data, shown with "data for N of M days" | today's average divides by the wrong number of days (4,941 over 20 days showed 247) | owner |
| 2026-12-14 | OD-05 A retired meter gets a retirement date and counts in totals up to that date (replaces the 2026-12-04 rule that removed it from all past totals) | retired meters vanished from past totals, so old figures changed | owner |
| 2026-12-14 | OD-06 Each tariff rate has a start date and old months keep their old rates; only admins change past rates and every change is logged; seasons only if needed; taxes later | changing a tariff repriced all past months | owner |
| 2026-12-14 | OD-07 At the pilot a person watches alarms on the EMS screen; email and SMS/WhatsApp come later | owner's choice for the pilot | owner |
| 2026-12-14 | OD-08 The repo stays public | stays public on purpose | owner |
| 2026-12-14 | OD-09 Stop mirroring SQL Server migrations and repositories; restart only when a client pays for it | double work for an engine no client uses yet | owner |
| 2026-12-14 | OD-10 Pakistan time (UTC+5, no daylight saving) only for the first release | a known limit for the first release; other time zones come later | owner |
| 2026-12-14 | OD-11 A partial site total shows the sum of the meters that have data plus "data from 4 of 5 meters (Feeder C: communication lost)", naming the missing meter and why | a missing feeder must not silently look like a full total | owner |
| 2026-12-14 | OD-12 Power factor uses net reactive energy: PF = kWh / sqrt(kWh squared + (lagging kvarh - leading kvarh) squared) over the period; several meters add their energies first and PFs are never averaged; how the meter's lagging and leading counters are read is confirmed in the hardware test | the old formula used lagging only and was copied in 5 places | owner |
| 2026-12-14 | OD-13 RC1 is ready only when every gap is closed, with no accepted exceptions; which gaps count is still to confirm | owner's choice | owner |
| 2026-12-15 | Add gadget settings to the edit form of new dashboards (card L5.5): options per gadget type, Measurement and Sources hidden where a type has none. This is not the three new gadgets (A4), which stay on hold | users cannot change gadget options in new dashboards; owner approved this card on 2026-12-15 | owner |
| 2026-12-15 | L5.2a closed with no new PR: an earlier change merged on 2026-12-09 (#251) already did every item | no duplicate work | orchestrator |
| 2026-12-15 | Collector test helper pauses TimescaleDB background jobs after each migration file it applies | refresh jobs started by re-created policies ran GRANTs against the views mid-migration and failed at random | owner (rule 2 approval) |
| 2026-12-16 | The Linux upgrade script now pauses TimescaleDB jobs and waits for them before undoing marked changes, and both scripts recognise job workers by their job id | the pause step was never called on Linux and the old check never matched a job worker | owner |
| 2026-12-16 | Per-PR owner approval ends; the orchestrator merges when CI is green, the branch is up to date and 2 reviewers say merge-ready (docs-only PRs: 1 reviewer); owner gets a daily summary | move to completion | owner |
| 2026-12-16 | Completion plan approved: demo-ready, then client-plant pilot; plan approval counts as the rule-2 and rule-4 yes for its items | one approval for the agreed scope | owner |
| 2026-12-16 | QA adds three gates before the pilot: golden-number tests on the real database, a site rehearsal (clean install, 7-day soak, fault and restore drills), and a tagged release candidate | per-PR tests run mostly on mocks and never prove an install | owner |
| 2026-12-16 | Cost splits long windows (over 62 days) at whole hours, so no hour is counted twice at a cut (C-7, gap N3); no SQL change | an off-hour start made the 62-day cut fall inside an hour that both pieces returned | owner (completion plan) |
| 2026-12-16 | Password history fails closed: if the history cannot be read, a password change or reset is refused with a plain message (plan item D-4, gap G21) | reuse must not slip through while the database has a problem | owner (plan approval) |
| 2026-12-16 | Cost skips the part hour before an off-hour start when it checks data completeness (C-7 follow-up). The hour that holds an off-hour end is judged against the whole hour, and an hour still in progress is counted but never flagged. The report-path difference at the part hour (DB-L1) is left as is | the cost never counts that part hour, so a complete window showed a false "incomplete" warning; the running hour lags a few minutes | orchestrator (within C-7) |
| 2026-12-16 | Backups get an optional second copy (-CopyTo / -c) verified by checksum, a nightly-task install script (no password stored), and a restore check that also covers the app schema (counts and row hashes only) (D-2, gaps DB-M1 and N5) | the only backup sat on the database disk, the CI restore check ignored users, hierarchy, tariff, reports and audit, and no script installed the nightly job | owner (completion plan) |
| 2026-12-16 | Data health (top-bar pill, data-health API, 5 minute alarm check) is measured only from each meter's first reading; under 10 minutes of history shows "Collecting data" and raises no alarm. Thresholds unchanged. Counters are still not included (DB-M8 left as is) | a new install or a long outage gap showed a false bad value or alarm because the window reached back before collection started (plan item B-3, gap G10) | owner (completion plan 2026-12-16) |
| 2026-12-17 | A site or meter that has never sent a reading shows "Collecting data" for 15 minutes; after that it shows "No data received since <time>" (the collector's first start, or the meter's enabled time if later) and the data-health alarm fires. The cause is split: no collector heartbeat = "Collector not connected (PC/network)"; heartbeat but no readings = "Collector running, no meter replies (RS-485/gateway/setup)". A newly enabled meter gets 15 minutes, or until its first good reading, before it counts as missing. The collector writes a heartbeat every 15 s and each device records when it was enabled (migration 0022, plan item F-17) | a silent collector must not hide behind "Collecting data" forever, and a setup problem is not "communication lost" | owner (answers 4 and 41, 2026-12-17) |
| 2026-12-17 | "No data received since <time>" with the cause is also shown when a working site, or a single meter, stops sending for 15 minutes (not only on a site that never reported); the percentage stays and the site and node views follow the same rule (F-17 follow-up) | a silent meter on a site that used to work must not look healthy | owner ("yes show it", 2026-12-17) |
