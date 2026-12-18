import { tagLabel, type Wiring } from '@qtech-ems/contracts';

/**
 * Pure model of the Trends explorer (T-1): parameter groups, presets, which tags a meter shows, the series that
 * are plotted, and how their units map to axes. No React, so it is unit tested without a browser.
 */

/* ---------- parameter groups ---------- */

export type GroupId =
  | 'voltage'
  | 'current'
  | 'power'
  | 'pf'
  | 'frequency'
  | 'demand'
  | 'energy'
  | 'thd'
  | 'unbalance'
  | 'other';

/** Order and titles of the groups in the picker. `other` holds any tag the rules below do not place. */
export const GROUPS: ReadonlyArray<{ id: GroupId; label: string }> = [
  { id: 'voltage', label: 'Voltage' },
  { id: 'current', label: 'Current' },
  { id: 'power', label: 'Power' },
  { id: 'pf', label: 'Power factor' },
  { id: 'frequency', label: 'Frequency' },
  { id: 'demand', label: 'Demand' },
  { id: 'energy', label: 'Energy' },
  { id: 'thd', label: 'THD' },
  { id: 'unbalance', label: 'Unbalance' },
  { id: 'other', label: 'Other' },
];

/** The group of a tag key. The key decides, never a list of meters: any template's tags land somewhere. */
export function groupOf(key: string): GroupId {
  if (key.startsWith('~')) return 'unbalance';
  if (key.startsWith('e_')) return 'energy';
  if (key.startsWith('thd_')) return 'thd';
  if (key.includes('_dmd_')) return 'demand';
  if (key.startsWith('v_')) return 'voltage';
  if (key.startsWith('i_')) return 'current';
  if (key.startsWith('pf_')) return 'pf';
  if (key === 'freq') return 'frequency';
  if (/^[pqs]_/.test(key)) return 'power';
  return 'other';
}

/** The energy counter the energy path draws (`/energy/nodes`); the other `e_*` counters are listed but not drawn yet. */
export const PLOTTED_ENERGY_TAG = 'e_act_del';
export const isEnergyTag = (key: string): boolean => key.startsWith('e_');

/** Virtual keys of the API and the three phase tags each is computed from (`VIRTUAL_PHASES` in the API). */
export const VIRTUAL_NEEDS: Readonly<Record<string, readonly string[]>> = {
  '~v_unbalance': ['v_an', 'v_bn', 'v_cn'],
  '~i_unbalance': ['i_a', 'i_b', 'i_c'],
};

/** Line-to-neutral voltage and per-phase power: a three-wire meter has none (`~v_unbalance` is computed from L-N). */
const THREE_WIRE_HIDDEN = new Set([
  'v_an',
  'v_bn',
  'v_cn',
  'v_ln_avg',
  'p_a',
  'p_b',
  'p_c',
  'thd_v_an',
  'thd_v_bn',
  'thd_v_cn',
  'thd_v_ln',
  '~v_unbalance',
]);
export const hiddenOnThreeWire = (key: string): boolean => THREE_WIRE_HIDDEN.has(key);

export interface TagIn {
  key: string;
  unit: string | null;
  /** How many of the meters in scope report it (for the "n of m meters" hint). */
  count?: number;
}

export interface ParamTag {
  key: string;
  label: string;
  unit: string | null;
  group: GroupId;
  /** Reported by fewer meters than are in scope. */
  count: number;
  /** Listed, but cannot be ticked (an energy counter the energy path does not draw yet). */
  disabledReason?: string;
}

export interface ParamGroup {
  id: GroupId;
  label: string;
  tags: ParamTag[];
}

/**
 * The picker groups of what the scoped meters report. Only tags the meters have are listed, plus the virtual
 * unbalance keys when the three phase tags exist. With every meter three-wire, L-N voltage and per-phase power are
 * hidden. Empty groups are left out.
 */
export function paramGroups(
  tags: readonly TagIn[],
  total: number,
  allThreeWire: boolean,
): ParamGroup[] {
  const have = new Set(tags.map((t) => t.key));
  const list: TagIn[] = [...tags.filter((t) => !t.key.startsWith('~'))];
  for (const [vk, needs] of Object.entries(VIRTUAL_NEEDS)) {
    if (needs.every((k) => have.has(k))) {
      const cnt = Math.min(...needs.map((k) => tags.find((t) => t.key === k)?.count ?? total));
      list.push({ key: vk, unit: '%', count: cnt });
    }
  }
  const visible = list.filter((t) => !(allThreeWire && hiddenOnThreeWire(t.key)));
  return GROUPS.map((g) => ({
    id: g.id,
    label: g.label,
    tags: visible
      .filter((t) => groupOf(t.key) === g.id)
      .sort((a, b) => a.key.localeCompare(b.key))
      .map((t) => ({
        key: t.key,
        label: tagLabel(t.key),
        unit: t.unit,
        group: g.id,
        count: t.count ?? total,
        ...(isEnergyTag(t.key) && t.key !== PLOTTED_ENERGY_TAG
          ? { disabledReason: 'Not drawn in Trends yet' }
          : {}),
      })),
  })).filter((g) => g.tags.length > 0);
}

/* ---------- presets ---------- */

export interface Preset {
  id: string;
  label: string;
  /** Tag keys the preset ticks. An inner list is a fallback chain: the first key the meter has. */
  tags: ReadonlyArray<string | readonly string[]>;
}

/** Meter presets (owner 2026-12-17). A preset only ticks parameters; the user can change them. */
export const METER_PRESETS: readonly Preset[] = [
  { id: 'load', label: 'Load (kW)', tags: ['p_total'] },
  { id: 'v-ln', label: 'Voltages L-N', tags: ['v_an', 'v_bn', 'v_cn'] },
  { id: 'v-ll', label: 'Voltages L-L', tags: ['v_ab', 'v_bc', 'v_ca'] },
  { id: 'current', label: 'Current per Phase', tags: ['i_a', 'i_b', 'i_c', 'i_n'] },
  { id: 'pf-reactive', label: 'PF & Reactive', tags: ['pf_total', 'q_total'] },
  { id: 'demand', label: 'Demand', tags: ['p_dmd_present', 'p_dmd_peak'] },
  { id: 'energy', label: 'Energy', tags: [PLOTTED_ENERGY_TAG] },
  {
    id: 'pq',
    label: 'Power Quality',
    tags: [
      ['thd_v_ln', 'thd_v_ll'],
      'thd_i_a',
      'thd_i_b',
      'thd_i_c',
      '~v_unbalance',
      '~i_unbalance',
    ],
  },
  { id: 'frequency', label: 'Frequency', tags: ['freq'] },
];

/** Site presets. Each one is also a route (`/trends/<id>`), so old links open on it. */
export const SITE_PRESETS: readonly Preset[] = [
  { id: 'site-load', label: 'Site Load', tags: ['p_total'] },
  { id: 'demand-mdi', label: 'Demand vs MDI', tags: ['p_total'] },
  { id: 'energy-meter', label: 'Energy by Meter', tags: [] },
];

export const presetsFor = (site: boolean): readonly Preset[] =>
  site ? SITE_PRESETS : METER_PRESETS;
export const findPreset = (id: string | null): Preset | undefined =>
  id ? [...SITE_PRESETS, ...METER_PRESETS].find((p) => p.id === id) : undefined;

/** The tag keys a preset ticks for meters that report `have`, in the preset's order. */
export function presetTags(p: Preset, have: ReadonlySet<string>): string[] {
  const out: string[] = [];
  for (const t of p.tags) {
    const key = Array.isArray(t) ? t.find((k) => have.has(k)) : (t as string);
    if (key && have.has(key) && !out.includes(key)) out.push(key);
  }
  return out;
}

/* ---------- series ---------- */

/** The most series one chart draws; more are cut with a message (the batch API itself allows 12). */
export const MAX_SERIES = 8;

/** The meters a chart can draw: one series each at least, so no more than MAX_SERIES of them (selection order). */
export const drawnMeterIds = (deviceIds: readonly string[]): string[] =>
  [...new Set(deviceIds)].slice(0, MAX_SERIES);

export interface EntityIn {
  key: string;
  name: string;
  kind: 'device' | 'node';
  id: string;
  /** Device read for tags, wiring and health. */
  deviceId: string;
}

export interface PlannedSeries {
  key: string;
  entity: EntityIn;
  tag: string;
  name: string;
  /** Entry of the `/trends` `series=` parameter. */
  param: string;
}

export interface SeriesPlan {
  series: PlannedSeries[];
  /** Series asked for that are not drawn because of the cap. */
  cut: number;
  /** Series skipped because the meter is three-wire (no L-N voltage, no per-phase power). */
  skippedThreeWire: number;
}

/**
 * One series per meter and tag, meters in selection order and tags in the order given. A three-wire meter gets no
 * L-N voltage or per-phase power series. At most MAX_SERIES are kept; `cut` says how many were left out.
 */
export function planSeries(
  entities: readonly EntityIn[],
  tags: readonly string[],
  wiring: ReadonlyMap<string, Wiring>,
  labelOf: (key: string) => string = tagLabel,
): SeriesPlan {
  const all: PlannedSeries[] = [];
  let skippedThreeWire = 0;
  for (const e of entities)
    for (const tag of tags) {
      if (wiring.get(e.deviceId) === 3 && hiddenOnThreeWire(tag)) {
        skippedThreeWire += 1;
        continue;
      }
      all.push({
        key: `${e.key}|${tag}`,
        entity: e,
        tag,
        name: entities.length > 1 ? `${e.name} - ${labelOf(tag)}` : labelOf(tag),
        param: `${e.kind === 'node' ? 'node' : 'dev'}:${e.id}:${tag}`,
      });
    }
  return {
    series: all.slice(0, MAX_SERIES),
    cut: Math.max(0, all.length - MAX_SERIES),
    skippedThreeWire,
  };
}

/* ---------- axes ---------- */

export type AxisPlan =
  | { kind: 'none' }
  /** One or two units: `units[i]` is the unit of axis i (0 left, 1 right); `axisOf[k]` the axis of series k. */
  | { kind: 'axes'; units: string[]; axisOf: Array<0 | 1> }
  /** Three or more units: stacked charts (Part 2) are needed, nothing is drawn. */
  | { kind: 'many'; units: string[] };

/**
 * Units of the series in order of first appearance. One unit: one axis. Two: left and right. Three or more: `many`.
 * A series with no unit (power factor) counts as the unit "".
 */
export function planAxes(units: ReadonlyArray<string | null | undefined>): AxisPlan {
  if (units.length === 0) return { kind: 'none' };
  const distinct: string[] = [];
  for (const u of units) {
    const k = u ?? '';
    if (!distinct.includes(k)) distinct.push(k);
  }
  if (distinct.length > 2) return { kind: 'many', units: distinct };
  return {
    kind: 'axes',
    units: distinct,
    axisOf: units.map((u) => (distinct.indexOf(u ?? '') === 1 ? 1 : 0)),
  };
}

/** Axis title: the unit, or the name of the quantity when it has none (power factor). */
export const axisTitle = (unit: string, fallback: string): string =>
  unit !== '' ? unit : fallback;

/* ---------- mixed energy ---------- */

export interface TagSplit {
  analog: string[];
  energy: string[];
}
export function splitEnergy(tags: readonly string[]): TagSplit {
  return {
    analog: tags.filter((t) => !isEnergyTag(t)),
    energy: tags.filter((t) => isEnergyTag(t)),
  };
}
