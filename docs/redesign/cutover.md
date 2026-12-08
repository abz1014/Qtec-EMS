# Redesign cutover and rollback runbook

Since the Wave 3 cutover (X3.1b) every tab in `apps/web/src/app/uiFlags.ts` (`UI_V2`) is `true`, so the redesign (v2) is the default. The legacy screens (v1) stay in the code until Wave 4.

## What stays available

- `?ui=v1` on any URL switches that browser tab back to the legacy screens. `?ui=v2` forces the redesign. `?ui=reset` clears the override and returns to the default. The override lives in sessionStorage (key `qtech-ui`), so it lasts for the browser tab only.
- The v1 link builders and v1 routes are untouched, so a revert PR, or a PR that sets one tab flag back to `false`, passes CI. Every e2e spec states its own mode (`test.use({ ui: 'v1' | 'v2' })`).
- The sign-in fallback (`safeReturnTo`) is `/`. The `/` route resolves it by the Dashboards flag: Plant Summary in v2, `/dashboards` in v1.

## Trigger

On site, a v2 page shows wrong numbers, crashes, or blocks an operator task that v1 handled, and a fix cannot ship the same day. The orchestrator proposes the rollback and the owner decides.

## Action

1. Open a PR that sets the affected tab flags in `UI_V2` to `false`. Use the queue, with full CI.
2. Rebuild and redeploy the web bundle with `tools/demo/update-ui.ps1` or the site deploy step.
3. Until the redeploy is done, tell users to add `?ui=v1` to the URL.
4. Open a ticket for the fix, then flip the tab back once the fix lands.

The unit test `apps/web/src/app/uiFlags.test.ts` asserts that every flag is `true`; the rollback PR updates it with the flags. The default-mode e2e check in `shell-v2.spec.ts` skips itself when a flag is off.

To roll back everything, set every flag to `false`. `whats-new` has no legacy screen: its page is always drawn in the redesign shell, whatever the flag says.

## Known effects of a rollback

- **Bookmarks to My Dashboards (F6).** Under v1, `/dashboards/my/<id>` falls back to the v1 Plant Summary. A bookmark made in v2 therefore loses its target after a rollback. The saved dashboard document is not lost; it opens again once v2 is back (or from the v1 dashboards workspace, where the document is still stored).
- **v2-only paths.** Paths that exist only in the redesign (for example `/diagrams/comms`, `/trends/site-load`, `/alarms/unacked`) are sent to `/dashboards` by `V2Only` under v1.
- **Unknown dashboard items.** In v2, an unknown `/dashboards/<folder>/<item>` redirects to Plant Summary (F7). Under v1 it keeps showing the legacy dashboards page.

## Wave 4 gate

No Wave 4 deletion PR (X4.x) starts until all of these hold:

- v2 has been the default for at least 5 working days with no rollback (the owner may adjust this);
- X3.Q is clean;
- the consistency and fidelity gates have been required and green for that period.
