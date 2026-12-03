# Redesign fidelity tooling

- `fidelity.mjs` - screenshots a route in the mockup and in the app, compares element boxes and pixels. Run `pnpm fidelity --help`-style options are in the file header.
- `extract-mockup-spec.mjs` - dumps tokens, element boxes (with computed font/colour) and text for every mockup route to JSON.
- `lib/routes.mjs` - mockup hash route to app path map, per-route click path, box selectors, mask selectors.
- `mockup-snapshot/` - vendored copy of the approved mockup (the repo's only copy; the original is read-only and untracked). The harness serves it on port 5305. Do not edit it; refresh it by copying a newer approved mockup over it.
- `docs/redesign/deviations.md` - deviation register.

Output goes to `fidelity-report/` (gitignored): `report.html`, `report.md`, `results.json`, `mockup/`, `app/`, `diff/`.

```
pnpm test:redesign                                  # unit tests for the comparison math
pnpm fidelity --self                                # mockup vs mockup, must be 0 %
pnpm fidelity --app http://127.0.0.1:5304           # app vs mockup (app served by you, port 5304)
pnpm fidelity --app http://127.0.0.1:5304 --routes 01,21 --sizes 1366x768
```

The app is expected to expose the same selectors as the mockup (`#topbar`, `.tab`, `#library`, `#content`, `.ems-cell`, `.gadget`, `.g-head`, `.g-title`, `.g-select`) or a `data-fidelity="<name>"` attribute with the same name; charts are masked via `canvas`, `.chart` or `data-fidelity="chart"`; the header clock via `.tb-clock` or `data-fidelity="clock"`. The frozen clock is 2026-12-03 21:16:29 PKT (the time in the reference shots).
