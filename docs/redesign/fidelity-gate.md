# Fidelity gate (required check)

The fidelity comparison (`pnpm fidelity:ci`: every `apps/web/e2e/fidelity/routes/*.json` at 1920x1080 and 1366x768 against the vendored mockup) is a blocking CI job.

## Required check

Branch protection requires **`fidelity-gate`** (job in `.github/workflows/web-ci.yml`, workflow `web-ci`). Do not require `fidelity` itself.

- `web-ci` starts on every `pull_request` and `merge_group` (no workflow-level path filter), so the check always reports.
- Job `changes` decides from the diff whether web paths changed (`apps/web/`, `packages/`, `tools/redesign/`, `docs/redesign/deviations.md`, `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, the workflow itself). Same list as the `push` filter (including `apps/api/src/library/system/dashboards/`, so the dashboard copy drift check runs when only the API copy changes). The `push` paths and the regex in `changes` must stay identical: edit both together.
- If nothing relevant changed, `web`, `e2e`, `fidelity` and `qa` are skipped and `fidelity-gate` passes. Otherwise `fidelity-gate` passes only if `web` and `fidelity` passed.
- A skipped `fidelity` because `web` failed is not a pass: the gate also reads the `web` result.
- `merge_group` is triggered for the merge queue; the gate runs there too.

## Fallback rule (de-escalation)

Two flaky failures in a rolling 7 days put the check back to report-only:

- A flaky failure is a red `fidelity` run that turns green on re-run with no code change.
- The orchestrator records each flake in `demo-run/wave1-polish-backlog.md` and in a GitHub issue labelled `fidelity-flake`.
- On the second one within a rolling 7 days, the orchestrator removes `fidelity-gate` from branch protection (the job stays in the workflow, so results and diff images are still produced) and opens a ticket.
- The cause is fixed (harness, runner or page).
- **Required only after 3 green CI fidelity runs on one SHA with CI runtime recorded.** Local runs do not count for re-promotion.
- Real misses are never a reason to fall back: fix the page or cite an Approved row in `docs/redesign/deviations.md`. Thresholds (3 % masked, 8 % unmasked, 4 px boxes, mask-share cap) are never widened, and nothing is masked beyond what the rules allow.

## Stability proof (X3.0, local, SHA 0571e59)

Fresh build each run, 79 of 79 passed, per-check diff pixels and box results identical across the three. CI job timeout is 20 minutes.

| Run | Result | Runtime |
|---|---|---|
| 1 | 79/79 passed | 385 s |
| 2 | 79/79 passed | 377 s |
| 3 | 79/79 passed | 389 s |

The first CI runs after merge must be recorded here (3 green runs on one SHA, with runtime) before branch protection requires `fidelity-gate`.
