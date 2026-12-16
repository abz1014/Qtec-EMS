# Qtec EMS

## Owner rules

1. Merging: the orchestrator merges a PR when CI is green, the branch is up to date with main, and 2 independent reviewers say merge-ready (docs-only PRs: 1 reviewer). The owner gets a short daily summary: what merged, what is next, anything stuck. (Owner decision, 2026-12-16; it replaces per-PR approval.)
2. Work on `edge/collector/internal/**`, `edge/collector/templates/**`, `db/migrations/**`, `db/mssql/migrations/**`, or the energy, cost or demand calculations may start without a further yes only when it is an item of the owner-approved completion plan of 2026-12-16 (name the plan item ID in the PR). Anything outside that plan needs the owner's approval BEFORE the work starts. Engineering decisions (for example, how a number is calculated) come from the owner; code never guesses one. If a decision is missing, the work waits.
3. Every PR description starts with "Plain summary" in simple English, no jargon: What changed (2-3 sentences); Why; What could break; How the owner can check it by hand, in the browser or on the meter.
4. The API Windows service and the installer (plan item D-1) are approved. Any other new dependency, database engine, service, CI workflow or feature area needs the owner's approval.
5. Keep `docs/decisions.md`: one line per decision (date | decision | reason | who decided). Add a line whenever a decision is made.
6. A feature is built only when a client or a sale needs it. Matching PME is not a reason by itself.

## Repo map

- `apps/api`: NestJS API (REST, OpenAPI spec in `apps/api/openapi.yaml`).
- `apps/web`: React web app (Vite, Playwright e2e).
- `packages/contracts`: shared types and schemas used by the API and web app.
- `edge/collector`: Go meter collector (Modbus polling, meter templates).
- `db/migrations`: PostgreSQL migrations.
- `db/mssql/migrations`: SQL Server migrations.
- `docs`: design notes, setup guides, and `decisions.md`.
- `tools`: dev, QA, demo and redesign scripts.
