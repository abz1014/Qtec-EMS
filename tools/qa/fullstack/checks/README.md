# X3.Q checks

Read-only SQL for the full-stack QA pass. Run a file against the current pass database with the wrapper, never with
`psql` directly:

```powershell
tools\qa\fullstack\sql.ps1 tools\qa\fullstack\checks\A-site-load.sql
tools\qa\fullstack\sql.ps1 tools\qa\fullstack\checks\E-cost.sql -Csv
```

Every file starts with a header: the checkpoint, the method tag, where to read the number in the UI, and the API
endpoint behind it. A file may hold several statements; each one is described in the header. Values to edit (a node, a
device, a period) sit in the `params` or `w` CTE at the top of the statement.

## Methods (plan section 0)

| Tag | Meaning |
| --- | --- |
| SQL-exact | The number must be equal. |
| SQL-tolerance | The number may differ by the stated tolerance (sample timing, 5-minute DB lag, trend bin size). A difference inside the tolerance is a note, outside it a finding. |
| API-only | SQL cannot derive it (or only indicatively). Compare the UI with the API response from the network log. |

| File | Checkpoint | Method |
| --- | --- | --- |
| `A-site-load.sql` | A site load (kW) | SQL-exact when steady, SQL-tolerance (1 sample, about 1 %) while moving |
| `B-energy-today.sql` | B energy today (kWh) | SQL-tolerance (DB lag at most 5 min); "% vs yesterday" is API-only |
| `C-peak-today-mdi.sql` | C peak today and % of MDI | SQL-tolerance (2 %); multi-meter peak is API-only |
| `D-peak-month-device.sql` | D peak demand this month (device page) | SQL-tolerance (0.5 kW is a note) |
| `DE-gap-baseline.sql` | D and E gap baseline | SQL-exact (describes the data) |
| `E-cost.sql` | E cost (PKR) | SQL-tolerance (2 % on the total); multi-meter MDI component is API-only |
| `F-alarm-counts.sql` | F alarm counters | SQL-exact |
| `F-alarm-rows.sql` | F alarm pages, History period, comm_loss | SQL-exact (timings are measured) |
| `M1-empty-selection-site-total.sql` | M1 empty selection = site total | SQL-exact on devices, SQL-tolerance on kWh |
| `M2-no-ancestor-plus-descendant.sql` | M2 ancestor and descendant | SQL-exact on `kept`, SQL-tolerance on kWh |
| `M3-retired-never-counted.sql` | M3 retired meters | SQL-exact on devices |
| `M4-duplicate-total.sql` | M4 duplicate live Total | SQL-exact on devices, SQL-tolerance on kWh |
| `M4-duplicate-total.hierarchy.json` | M4 variant hierarchy | not SQL: load it in the UI |

The `sel` block (the resolver of "which devices measure this node") is copied into the files that need it. It is the
same in all of them; if you change one copy, change them all. It follows `makeNodeLayout` / `incomerDeviceIds` in
`packages/contracts/src/nodeEnergy.ts`: a node with its own live Total meter (first by `sort_order`, then `id`) is that
Total; otherwise it is the union of its children; retired meters are never returned. An empty selection is the site
node. The sole-retired-meter exception (one retired meter picked alone shows its own history) is not in `sel`.

## M4: load the duplicate-Total hierarchy

`M4-duplicate-total.hierarchy.json` is the base demo tree with a second live Total (mtr-11) below a transformer
(site > Supply A > Transformer A > Transformer A Incomer, with the Production and Lighting meters below it).
The hierarchy editor refuses two Totals under one parent, so a literal duplicate pair cannot be saved.

1. Log in as `x3q-engineer` (or `x3q-admin`), open Setup > Hierarchy.
2. Press **Export JSON** and keep the file: it is the base hierarchy.
3. Press **Import JSON**, choose `M4-duplicate-total.hierarchy.json` (or paste it), press **Import**, then **Save**.
   The tree is replaced in the editor and nothing is stored until Save. The site name becomes
   "Q-Tech Demo Plant (M4 duplicate Total)".
4. Check the numbers with `M4-duplicate-total.sql` (and M2 with picks `incomer`, `incomer-b`).
5. Restore: Import the exported base file and Save again (or restore the older revision from the revision list).

Expected: the site value (empty selection, Site Now, Energy - Cost Comparison) equals the Main Incomer (mtr-10) alone;
"Transformer A" picked alone reads mtr-11; the pair `incomer` + `incomer-b` counts once.
