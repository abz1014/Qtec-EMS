# @qtech-ems/web

Q-Tech EMS web frontend: React 18, Vite, TypeScript (strict), Tailwind CSS, TanStack Query, Apache ECharts, Zustand.
In production the API serves the built `dist/` from the same origin, so the API base URL is empty.

## Run

```bash
pnpm install                 # from the repo root
pnpm --filter @qtech-ems/web dev          # http://localhost:5173, /api proxied to http://127.0.0.1:3118
pnpm --filter @qtech-ems/web dev:mock     # simulated API + live stream, no backend needed (VITE_MOCK=1)
pnpm --filter @qtech-ems/web lint | typecheck | test | build
```

Override the proxy target with `VITE_API_TARGET=http://host:port`. Mock mode fakes `/overview`, `/energy`, `/events`, `/devices`, `/devices/:id` (+ `/tags`, `/tags/:key/trend`),
`/devices/:id/latest`, `/health` and `/live`; other endpoints still go to the real API.
The mock lives in `src/shared/api/mock` and is never bundled unless `VITE_MOCK=1`.

## Routes

`/dashboards`, `/diagrams` (landing and `/diagrams/devices/:id`), `/trends/energy`, `/alarms/events`, `/reports`,
`/setup` (Hierarchy, Site settings, Users), `/account`, `/login`. Old bookmarks `/`, `/meters`, `/meters/:id`, `/energy`
and `/events` redirect to the new routes. Light theme is the default; dark is a toggle. Design tokens live in
`src/design/tokens.css` (v2.1); there are no legacy colour aliases.

## End-to-end tests, budgets and benchmark

Playwright (chromium only) runs in `e2e/` against `vite preview` of a `--mode mock` build, so data is
deterministic (`.env.mock` sets `VITE_MOCK=1` and is committed on purpose). The first run installs nothing for
you: run `pnpm --filter @qtech-ems/web exec playwright install chromium` once.

```bash
pnpm --filter @qtech-ems/web e2e         # every route renders, legacy redirects, keyboard nav, theme, reduced motion, 390 px menu
pnpm --filter @qtech-ems/web build && pnpm --filter @qtech-ems/web budget   # gzip budgets: shell+dashboard <= 300 KB, ECharts <= 350 KB
pnpm --filter @qtech-ems/web bench       # live store tick, 50 devices x 28 tags <= 4 ms (median)
```

### QA suite (`@qa`)

A reusable post-development QA loop: every route x theme (light, dark) x viewport (1440x900, 1366x768, 390x844)
is loaded once and checked for (1) console errors/warnings and React warnings, (2) 4xx/5xx or failed requests,
(3) axe serious/critical violations, (4) layout integrity (horizontal page scroll, clipped or overlapping text,
obscured/overlapping/zero-size controls, elements outside the viewport or panel, broken images, Inter not loaded)
and (5) a full-page screenshot. `e2e/qa/harness.spec.ts` proves each layout detector against known-bad markup.

```bash
pnpm --filter @qtech-ems/web qa          # preview build; writes e2e/qa-report/{report.json,summary.md,screenshots/}
pnpm --filter @qtech-ems/web qa:react    # Vite dev server: also surfaces React development warnings (e2e/qa-report-dev/)
```

The run fails on any error-severity finding; `outside-parent` is warn-only (heuristic) and moderate/minor axe
issues are informational. Add a reviewed, accepted exception to `e2e/qa/allowlist.json` (needs a `reason`); it
starts empty. CI runs this as the `qa` job, currently report-only (`continue-on-error`) with the summary in the
job summary and the report plus screenshots as the `qa-report` artifact.

Specs avoid clock values (the mock engine uses `Date.now()`), so they are time-tolerant. A failed run leaves a
trace under `e2e/test-results/`; open it with `pnpm exec playwright show-trace <trace.zip>`.

## Structure

```
src/
  app/            router (routes.tsx), shell/navigation (Shell.tsx), providers, theme switch
  theme/          tokens.css - the one place for colours/surfaces (CSS variables, dark + light)
  features/       one folder per screen: overview, meters, energy, events
  shared/
    api/          client.ts (typed fetch, ApiError, `api.*`), types.ts, queries.ts (react-query hooks), mock/
    live/         store.ts (zustand), connection.ts (SSE + reconnect), useLive.ts (hooks)
    lib/          format.ts, quality.ts, time.ts, useAnimatedNumber.ts
    ui/           Card, MetricTile, QualityBadge, StatusDot, Sparkline, EChart, LiveIndicator, Clock
```

## Conventions

- All HTTP goes through `shared/api/client.ts`; response shapes live only in `shared/api/types.ts`.
- Live data: one `EventSource` (`connectLive`) feeds `liveStore`. Read it with `useLiveDevice`,
  `useLiveValue`, `useLiveHistory`, `useLiveStatus`. Values are collected for 0.2 s
  (`LIVE_COLLECT_MS`), then drawn once. When SSE is down the overview is polled every 5 s and seeds
  the same store.
- A value with quality other than 0/1 or `null` is never rendered as a number. Use `MetricTile`
  or check `isDisplayable(q, v)`; show `—` plus the reason from `qualityInfo(q)`.
- Colours come from tokens (`text-power`, `bg-surface`, ...). Amber (`power`) means energy, cyan (`live`) means live.
  Add new colours in `tokens.css` and `tailwind.config.ts` only.
- Quality and status are never colour-only: pair with text/glyph, keep semantic landmarks and focus styles.
- Charts: use `shared/ui/EChart` (register extra ECharts parts there) and `cssColor('power')` for token colours.
- Format numbers with `shared/lib/format` (`fmtKw`, `fmtKwh`, `fmtVolts`, `fmtAmps`, `fmtHz`, `fmtPf`). Site timezone is Asia/Karachi.

## Add a page

1. Create `src/features/<name>/<Name>Page.tsx` (add data hooks in the feature or in `shared/api/queries.ts`).
2. Add the route in `src/app/routes.tsx` and a nav entry in `NAV` in `src/app/Shell.tsx`.
3. Add tests next to the code (`*.test.ts(x)`, Vitest + Testing Library). `pnpm lint`, `typecheck`, `test` and `build` must pass; CI runs all four.
