# Qtec EMS

## Owner rules

1. Nothing merges without the owner's explicit approval in chat.
2. No change to `edge/collector/internal/**`, `edge/collector/templates/**`, `db/migrations/**`, `db/mssql/migrations/**`, or the energy, cost or demand calculations without the owner's approval BEFORE the work starts.
3. Every PR description starts with "Plain summary" in simple English, no jargon: What changed (2-3 sentences); Why; What could break; How the owner can check it by hand, in the browser or on the meter.
4. No new dependency, database engine, service, CI workflow or feature area without the owner's approval.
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
