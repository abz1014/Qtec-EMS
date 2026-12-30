# Fidelity route configs

One JSON file per check in `routes/`. `apps/web/e2e/fidelity.spec.ts` runs one test per file and size (1920x1080 and 1366x768 unless the file says otherwise) against the vendored mockup snapshot (`tools/redesign/mockup-snapshot`). Adding a page to the gate = adding a file here; nobody edits a shared list.

```json
{
  "ref": "19", // route id or name from tools/redesign/lib/routes.mjs (gives the mockup route and defaults)
  "app": "/__fidelity/kit-01", // optional app path when it differs from the mockup's path
  "query": "fixture=mockup&ui=v2", // optional, this is the default
  "sizes": ["1920x1080", "1366x768"], // optional, default both
  "boxes": ["topbar", "tabs"], // optional subset of box names: topbar tabs library content grid-cell gadget gadget-header gadget-title period-control
  "clip": "#topbar", // optional: compare only this element's box (taken from the mockup)
  "mask": [".tb-clock"], // optional extra selectors masked on both sides ("masked" pass); charts and .tb-clock are always masked
  "maskCap": 70, // optional max share of the page the masks may cover, in percent
  "steps": [{ "click": "button" }], // optional, replaces the route's click path
  "limits": { "maskedMaxPct": 3, "unmaskedMaxPct": 3 }, // optional, can only be stricter than the defaults (3 / 8 %)
  "allow": [{ "row": "DEV-016", "box": "tabs#2", "note": "why" }], // see docs/redesign/deviations.md
  "disabled": "reason", // optional: skip until the page lands (shown as skipped)
  "note": "free text"
}
```

(The real files are plain JSON: no comments.)

Pass = element boxes within 4 px per edge, pixel diff at most 3 % with charts masked and at most 8 % unmasked, mask share not above the cap and within 5 points between mockup and app.

## Stricter rules (P2)

- `allow` entries accept only `row`, `box`, `maxMaskedPct`, `maxUnmaskedPct`, `maskCap`, `size`, `note`; unknown keys fail. Pixel allowances are capped at 20 %. `size` ("1920x1080") makes an entry's pixel limits count at that window size only; it does not go with `box` or `maskCap`.
- A config `maskCap` must be justified by an allow entry `{"row": "DEV-nnn", "maskCap": true, "note": "..."}` whose row is Approved, Match or Record only. A Pending or Proposed row waives nothing (box, pixel limit or maskCap).
- Shapes are validated: `sizes` (array of "WxH"), `mask`, `boxes` (string arrays), `clip` (string), `steps` (array of `{"click": selector}`), `allow` (array).

## Run it

```
pnpm --filter @qtech-ems/web exec playwright test -c playwright.fidelity.config.ts --workers=1
```

It builds a `--mode mock` bundle, serves it with `vite preview` on `FIDELITY_PORT` (default 5304) and the mockup on `FIDELITY_MOCKUP_PORT` (default 5305). `FIDELITY_ROUTES=library-01,shell-topbar` runs a subset; `FIDELITY_REUSE=1` reuses a server you started. Reports and images land in `fidelity-report/` (`report.html`, `report.md`, `results.json`). The same files run through the CLI with `pnpm fidelity --app <url> --route-config apps/web/e2e/fidelity/routes`.

CI: job `fidelity` (web-ci.yml) blocks; the diff images are the `fidelity-report` artifact. Branch protection requires the always-reporting job `fidelity-gate`, not `fidelity`. See `docs/redesign/fidelity-gate.md` (required check, path filter, fallback rule, stability evidence).
