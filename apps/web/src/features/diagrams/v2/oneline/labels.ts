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

/** Delta-delta until Setup stores the windings. */
export function windingsOf(_node: HierarchyNode): { primary: Winding; secondary: Winding } {
  return { primary: 'delta', secondary: 'delta' };
}

/*
 * !!! PLACEHOLDER BREAKER NUMBERS. MUST NOT REACH A PLANT. !!!
 * "Q1", "Q2", ... are only the drawing order: they are not the numbers on the plant's panels, and they move when
 * a meter is added. Somebody switching a breaker by these numbers would switch the wrong one.
 */
/** Per bus: first the branches that draw a breaker (`branch:<key>`), then the items in drawing order. */
export function breakerNames(model: OneLineModel): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  const add = (key: string) => out.set(key, `Q${out.size + 1}`);
  for (const g of model.groups) {
    for (const b of g.branches) if (b.head.breaker) add(`branch:${b.key}`);
    for (const it of g.items) add(it.id);
  }
  return out;
}

/** The title of a bus, e.g. "Main LV bus, 396 V"; `name` (a transformer's) replaces "Main" when there are several. */
export function busTitleText(volts: number | null, name: string | null): string {
  const lv = name === null && volts !== null && volts < 1000 ? ' LV' : '';
  const v = volts === null ? '—' : fmtNumber(volts, 0);
  return `${name ?? 'Main'}${lv} bus, ${v} V`;
}
