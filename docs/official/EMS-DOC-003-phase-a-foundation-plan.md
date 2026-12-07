# EMS-DOC-003: Phase A “Foundation” Implementation Plan

**Q-Tech Energy Management System (EMS)**

## 0. Document control

| Field | Value |
|---|---|
| Document ID | EMS-DOC-003 |
| Title | Phase A “Foundation” Implementation Plan |
| Version | 1.1 |
| Date | 2 December 2026 |
| Status | Approved — owner accepted all §6 defaults on 2 December 2026 |
| Owner | Q-Tech EMS team |
| Audience | Q-Tech engineers, managers and future team members |
| Source of truth | This file in the repository: `docs/official/EMS-DOC-003-phase-a-foundation-plan.md`. |
| Classification | Internal. Contains no passwords, keys or personal data. |

### Inputs

- EMS-DOC-002, PME comparison study (Word document, not in the repository).
- Approved v2.1 redesign mockups (claude.ai artifact, private).
- [EMS-DOC-001](EMS-DOC-001-architecture-and-development-record.md), Architecture and Development Record.

### Change log

| Version | Date | Author | Change |
|---|---|---|---|
| 1.0 | 2026-12-02 | Q-Tech EMS team | First issue of the plan. |
| 1.1 | 2026-12-02 | Q-Tech EMS team | Owner approved all six section 6 decisions (defaults accepted). Added the meter-agnostic product principle. Made load-type wording generic. |

---

> **Product principle.** Q-Tech EMS is meter-agnostic. It connects to any Modbus meter through a per-model register template (the Schneider PM5500 is the first template validated on real hardware, not the target). It assumes nothing about a site's loads: the owner states which meter serves which system, and the hierarchy is configured from that — there are no built-in load categories. Meter names in this plan (Main Incomer, HVAC Plant, Production Line, Lighting & Office, mtr-10…13) are simulator/demo examples only.

---

# Q-Tech EMS: Phase A "Foundation" implementation plan

This plan is based on reading the code in `D:\Qtec-EMS-wt\demo-main`. That checkout is 3 commits behind `origin/main`, which adds EMS-DOC-001 and fixes #44 and #45, so workers must branch from `origin/main`. I also read EMS-DOC-001 through `git show origin/main:docs/official/...`, the hybrid plan, the db contract, the PME findings and part 4, and the v2.1 mockup builders (`scratchpad/build/css.py`, `helpers.py`, `s_dash.py`).

---

## 1. Phase A scope

**In scope**

1. **App shell (H1, H10).**
   - Top nav with six activities: Dashboards · Diagrams · Trends · Alarms · Reports · Saved Reports.
   - Persistent header:
     - site selector;
     - an alarm counter slot (in A it shows the number of offline meters; priority counters come in B);
     - Data health %;
     - Live indicator;
     - PKT clock;
     - role and user menu;
     - theme toggle.
   - The line "All times Asia/Karachi (PKT, UTC+5)".
2. **Design system v2.1.**
   - Tokens for light (default) and dark.
   - Inter, bundled locally because the LAN has no internet.
   - Panels with 14–16 px radius, pills, shadow-separated surfaces, gentle motion, and `prefers-reduced-motion` respected.
   - Orange `#EE7A12` used only for brand, selection and primary actions.
   - Primitives, plus a chart wrapper v2 with smoothing, gradients and no-data hatching.
3. **Library panel (H2)** as a shared component, used by Dashboards and Diagrams in A.
4. **Hierarchy (H3).**
   - Site › Area › Feeder › Meter data model and API.
   - A Sources picker used everywhere.
   - An engineer editor in the app (Setup › Hierarchy).
   - Energy-balance service: parent total meter vs the sum of its children.
5. **Dashboards (H4).**
   - Gadget framework: type + sources + measurement + period, compare mode, maximize, menu with CSV export.
   - System dashboard "Plant Summary".
   - Library persistence with "Save as…" and per-gadget edit forms, so operators can have personal dashboards and engineers can have shared ones.
6. **Device page (part of H5).** It replaces Meter Detail, with tabs:
   - Volts/Amps.
   - Power Quality (basic): PF, V/I imbalance, frequency. THD waits for template tags, which come in D.
   - Energy & Demand.
   - Logs: device events.
   - Setup (read-only): template, unit, connection, tag and quality table.

   Diagrams landing: a "Devices" library tree organised by the hierarchy, plus a live status grid.
7. **Auth and roles (H9, closes D-04 for the LAN case).**
   - Local users, argon2id, server-side sessions, roles viewer/operator/engineer/admin.
   - Login page, users admin page, audit log, protected SSE.
   - Optional HTTPS from certificate files.
8. **Data health %** query and endpoint (the same definition will feed the Phase B Data Health page).
9. **Interim homes for existing pages:**
   - Energy goes to Trends › Energy.
   - Events goes to Alarms › Events.
   - Both get the new styling.

**Out of scope for A**

- Alarm engine, incidents and acknowledgement (B).
- Data Health page (B; A ships only the header % and the gadget).
- Trends workspace (C).
- Tariff, cost and MDI engine (C). A only stores the contract-MDI number for the gauge.
- Reports and Saved Reports content (D). In A these tabs show an explanatory empty state.
- Single-line drawing (D).
- Drag-and-resize dashboard layout (C).
- AD, LDAP and SSO.
- **Any change to the edge collector.** This means the soak evidence remains valid and no new soak is needed.

**Decision on H5.** The device page with tabs belongs in A, because it replaces `/meters/:id` and is the drill-down target for every gadget. Drawing the single-line diagram stays in D. Until then, the Diagrams landing (hierarchy tree plus device cards) is the navigation surface.

**Decision on the dashboard grid: "configurable-lite".**

- Dashboards are JSON documents (`DashboardDoc v1`) rendered on a fixed 12-column grid. Each gadget has a span preset (3/4/5/6/12) and position is list order.
- System dashboards (Plant Summary; "Energy Overview" is optional) live in code as read-only documents.
- Users can:
  - "Save as…" into My or Shared (Shared requires engineer);
  - edit a gadget through a form (sources, measurement, period, compare, type among the registered ones, span);
  - add, remove and reorder gadgets with move up/down;
  - rename and delete.
- Drag and resize are deferred.

Why this option:

- H4 requires personal and shared dashboards, and auth needs a real write path to gate.
- The persistence layer is small and is reused by trends (C) and reports (D).
- A drag grid is the expensive, bug-prone part and gives little operator value. PME reviewers also criticise free-form gadget builders.

The alternative was a fixed Plant Summary only, with persistence deferred. It is cheaper by about 2 tasks, but it leaves H2's "Shared / My" panes empty and pushes the library schema risk into C.

---

## 2. Architecture decisions

### AD-A1 Hierarchy model

**Recommendation.** Store the hierarchy in API-owned tables in a new `app` schema, as an adjacency list plus a materialised path:

- `app.hierarchy_node`:
  - `id` varchar(64) BIN2 slug, `site_id` FK `site`, `parent_id` (self FK, null for the site root);
  - `kind` in (`site`, `area`, `feeder`, `meter`), `name` nvarchar(200);
  - `device_id` (FK `device`, required if and only if `kind = 'meter'`);
  - `is_total` bit: this meter measures its parent's total, e.g. the Main Incomer under the site root;
  - `sort_order`, `path` varchar(850) such as `/site1/prod/f3/`, `depth`.
- `app.hierarchy_revision`: `id`, `site_id`, `sha256`, `doc` JSON, `created_by`, `created_at`. It follows the existing `config_revision` pattern, so it gives history and rollback.

**Path vs closure table vs recursive CTE.** The tree is small (fewer than 1,000 nodes), it is rewritten as a whole on save, and subtree queries become an indexed `path LIKE @prefix + '%'` that behaves the same on PG and MSSQL. A closure table would be overkill. Recursive CTEs work on both engines, but they are harder to keep identical across them.

**Relationship to existing tables.**

- `site` and `device` stay owned by collector YAML sync (`edge/collector/internal/storage/pg/sync.go`).
- The hierarchy only references them.
- Devices not placed in the tree are computed at read time into a virtual "Unassigned" folder, so new YAML devices appear automatically.
- Devices that sync has disabled (removed from YAML) keep their nodes and show a "Retired" badge. They are never counted in any total, energy or balance, past periods included (owner decision 2026-12-04, which replaces the earlier rule that retired meters stay in historical balance). A retired meter's own history stays readable when it is picked as a single device.
- The collector stays untouched.

**Editing in A.** Engineers edit in the app (Setup › Hierarchy):

- a list-based tree editor: add area or feeder, rename, move by choosing a parent, assign a meter, mark a total meter;
- save sends `PUT /hierarchy` with the whole document and `If-Match: <revision>` (409 on conflict);
- JSON export and import support commissioning.

**Alternatives rejected:**

- `hierarchy:` in `site.yaml` synced by the collector. It touches soak-tested code, needs restarts, and PME's CSV/CLI hierarchy is a documented pain point.
- A drag-and-drop editor. Deferred.

**Energy balance.** For node N: the total meter of N vs the sum over each child of the child's total meter, or the child meter itself. The service reuses `HistoryRepository.energy()`, so no new time-series SQL is needed. It returns the per-bucket residual as a percentage with completeness flags.

### AD-A2 Library and item persistence

`app.library_item`:

| Column | Notes |
|---|---|
| `id` | char(36) uuid text, lowercase BIN2 (contract rule 5) |
| `kind` | `dashboard`; later `trend`, `report`, `alarm_view` |
| `scope` | `shared` or `private` |
| `owner_id` | FK `app.app_user` |
| `site_id` | |
| `name` nvarchar(200), `folder` nvarchar(200) | |
| `doc` | jsonb / nvarchar(max) ISJSON |
| `schema_version` smallint | |
| `revision` int | optimistic concurrency |
| `created_at`, `updated_at`, `deleted_at` | soft delete |

- System items are not stored. They ship in code (`apps/api/src/library/system/*.json`) so they are versioned with the app and read-only by construction.
- Docs are validated in the API by a versioned schema. Use `zod`, shared with the web app through `packages/contracts`.
- SQL never looks inside `doc`, which keeps it portable.

### AD-A3 Auth

- **Accounts.** Local users in `app.app_user`: `id`, `username` BIN2 unique, `display_name`, `role` in (`viewer`, `operator`, `engineer`, `admin`), `password_hash` (argon2id through `@node-rs/argon2`, which ships prebuilt Windows binaries and needs no compiler or internet), `disabled`, `failed_count`, `locked_until`, `password_changed_at`.
- **Sessions.**
  - Opaque random 32-byte token in an `ems_session` cookie: HttpOnly, SameSite=Strict, `Secure` when HTTPS, Path=/.
  - Stored as sha256 in `app.user_session` (`id`, `user_id`, `created_at`, `last_seen_at`, `expires_at`, `ip`, `user_agent`).
  - Idle timeout 12 h (one shift), absolute 7 days.
  - Revoked on logout, role change or password change.
  - **Not JWT:** immediate revocation and role changes matter more here, there is a single server, and the same tables port to MSSQL.
- **CSRF.** SameSite=Strict, plus a required `X-EMS-CSRF: 1` header on non-GET requests (the API client always sends it), plus an Origin/Host check on unsafe methods.
- **Login protection.** After 5 failures the account locks for 15 minutes. There is also an in-memory per-IP limiter. Generic error text.
- **Guards.**
  - A global Nest guard (`AuthGuard`) is deny-by-default.
  - `@Public()` only on `/health` and `/auth/login`.
  - `@Roles('engineer')` and similar on writes.
  - The permission matrix lives in `packages/contracts/src/permissions.ts` and is shared with the web app, so buttons can explain why they are disabled, as in PME.
- **SSE.**
  - `/live` checks the session in `LiveController.stream` before `reply.hijack()`. `EventSource` sends cookies on the same origin, and Vite proxies `/api` in dev.
  - The relay revalidates subscribed sessions every 60 s and ends streams whose session is revoked or expired.
  - The client's existing reconnect logic in `shared/live/connection.ts` then gets a 401, and the app routes to login.
- **Bootstrap.**
  - CLI `pnpm --filter @qtech-ems/api cli users add <name> --role admin`. The password comes from an interactive prompt or `EMS_ADMIN_PASSWORD_FILE`, never from argv.
  - The API refuses to start with `API_ALLOW_REMOTE=1` if auth is off or no admin exists.
- **Dev/demo mode.**
  - `AUTH=off` is accepted only when the host is loopback (reusing `isLoopbackHost` in `apps/api/src/config.ts`). It logs a warning, and every request acts as `dev (engineer)`.
  - Demo scripts use it, which keeps the demo stack running with no login.
- **TLS.** Optional `TLS_CERT_FILE` and `TLS_KEY_FILE` (Fastify https). Required when `API_ALLOW_REMOTE=1` unless `TLS_OFFLOAD=1` (a reverse proxy handles TLS).
- **Audit.** `app.audit_event` records: login ok/fail, logout, user changes, hierarchy saves, library writes, settings changes.

### AD-A4 DB access, roles and SQL Server parity

**Two pools in the API.**

- The history pool stays as it is: read-only, `default_transaction_read_only=on` (`apps/api/src/db/db.service.ts`).
- A new `AppDbService` pool (max 3) writes only to the `app` schema.
- Both use the same login.
- The PG migration creates a NOLOGIN role `ems_app_rw` with DML on schema `app` and SELECT on history. Deployment grants it to the API login, so no secrets go into migrations.

**New repository seams** (abstract classes used as injection tokens, the same pattern as `apps/api/src/history/history.repository.ts`):

- `UserRepository`
- `SessionRepository`
- `HierarchyRepository`
- `LibraryRepository`
- `SettingsRepository`
- `AuditRepository`

`PgAppRepositories` is built now. `MssqlAppRepositories` is also built in A (task A15, using the `mssql`/tedious driver) and tested in api-ci against the same mssql image that mssql-ci uses. `DB_ENGINE=mssql` stays rejected at startup until F6 delivers `MssqlHistoryRepository`, but the app half is proven.

**New migrations.**

- PG: `db/migrations/0007_app_schema.up/down.sql`. The down migration only drops the `app` schema objects; there are no Timescale jobs, so the `-- ems:pause-jobs` marker is not needed. The applier's up/down/up runs in db-ci.
- MSSQL: `db/mssql/migrations/0008_app_schema.up/down.sql` with:
  - `app` schema;
  - sequences for bigint ids;
  - BIN2 identifiers, `datetime2(6)` UTC, ISJSON checks, the uuid-as-char(36) rule;
  - `ems_app_role` with DML on `app` and SELECT on `dbo` history.

**Docs.** `docs/db-contract.md` gets section 3.5, "app schema mapping", and its coverage checklist is extended. The hybrid plan's cutover (section 11) gets a step "copy `app.*` once (small)". In option 2, MSSQL `app` tables stay empty because sync streams do not carry them.

**Portable SQL rules for the app repositories:**

- no `ON CONFLICT`: use INSERT, and UPDATE with a `revision` check;
- no arrays: pass lists as JSON (`OPENJSON` in T-SQL);
- no `RETURNING`/`OUTPUT` asymmetry: ids are generated in the API, uuid text.

`app.site_setting` (`site_id`, `key`, `value` JSON) holds `contract_mdi_kw` and `emission_factor_kg_per_kwh`, which the Plant Summary gauges use.

### AD-A5 API surface

All endpoints are under `/api/v1` and additive. Existing endpoints and DTOs stay unchanged, so `openapi.spec.ts` only grows.

| Endpoint | Purpose |
|---|---|
| `POST /auth/login`, `POST /auth/logout`, `GET /auth/me` | Session handling. `me` returns user, role and a permission list. |
| `GET /users`, `POST /users`, `PATCH /users/:id`, `POST /users/:id/password`, `DELETE /users/:id/sessions` | Admin. |
| `GET /sites` | Site selector. |
| `GET /hierarchy?siteId=` | `{revision, nodes[], unassigned[], retired[]}` |
| `PUT /hierarchy` | Engineer, with `If-Match`. |
| `GET /hierarchy/revisions` | Revision history. |
| `GET /nodes/:id/energy-balance?from&to&grain` | Balance series. |
| `GET /data-health?nodeId&from&to` | `{pct, goodSlots, expectedSlots, devices:[{id, pct, lastGood}]}` |
| `GET /library?kind=dashboard` | System + shared + mine. |
| `GET/POST/PUT/DELETE /library/items/:id` | Library CRUD. |
| `GET /settings/site/:id`, `PUT /settings/site/:id` | Engineer. |

**Data health definition.** Over enabled devices' analog tags, the share of (tag, minute) slots with `sample_1m.n_good > 0` among the expected minutes in the range. Minutes with no row count as missing. This needs a new `HistoryRepository.dataHealth(deviceIds, from, to)` method returning `[{device_id, good_slots, last_good}]`; `expected` is computed in the service. Portable SQL: `SUM(CASE WHEN n_good>0 THEN 1 ELSE 0 END) GROUP BY t.device_id`. The result is cached for 60 s.

### AD-A6 Frontend architecture

**Folder layout in `apps/web/src`:**

| Folder | Contents |
|---|---|
| `design/` | `tokens.css` (replaces `theme/tokens.css`), `primitives/` (Panel, Pill, Button, Segmented, Tabs, Menu, Dialog, Tooltip, EmptyState, Skeleton, Field and Select, DisabledReason), `quality/` (QualityValue, QualityPill with shape plus colour as in mockup `sh-*` symbols, DataHealthPill, NoData hatch), `charts/` (EChart v2) |
| `app/` | `Shell` (header and top nav), `routes.tsx` built from per-feature route arrays, `auth/` (AuthProvider, RequireRole, LoginPage) |
| `features/dashboards/` | `gadgets/` registry: kpi, period-compare bars, ranking, heatmap, line profile, recent events, device status table |
| `features/diagrams/` | Landing and the `device/` tabs |
| `features/trends/` | Energy page moved here |
| `features/alarms/` | Events page moved here |
| `features/setup/` | Hierarchy editor, users, site settings |
| `features/reports/` | Empty states |
| `shared/hierarchy/` | Tree store, `SourcesPicker`, `resolveSources(node) → device/tag pairs` |
| `shared/library/` | `LibraryPanel` (System/Shared/My, search, add gated by role) |

**No separate design-system package yet:** there is one consumer. An eslint `no-restricted-imports` rule stops feature code from importing `echarts` directly or `fetch`.

**`packages/contracts`** is new and source-only TS (no build). It holds DTO types, zod schemas for `DashboardDoc` and `HierarchyDoc`, the permission matrix and period presets. The api uses it through ts-jest paths and the web app through a Vite/tsconfig path. This removes the drift between `apps/web/src/shared/api/types.ts` and the API DTOs.

**Theming.**

- `data-theme` on `<html>`, light by default, choice persisted in localStorage.
- Existing Tailwind colour names (`power`, `live`, `good`, …) stay as aliases mapped to the new tokens (`tailwind.config.ts`), so not-yet-migrated pages keep rendering during the transition.
- Fonts: `@fontsource-variable/inter` replaces Geist and Bricolage.

**Charts (EChart v2, in `design/charts`):**

- The theme is built from CSS variables and re-applied on theme change.
- `smooth` with `smoothMonotone:'x'` so smoothing never draws peaks beyond real min/max.
- Gradient area fills.
- `connectNulls:false`; non-good quality becomes null plus a hatched `markArea` labelled "no data".
- Period and timezone subtitle helper.
- Animations off under `prefers-reduced-motion`; 300 ms update animation otherwise.
- Register Heatmap and VisualMap. ECharts stays in a lazy chunk.

**Live data.** Keep `shared/live` (zustand plus SSE). Gadgets subscribe through narrow selectors (per device/tag) so a 1 Hz tick re-renders only the gadgets affected.

**Mock mode.** `shared/api/mock/index.ts` becomes a handler registry (`mock/handlers/{auth,hierarchy,library,health,history}.ts`):

- mock auth is always logged in, with a dev role switcher shown only in mock mode;
- hierarchy fixture for the 4 simulated meters plus the Main Incomer as total;
- library stored in localStorage;
- data health computed from the mock engine.

Each feature task adds its own handler file, which avoids merge conflicts.

---

## 3. Work breakdown and waves (max 5 parallel)

Sizes: S ≈ ½ day, M ≈ 1 day, L ≈ 1.5–2 days (split into ≤ ~600-line PRs where noted). Each task gets its own worktree `D:\Qtec-EMS-wt\a<n>-<slug>`.

### Wave 1: plumbing (5 parallel)

- **A1 Design tokens v2.1 and fonts** (M).
  - Files: `apps/web/src/design/tokens.css`, `tailwind.config.ts`, `index.css`, `app/theme.tsx`, `package.json` (Inter in, Geist and Bricolage out).
  - Accept:
    - light is the default and dark toggles;
    - old colour aliases still resolve;
    - contrast ≥ 4.5:1 for text tokens in both themes (unit test computing ratios from the token file);
    - reduced-motion media query zeroes transitions;
    - the 92+ existing tests are green.
- **A2 Web plumbing refactor** (M).
  - Per-feature route arrays.
  - Split `shared/api/types.ts` by domain.
  - Mock handler registry.
  - `packages/contracts` skeleton wired into both apps, plus `pnpm-workspace.yaml`.
  - The API client sends `credentials:'same-origin'` and the CSRF header; a 401 hook.
  - Accept: no behaviour change; api-ci and web-ci green.
- **A3 DB app schema, PG 0007 and MSSQL 0008** (M).
  - Tables: `app_user`, `user_session`, `audit_event`, `hierarchy_node`, `hierarchy_revision`, `library_item`, `site_setting`; roles; indexes (`hierarchy_node(site_id, path)`, `library_item(kind, site_id, scope, owner_id)`).
  - `docs/db-contract.md` section 3.5.
  - Accept:
    - db-ci up/down/up green;
    - mssql-ci applies 0008 and the schema test (`edge/collector/test/mssqlschema`) asserts the column and type mapping for `app.*`;
    - the golang-migrate version check passes.
- **A4 API foundation** (M).
  - `AppDbService` (write pool), the app repository abstract classes, and `PgAppRepositories` (users, sessions, settings, audit).
  - `@fastify/cookie`; `config.ts` gains `AUTH`, `TLS_*`, `TLS_OFFLOAD`.
  - Global guard skeleton (allow-all while `AUTH=off`).
  - Accept:
    - `config.spec.ts` covers `AUTH=off` being rejected on a non-loopback host;
    - repository e2e against throwaway PG;
    - services import nothing from `pg`.
- **A5 Data health query** (S–M).
  - `HistoryRepository.dataHealth` with the PG implementation and the T-SQL text written in a doc comment for F6; `GET /data-health`; 60 s cache.
  - Accept:
    - e2e with seeded `sample_1m` gaps gives the exact percentages;
    - p95 ≤ 500 ms for 50 devices over 24 h on the dev PC (documented measurement).

### Wave 2: core blocks (5 parallel)

- **A6 UI primitives and quality primitives** (L, 2 PRs). Depends on A1.
  - Accept:
    - RTL tests for each primitive (keyboard: Tabs arrow keys, Menu Esc and focus return, Dialog focus trap);
    - QualityValue never renders a number for quality ∉ {0,1} (port the existing `quality.ts` tests);
    - shapes plus text, not colour only.
- **A7 Chart wrapper v2** (M). Depends on A1.
  - Accept:
    - unit tests on option builders (nulls stay null, monotone smoothing set, reduced-motion disables animation);
    - heatmap registered;
    - the ECharts chunk is lazy (build-size check).
- **A8 App shell and activity routing** (M). Depends on A1 and A2.
  - Header per H10; top nav; site selector.
  - Legacy redirects: `/` → `/dashboards`, `/meters[/:id]` → `/diagrams[/devices/:id]`, `/energy` → `/trends/energy`, `/events` → `/alarms/events`.
  - Old pages mounted at the new routes.
  - Reports and Saved Reports show an empty state.
  - Accept: route tests for every redirect; skip link; the mobile nav still works; the PKT clock test.
- **A9 Auth API** (L, 2 PRs).
  - a: login, logout, me, sessions, guards, CSRF, lockout, SSE gate and revalidation.
  - b: users admin endpoints, audit, bootstrap CLI, TLS options.
  - Depends on A3 and A4.
  - Accept:
    - e2e: unauthenticated → 401 on every route except `/health` and `/auth/login`;
    - role matrix test table generated from `permissions.ts`;
    - SSE returns 401 without a cookie and closes within 60 s after revoke;
    - a CSRF-less POST gets 403;
    - lockout after 5 failures;
    - a sentinel test that the password and token never appear in logs.
- **A10 Hierarchy API** (L, 2 PRs). Depends on A3 and A4.
  - a: `HierarchyRepository` (PG), GET and PUT with validation (single root per site, `kind` nesting rules, at most one `is_total` per parent, meter ↔ device, no cycles, path rebuild, 409 on a stale revision), revisions, the computed Unassigned and Retired sets.
  - b: energy-balance service and endpoint.
  - Accept: validation unit tests; e2e round-trip; balance e2e with seeded energy (incomer = Σ feeders ± x %).

### Wave 3: features (5 parallel)

- **A11 Auth web** (M). Depends on A8 and A9.
  - Login page, AuthProvider, 401 → login with return URL, role chip, logout.
  - `RequireRole` and `DisabledReason` tooltips.
  - Users admin page.
  - Mock auth handler.
  - Accept: RTL tests for gating per role; mock mode boots logged in.
- **A12 Hierarchy UI building blocks** (M). Depends on A6 and A10a.
  - Hierarchy store, `SourcesPicker` (search, multi-select, keyboard tree), `LibraryPanel`, `resolveSources`.
  - Accept: tree keyboard navigation per the ARIA tree pattern; resolver unit tests (total meter vs sum of children).
- **A13 Gadget framework** (L, 2 PRs). Depends on A6 and A7.
  - `DashboardDoc v1` (zod, in contracts), gadget registry, period presets with compare mode ("Today over yesterday", "This week over last week").
  - Gadget chrome: title with unit, period and PKT subtitle, maximize, menu (Maximize, Export CSV, Edit).
  - Gadgets: KPI, period-compare bars with a hatched day-in-progress bar, ranking with "not measured", hour × day heatmap, load profile with limit line, recent events, device status table.
  - Accept: one test per gadget for data mapping and the no-data path; CSV export test; maximize as a dialog with focus handling.
- **A14 Device page, part 1** (L). Depends on A6, A7 and A8.
  - `features/diagrams/device/` with the tabs shell and URL-synced tabs.
  - Volts/Amps tab: port `LivePanels`, `PhaseBars`, `TrendPanel`.
  - Energy & Demand tab.
  - Accept: port and extend `MeterDetailPage.test.tsx`; the never-connected and offline states are kept (from #43).
- **A15 MSSQL app repositories** (M). Depends on A9a and A10a.
  - `Mssql*Repository` for the app schema; `mssql` dependency.
  - New `api-ci` job `app-mssql` with the SQL Server service, which runs the shared repository contract tests against both engines.
  - Accept: the same test file passes for `postgres` and `mssql`; JSON and timestamps are identical.

### Wave 4: assembly (5 parallel)

- **A16 Dashboards activity and Plant Summary** (M). Depends on A12, A13 and A5.
  - The system document: site load from the total meter; energy today vs the same time yesterday; peak demand vs contract MDI when set; energy-weighted PF from `e_act_del` and `e_react_del`; meters online plus data health; weekly compare; feeder ranking; heatmap; load profile; recent events; balance KPI.
  - Accept: renders in mock and against the API; every number has a quality treatment; the "MDI not configured" state.
- **A17 Device page part 2 and Diagrams landing** (M). Depends on A14 and A12.
  - PQ basic tab, Logs tab (device events), Setup read-only tab (template, connection, tag and quality table from `ReadingsTable`).
  - Landing: tree plus device cards (replaces the Overview `MeterCard`).
  - Accept: tests per tab; a Retired badge.
- **A18 Setup: hierarchy editor and site settings** (M). Depends on A11 and A12.
  - Accept: engineer-only (operator sees the reason); 409 conflict UX; import/export JSON; MDI and emission-factor fields.
- **A19 Library persistence UI** (M). Depends on A13, A9 and A12.
  - Library API (server, PG) plus web: Save as (My or Shared by role), the gadget edit form using `SourcesPicker`, add/remove/reorder, rename/delete, mock handler.
  - Accept: an operator cannot write Shared (API returns 403 and the UI shows the reason); revision conflict handling; e2e.
- **A20 E2E, a11y and performance harness** (M). Depends on A8.
  - Playwright in `apps/web/e2e` against `vite preview --mode mock`, plus `@axe-core/playwright` on each activity in both themes.
  - Screenshots uploaded as CI artifacts (not pixel-asserted).
  - Bundle-size budget script.
  - Live-store tick benchmark.
  - Added to `web-ci.yml`.

### Wave 5: cutover (3 parallel)

- **A21 Interim Trends and Alarms restyle; header live pieces** (M).
  - Energy and Events pages moved onto the primitives and chart v2.
  - Header data health % (polls `/data-health` every 60 s) and the offline-meters counter.
- **A22 Cutover and cleanup** (M).
  - Delete `features/overview`, `features/meters`, the old `theme/tokens.css` and the alias colours.
  - Demo scripts in `tools/`:
    - `AUTH=off` for loopback demos;
    - hierarchy seed `tools/demo/hierarchy.emssim.json` imported through the CLI;
    - bootstrap-admin step.
  - Update `apps/api/openapi.yaml`, the READMEs, EMS-DOC-001 sections 3.3, 3.4, 7.2 (P-31, P-33 become Implemented) and 10 (D-04), plus the hybrid plan section 11.
- **A23 Hardening pass** (S–M).
  - Security review of the auth diff (the `/security-review` skill).
  - Fixes from the axe report.
  - Performance verification against the budgets; a session-expiry soak (2 h) with SSE.

---

## 4. Migration and compatibility

- **No long-lived feature flag; the strangler approach instead.**
  - From A8 on, the new shell is the root and old pages are mounted at the new routes through redirects.
  - Tailwind aliases (A1) keep old pages readable until A21/A22 restyle or delete them.
  - `main` stays demo-able after every merge.
- **Demo stack.**
  - The collector, `emssim` and the DB are unchanged.
  - The API runs with `AUTH=off` on loopback until the demo scripts switch to a seeded admin.
  - A hierarchy seed gives the Main Incomer (`mtr-10`, `is_total`) and areas/feeders for `mtr-11..13`. If no seed exists, the UI shows all meters under "Unassigned" with balance "not configured".
- **Hierarchy backfill.**
  - It is not stored by the migration. Data in schema migrations complicates `down`, and the "Unassigned" default is computed from `device` anyway.
  - A seed or import is an explicit, audited engineer action.
- **Migrations.**
  - PG 0007 and MSSQL 0008 only add the `app` schema. `down` drops it (and loses app data; documented).
  - No Timescale objects are touched, so no `-- ems:pause-jobs` marker is needed.
  - Existing endpoints and JSON shapes are unchanged.
- **Deployment step (documented).** Create the API login and grant `ems_app_rw` (PG) or `ems_app_role` (MSSQL). Create the first admin with the CLI.

---

## 5. Testing and quality gates

| Area | What is tested |
|---|---|
| Unit (vitest / jest) | Every primitive, gadget mapper, resolver, validator and permission-matrix entry. Keep the existing 92+ tests. |
| API e2e (existing throwaway-DB fixture `apps/api/test/db-fixture.ts`) | Auth matrix, CSRF, lockout, SSE gate, hierarchy round-trip and validation, library CRUD and conflicts, data health, balance. |
| Engine parity | A15 runs the same repository contract suite on PG and MSSQL in api-ci. |
| Browser e2e (Playwright, mock mode) | Login → Plant Summary; drill gadget → device tab; Sources picker; Save as personal dashboard; operator sees gated buttons; engineer edits the hierarchy; theme toggle; reduced motion. |
| Accessibility | axe with zero serious/critical issues; keyboard-only Playwright path through nav, tree, menus and dialogs; contrast test on tokens; `prefers-reduced-motion` emulated run. |
| Visual | Screenshots of every activity in both themes at 1440 and 1366 px, uploaded as artifacts and reviewed in the PR against the v2.1 mockup. No pixel gating, because font rendering differs across runners and the rule is to investigate flakes, not rerun. |
| Performance budgets | Shell plus dashboard route JS ≤ 300 KB gzip excluding the lazy ECharts chunk (≤ 350 KB gzip); first contentful paint < 1.5 s and Plant Summary interactive < 2.5 s on the dev PC over LAN; SSE tick store update ≤ 4 ms for 50 devices × 28 tags with no re-render of unaffected gadgets (benchmark plus React Profiler test); `/data-health` p95 ≤ 500 ms; login ≤ 300 ms (argon2 parameters tuned). |
| CI changes | web-ci gains a Playwright job (chromium only, browsers cached) and bundle budget. api-ci gains the app-mssql job. db-ci already covers 0007. mssql-ci gains the schema test for 0008. Path filters include `packages/**`. |

---

## 6. Decisions (owner-approved)

1. **Authentication scheme for the first client deployment.** Decided: default accepted (2 Dec 2026). Default: local accounts (argon2id, sessions), built so AD/LDAP can be added later behind the same session layer.
2. **TLS certificates.** Decided: default accepted (2 Dec 2026). Default: support certificate files plus a script that makes a self-signed certificate for the plant LAN. HTTPS is required whenever `API_ALLOW_REMOTE=1`. The client's IT may supply a certificate later.
3. **Dashboard editing depth in A.** Decided: default accepted (2 Dec 2026). Default: configurable-lite (Save as, gadget edit forms, reorder). Drag and resize come in C.
4. **Roles.** Decided: default accepted (2 Dec 2026). Default: four roles, viewer (wall screens), operator, engineer, admin. Users can see the whole site; per-area scoping waits until multi-site.
5. **Reports and Saved Reports tabs in A.** Decided: default accepted (2 Dec 2026). Default: visible, with an empty state that says "Available in a later release" and lists what is coming. The alternative is to hide them until D.
6. **Session policy.** Decided: default accepted (2 Dec 2026). Default: 12 h idle (one shift), 7 days absolute, 5-try lockout for 15 min. Viewer accounts on wall screens use the same policy.

---

## 7. Definition of done for Phase A

- All of A1–A23 merged under the merge rule.
- All workflows green on `main`.
- No legacy `features/overview` or `features/meters` code.
- Every route requires login when `AUTH=on`.
- The role matrix is enforced in both API and UI and covered by tests.
- The `app` schema exists on PG and MSSQL, and the repository contract suite passes on both.
- `db-contract.md` is updated.
- Plant Summary, Device page (5 tabs), Diagrams landing, Setup › Hierarchy, Users, and the Trends › Energy and Alarms › Events interim pages are all in the v2.1 style in both themes.
- axe clean, budgets met, and screenshot review signed off against the mockup.
- Collector code unchanged (`git diff phase2a-rc1..main -- edge/collector/internal` shows no Phase A changes).
- Docs updated: EMS-DOC-001 sections 3, 7 and 10, and the READMEs.

**Demo script (about 8 minutes, emssim stack with `AUTH=on`):**

1. The admin logs in and creates an operator and an engineer user.
2. The engineer opens Setup › Hierarchy, imports the seed, marks Meter 10 as the site total (the demo's Main Incomer), moves a feeder meter into an area (for example "Utilities") and saves. The revision appears.
3. Dashboards › System › Plant Summary:
   - site load ticks live;
   - energy today vs yesterday;
   - the ranking sums to the incomer;
   - the balance KPI shows a 1.8 % residual;
   - the header shows Data health 9x %.
4. Stop one simulated meter (emssim load override). Within about 15 s:
   - its value turns into a dash with a "comm fail" pill;
   - the header offline count goes to 1;
   - ranking shows "not measured".
5. Maximize the load profile and export CSV.
6. Click the ranking bar to open the Device page, then go through the Volts/Amps, Energy & Demand and Logs tabs. Logs show the comm_fail event in PKT.
7. Log in as the operator:
   - "Edit" on the system dashboard is disabled with its reason;
   - Save as → My dashboards → change the gadget period to "Last 7 days" → it persists after reload.
8. Toggle dark theme; turn on reduced motion and show that charts stop animating.

---

## 8. Timeline (max 5 parallel Sonnet workers)

| Wave | Tasks | Working days |
|---|---|---|
| 1 | A1–A5 | 1.5 |
| 2 | A6–A10 (split PRs) | 2 |
| 3 | A11–A15 | 2 |
| 4 | A16–A20 | 2 |
| 5 | A21–A23 | 1.5 |
| Buffer | merge queueing, since the up-to-date-with-main rule serialises merges; flake root-causing; review fixes | 1 |
| **Total** | | **about 10 working days** |

About 30 PRs in total. The critical path is A3/A4 → A9/A10 → A12/A13 → A16/A19 → A22.

**Conflict hotspots:** `app.module.ts`, `routes.tsx`, `openapi.yaml`, `packages/contracts/index.ts`. To manage them:

- A2 introduces per-feature route and handler registration.
- Each API module registers itself with a single line.
- `openapi.yaml` edits are batched into A22, with only additive paths before that.

### Critical files for implementation

- `D:\Qtec-EMS-wt\demo-main\apps\api\src\history\history.repository.ts` (seam pattern to copy for the app repositories; add `dataHealth`)
- `D:\Qtec-EMS-wt\demo-main\apps\api\src\db\db.service.ts` and `apps\api\src\config.ts` (read-only pool to keep, new write pool, AUTH and TLS config, loopback rule)
- `D:\Qtec-EMS-wt\demo-main\apps\api\src\live\live.controller.ts` (SSE auth gate before `hijack`)
- `D:\Qtec-EMS-wt\demo-main\apps\web\src\app\Shell.tsx`, `apps\web\src\app\routes.tsx`, `apps\web\src\theme\tokens.css`, `apps\web\tailwind.config.ts` (shell, routing, tokens)
- `D:\Qtec-EMS-wt\demo-main\apps\web\src\shared\api\mock\index.ts`, `apps\web\src\shared\ui\EChart.tsx` (mock handler registry, chart wrapper v2)
- `D:\Qtec-EMS-wt\demo-main\db\migrations\0005_config_revision.up.sql` and `db\mssql\migrations\0001_core_meta.up.sql` (patterns for the new `app` schema 0007 and 0008), plus `docs\db-contract.md`
