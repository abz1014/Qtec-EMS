import { coverageFromIds, planNodeEnergy, type NodeEnergy } from '@qtech-ems/contracts';

/** Test data of the plant gadgets: a hierarchy and the GET /energy/nodes answer the contracts planner gives for it. */
export type N = {
  id: string;
  parentId: string | null;
  kind: 'site' | 'supply' | 'transformer' | 'area' | 'feeder' | 'meter';
  name: string;
  deviceId: string | null;
  isTotal: boolean;
};
export const node = (
  id: string,
  parentId: string | null,
  kind: N['kind'],
  name: string,
  deviceId: string | null = null,
  isTotal = false,
): N => ({ id, parentId, kind, name, deviceId, isTotal });

/** One transformer: site > supply > tx1 > (incomer inc, Area A (a1, a2), Area B (b1)). */
export const TREE: N[] = [
  node('site', null, 'site', 'Plant'),
  node('sup', 'site', 'supply', 'Utility'),
  node('tx1', 'sup', 'transformer', 'TX1'),
  node('inc', 'tx1', 'meter', 'Main Incomer', 'inc', true),
  node('areaA', 'tx1', 'area', 'Area A'),
  node('a1', 'areaA', 'meter', 'A <b>one</b>', 'a1'),
  node('a2', 'areaA', 'meter', 'A two', 'a2'),
  node('areaB', 'tx1', 'area', 'Area B'),
  node('b1', 'areaB', 'meter', 'B one', 'b1'),
];

/** Mixed: TX1 has an incomer, TX2 has none (its areas hang straight under the transformer). */
export const MIXED: N[] = [
  ...TREE.filter((n) => n.id !== 'areaB' && n.id !== 'b1'),
  node('tx2', 'sup', 'transformer', 'TX2'),
  node('areaB', 'tx2', 'area', 'Area B'),
  node('b1', 'areaB', 'meter', 'B one', 'b1'),
];

/** A GET /energy/nodes answer built with the contracts planner (same rules as the API). */
export function nodeEnergy(
  nodes: N[],
  totals: Record<string, number | null>,
  buckets: number[] = [],
  per: Record<string, Array<number | null>> = {},
  retired: ReadonlySet<string> = new Set(),
  /** Share of the period each device has data for (0..1); a device not listed counts as fully covered. */
  shares: Record<string, number> = {},
): NodeEnergy {
  const plan = planNodeEnergy(
    nodes,
    (d) =>
      d in totals
        ? { total: totals[d]!, complete: true, ...(d in shares ? { coverage: shares[d]! } : {}) }
        : undefined,
    { retired },
  );
  const nameOf = (id: string) => nodes.find((n) => n.id === id)?.name ?? id;
  const nodeShare = (id: string) => {
    const d = nodes.find((n) => n.id === id)?.deviceId;
    return d && d in shares ? shares[d]! : null;
  };
  return {
    siteId: 'site',
    tagKey: 'e_act_del',
    grain: 'day',
    from: '',
    to: '',
    unit: 'kWh',
    nodes: nodes.map((n) => {
      const a = plan.get(n.id)!;
      return {
        nodeId: n.id,
        parentId: n.parentId,
        kind: n.kind,
        name: n.name,
        deviceId: n.deviceId,
        isTotal: n.isTotal,
        basis: a.basis,
        total: a.total,
        complete: a.complete,
        childrenTotal: a.childrenTotal,
        unmeteredTotal: a.unmeteredTotal,
        unmeteredPct: null,
        coverage: coverageFromIds(
          a.coverage,
          nameOf,
          () => null,
          (id) => nodeShare(id),
        ),
        unmeteredCoverage: coverageFromIds(
          a.unmeteredCoverage,
          nameOf,
          () => null,
          (id) => nodeShare(id),
        ),
      };
    }),
    devices: Object.keys(totals).map((id) => ({
      deviceId: id,
      tagKey: 'e_act_del',
      unit: 'kWh',
      total: totals[id]!,
      complete: true,
      series: buckets.flatMap((t, i) =>
        per[id]?.[i] == null
          ? []
          : [
              {
                ts: new Date(t).toISOString(),
                energy: String(per[id]![i]!),
                energyKwh: per[id]![i]!,
                nOk: 1,
                nGap: 0,
                nReset: 0,
                minutes: 60,
                expectedMinutes: 60,
                complete: true,
              },
            ],
      ),
    })),
    unassigned: [],
    warnings: [],
  };
}
