/** The words of the one-line outside the plates: what stands beside a supply, a transformer, a bus and a breaker. */
import { DEFAULT_SUPPLY_TYPE, type HierarchyNode } from '@qtech-ems/contracts';
import { fmtNumber } from '@/shared/lib/format';
import type { OneLineModel } from './layout';
import type { EquipmentKind, Winding } from './symbols';

export const supplyKind = (node: HierarchyNode): EquipmentKind =>
  node.supplyType ?? DEFAULT_SUPPLY_TYPE;

/** The lines under a supply's name: stored figures only (kWp and a generator's kVA are not stored in Setup). */
export function supplyLines(node: HierarchyNode): string[] {
  const out = node.ratingKv === undefined ? [] : [`${node.ratingKv.toLocaleString('en-US')} kV`];
  // running state and diesel level are not read from any controller: never derived from kW
  if (supplyKind(node) === 'generator') out.push('No status', 'Diesel unknown');
  return out;
}

export function transformerLines(node: HierarchyNode): string[] {
  return node.ratingKva === undefined ? [] : [`${fmtNumber(node.ratingKva, 0)} kVA`];
}

/** The fields of Setup that GET /hierarchy is about to carry. This type goes when the contract has them. */
type SetupNode = HierarchyNode & {
  breakerName?: string;
  primaryWinding?: Winding;
  secondaryWinding?: Winding;
};

/** The stored windings, each side alone; a side that is not stored is delta. */
export function windingsOf(node: HierarchyNode): { primary: Winding; secondary: Winding } {
  const n = node as SetupNode;
  return { primary: n.primaryWinding ?? 'delta', secondary: n.secondaryWinding ?? 'delta' };
}

/**
 * The stored name of each drawn breaker, by `branch:<key>` or item id; a breaker without one has no entry.
 * A main breaker's name is on the transformer, else the supply, else the site; any other on the node it feeds.
 * A meter marked Total has none of its own.
 */
export function breakerNames(model: OneLineModel): ReadonlyMap<string, string> {
  const nodes = new Map(model.source.nodes.map((n) => [n.id, n]));
  const site = model.source.nodes.find((n) => n.parentId === null);
  const out = new Map<string, string>();
  const add = (key: string, node: HierarchyNode | undefined) => {
    const name = (node as SetupNode | undefined)?.breakerName?.trim();
    if (name) out.set(key, name);
  };
  for (const g of model.groups) {
    for (const b of g.branches)
      if (b.head.breaker) add(`branch:${b.key}`, b.transformer ?? b.supply ?? site);
    for (const it of g.items) {
      const n = nodes.get(it.node.id);
      if (!(n?.kind === 'meter' && n.isTotal)) add(it.id, n);
    }
  }
  return out;
}

/** In place of a transformer's name: the bus of the loose meters, beside other buses. No name in Setup can hold NUL. */
export const NO_SUPPLY = '\u0000';

/**
 * The title of a bus, e.g. "Main LV bus, 396 V"; `name` (a transformer's) replaces "Main" when there are several.
 * `NO_SUPPLY` gives "Supply not set, 396 V".
 */
export function busTitleText(volts: number | null, name: string | null): string {
  const lv = name === null && volts !== null && volts < 1000 ? ' LV' : '';
  const v = volts === null ? '—' : fmtNumber(volts, 0);
  if (name === NO_SUPPLY) return `Supply not set, ${v} V`;
  return `${name ?? 'Main'}${lv} bus, ${v} V`;
}
