# Fidelity gate (required check)

The fidelity comparison (`pnpm fidelity:ci`: every `apps/web/e2e/fidelity/routes/*.json` at 1920x1080 and 1366x768 against the vendored mockup) is a blocking CI job.

## Required check

Branch protection requires **`fidelity-gate`** (job in `.github/workflows/web-ci.yml`, workflow `web-ci`). Do not require `fidelity` itself.

- `web-ci` starts on every `pull_request` and `merge_group` (no workflow-level path filter), so the check always reports.
- Job `changes` decides from the diff whether web paths changed (`apps/web/`, `packages/`, `tools/redesign/`, `docs/redesign/deviations.md`, `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, the workflow itself). Same list as the `push` filter. Keep both lists identical.
- If nothing relevant changed, `web`, `e2e`, `fidelity` and `qa` are skipped and `fidelity-gate` passes. Otherwise `fidelity-gate` passes only if `web` and `fidelity` passed.
- A skipped `fidelity` because `web` failed is not a pass: the gate also reads the `web` result.
- `merge_group` is triggered for the merge queue; the gate runs there too.

## Fallback rule (de-escalation)

Two flaky failures in one week put the check back to report-only:

- A flaky failure is a red `fidelity` run that turns green on re-run with no code change.
- On the second one, the orchestrator removes `fidelity-gate` from branch protection (the job stays in the workflow, so results and diff images are still produced), and a ticket is opened.
- The cause is fixed (harness, runner or page), and the check is required again only after three identical full runs on one SHA.
- Real misses are never a reason to fall back: fix the page or cite an Approved row in `docs/redesign/deviations.md`. Thresholds (3 % masked, 8 % unmasked, 4 px boxes, mask-share cap) are never widened, and nothing is masked beyond what the rules allow.

## Stability proof (X3.0)

See the PR body for the three runs on one SHA, with their runtimes against the 20-minute job timeout.
