/**
 * The lines a view draws: which tag of which place, its unit and scale. Pure. The chart has room for 8 lines and 2
 * units; what does not fit is left out with a message, so the chart is never blanked.
 */
import { tagLabel, type Wiring } from '@qtech-ems/contracts';
import { placeName, readOf, seriesParamOf, isSiteSrc, type Plant } from './plant';
import { AGO, EACH, SAME, SITE, quantityOf, type Ago, type Line, type View } from './view';

export const MAX_LINES = 8;
export const MAX_UNITS = 2;
export const ENERGY_TAG = 'e_act_del';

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

const VIRTUAL_NEEDS: Readonly<Record<string, readonly string[]>> = {
  '~v_unbalance': ['v_an', 'v_bn', 'v_cn'],
  '~i_unbalance': ['i_a', 'i_b', 'i_c'],
};

/** Tags of each device and their units; a device that is not in the map could not be read, so nothing is assumed. */
export type Tags = ReadonlyMap<string, ReadonlyMap<string, string | null>>;

/** kW, kVAR and kVA share one scale; every other unit has its own. */
export function unitGroup(unit: string): string {
  return ['kw', 'kvar', 'kva'].includes(unit.toLowerCase()) ? 'kW' : unit;
}
const groupWords = (g: string) => (g === '' ? 'power factor' : g);

export interface PlotLine {
  key: string;
  src: string;
  tag: string;
  /** The quantity (or tag) the user asked for. */
  q: string;
  place: string;
  /** What the line is, in words ("Power", "Voltage L1-N"). */
  what: string;
  unit: string;
  dp: number;
  axis: 0 | 1;
  /** Meters read for this line. */
  devices: string[];
  /** `series=` entry of `/trends`. */
  param: string;
  /** Demand is the hour's highest value. */
  field: 'avg' | 'max';
  ago?: Ago;
  /** Which entry of `view.more` this line comes from, or null for the first question. */
  from: number | null;
}

export interface Plan {
  lines: PlotLine[];
  /** kWh, drawn as bars. */
  energy: boolean;
  notes: string[];
  /** Unit groups on the chart, left scale first. */
  units: string[];
  /** Nothing of an old link could be shown, so this is the whole site. */
  fellBack?: boolean;
  /** Only the bars of an old link's meters are shown. */
  narrowed: boolean;
  /**
   * Voltage or power factor of a site with several incoming supplies (owner 2026-12-24): there is no one figure,
   * so the person picks a supply. `from` is the compared line's index, null for the first.
   */
  choose?: { from: number | null; ids: string[] };
}

const RAW_WHAT: Record<string, string> = {
  q_total: 'Reactive power',
  s_total: 'Apparent power',
};

const PHASE_TAGS: Record<string, (threeWire: boolean) => string[]> = {
  power: () => ['p_a', 'p_b', 'p_c'],
  voltage: (w3) => (w3 ? ['v_ab', 'v_bc', 'v_ca'] : ['v_an', 'v_bn', 'v_cn']),
  current: () => ['i_a', 'i_b', 'i_c', 'i_n'],
  pf: () => ['pf_a', 'pf_b', 'pf_c'],
};
/** The one tag of a quantity, first that fits: a three-wire meter's voltage is line-to-line. */
const MAIN_TAGS: Record<string, readonly string[]> = {
  power: ['p_total'],
  demand: ['p_total'],
  energy: [ENERGY_TAG],
  pf: ['pf_total'],
  voltage: ['v_ln_avg', 'v_ll_avg'],
  current: ['i_avg'],
  frequency: ['freq'],
};
const UNIT_OF_TAG = (tag: string): string =>
  tag.startsWith('~') || tag.startsWith('thd_')
    ? '%'
    : tag === 'q_total'
      ? 'kvar'
      : tag === 's_total'
        ? 'kVA'
        : tag.startsWith('v_')
          ? 'V'
          : tag.startsWith('i_')
            ? 'A'
            : tag.startsWith('p_')
              ? 'kW'
              : tag === 'freq'
                ? 'Hz'
                : tag.startsWith('e_')
                  ? 'kWh'
                  : '';

const dpFor = (tag: string, unit: string): number =>
  tag.startsWith('pf_') || tag === 'freq'
    ? 2
    : ['kw', 'kwh', 'kva', 'kvar', 'a'].includes(unit.toLowerCase())
      ? 0
      : 1;

interface Ctx {
  view: View;
  plant: Plant;
  tags: Tags;
  wiring: ReadonlyMap<string, Wiring>;
  notes: Set<string>;
  /** An old link's meters left only some of the bars. */
  narrowed: boolean;
  choose?: Plan['choose'];
}

const reports = (c: Ctx, ids: readonly string[], tag: string): boolean =>
  ids.some((id) => {
    const t = c.tags.get(id);
    if (!t) return true;
    const needs = VIRTUAL_NEEDS[tag];
    return needs ? needs.every((n) => t.has(n)) : t.has(tag);
  });

const isThreeWire = (c: Ctx, ids: readonly string[]) =>
  ids.length > 0 && ids.every((id) => c.wiring.get(id) === 3);

/** Tags offered for a place: reported by one of its meters, and not hidden by three-wire wiring. */
function usable(c: Ctx, ids: readonly string[], tags: readonly string[]): string[] {
  const w3 = isThreeWire(c, ids);
  return tags.filter((t) => reports(c, ids, t) && !(w3 && hiddenOnThreeWire(t)));
}

function threeWireNote(c: Ctx, place: string) {
  c.notes.add(
    `${place} is wired 3-wire, so its line-to-neutral voltage and per-phase kW are not offered.`,
  );
}

type Draft = Omit<PlotLine, 'axis' | 'key'>;

/** A compared line with "same place" or "same quantity" filled in from the first line. */
export const resolveLine = (view: Pick<View, 'src' | 'q'>, l: Line): Line => ({
  src: l.src === SAME ? view.src : l.src,
  q: l.q === '' ? view.q : l.q,
});

/** The lines of one "Show X for Y". */
function linesOf(c: Ctx, line: Line, from: number | null, phases: boolean): Draft[] {
  const place = placeName(c.plant, line.src);
  const read = readOf(c.plant, line.src);
  if (read.missing) {
    c.notes.add(
      read.missing === 'retired'
        ? `${place}: retired meter, not shown.`
        : read.missing === 'gone'
          ? `${place}: this meter or area no longer exists.`
          : isSiteSrc(c.plant, line.src)
            ? 'No meter measures the whole site yet. Pick a meter, or place your incomer in Setup.'
            : `${place}: no meter measures it.`,
    );
    return [];
  }
  const { ids } = read;
  const q = quantityOf(line.q);
  const perSupply = q?.id === 'voltage' || q?.id === 'pf' || /^(v|pf)_/.test(line.q);
  if (perSupply && ids.length > 1 && isSiteSrc(c.plant, line.src)) {
    c.choose ??= { from, ids };
    return [];
  }
  const w3 = isThreeWire(c, ids);
  let tags: string[] = [];
  if (phases && q && PHASE_TAGS[q.id]) {
    tags = usable(c, ids, PHASE_TAGS[q.id]!(w3));
    if (w3 && (q.id === 'power' || q.id === 'voltage')) threeWireNote(c, place);
    else if (tags.length === 0) c.notes.add(`${place} has no per-phase values for this.`);
  }
  if (tags.length === 0) {
    const main = q ? MAIN_TAGS[q.id]! : [line.q];
    tags = usable(c, ids, main).slice(0, 1);
    if (w3 && main.some(hiddenOnThreeWire)) threeWireNote(c, place);
    if (tags.length === 0 && !(w3 && main.every(hiddenOnThreeWire)))
      c.notes.add(`${place} does not report ${q ? q.label.toLowerCase() : tagLabel(line.q)}.`);
  }
  return tags.map((tag) => {
    const unit = c.tags.get(ids[0]!)?.get(tag) ?? UNIT_OF_TAG(tag);
    const single = tag === MAIN_TAGS[q?.id ?? '']?.[0];
    const what =
      q && single
        ? q.id === 'demand'
          ? 'Demand (hourly peak)'
          : q.label
        : (RAW_WHAT[tag] ?? tagLabel(tag));
    return {
      src: line.src,
      tag,
      q: line.q,
      place,
      what,
      unit: q?.id === 'energy' ? 'kWh' : unit,
      dp: dpFor(tag, unit),
      devices: ids,
      param: seriesParamOf(c.plant, line.src, tag),
      field: q?.id === 'demand' ? 'max' : 'avg',
      from,
    };
  });
}

/** Harmonics, unbalance and reactive/apparent power of the first place ("More options"). */
function extrasOf(c: Ctx): Draft[] {
  const { view } = c;
  const read = readOf(c.plant, view.src);
  if (read.missing) return [];
  const want: string[] = [];
  if (view.reactive) want.push('q_total', 's_total');
  if (view.thd) {
    const vthd = usable(c, read.ids, ['thd_v_ln', 'thd_v_ll'])[0];
    if (vthd) want.push(vthd);
    want.push('thd_i_a', 'thd_i_b', 'thd_i_c', '~v_unbalance', '~i_unbalance');
  }
  const got = usable(c, read.ids, want);
  if (view.thd && !got.some((t) => t.startsWith('thd_') || t.startsWith('~')))
    c.notes.add(`${placeName(c.plant, view.src)} does not report harmonics or unbalance.`);
  return got.flatMap((tag) => linesOf(c, { src: view.src, q: tag }, null, false));
}

/** Energy by Meter: one bar per metered part of the site, narrowed by an old link's meters. */
function eachMeter(c: Ctx): Draft[] {
  const { view, plant } = c;
  let bars = plant.bars;
  if (view.only.length) {
    const gone = view.only.filter((d) => !plant.placed.has(d)).length;
    if (gone)
      c.notes.add(
        `${gone} meter${gone === 1 ? '' : 's'} from the link ${gone === 1 ? 'is' : 'are'} no longer available and ${gone === 1 ? 'was' : 'were'} left out.`,
      );
    const kept = new Set<string>();
    for (const d of view.only.filter((x) => plant.placed.has(x))) {
      const bar = bars.find((x) => plant.below.get(x.selectionId)?.has(d));
      if (!bar) {
        c.notes.add(`${plant.names.get(d)} is not shown as a bar here.`);
        continue;
      }
      kept.add(bar.selectionId);
      if (!bar.deviceIds.includes(d))
        c.notes.add(`${plant.names.get(d)} is shown inside ${bar.label}.`);
    }
    if (kept.size) {
      bars = bars.filter((x) => kept.has(x.selectionId));
      c.narrowed = true;
    } else c.notes.add('None of the linked meters are shown here; showing all meters.');
  }
  return bars.map((b) => ({
    src: b.selectionId,
    tag: ENERGY_TAG,
    q: 'energy',
    place: b.label,
    what: 'Energy used',
    unit: 'kWh',
    dp: 0,
    devices: b.deviceIds,
    param: '',
    field: 'avg',
    from: null,
  }));
}

export function planLines(
  view: View,
  plant: Plant,
  tags: Tags,
  wiring: ReadonlyMap<string, Wiring>,
): Plan {
  const plan = planView(view, plant, tags, wiring);
  if (plan.lines.length || plan.choose || !view.fallback) return plan;
  const site = planView({ ...view, src: SITE, more: [] }, plant, tags, wiring);
  return {
    ...site,
    fellBack: true,
    notes: [...plan.notes, 'The link could not be shown as it was, so this is the whole site.'],
  };
}

function planView(view: View, plant: Plant, tags: Tags, wiring: ReadonlyMap<string, Wiring>): Plan {
  const c: Ctx = { view, plant, tags, wiring, notes: new Set(), narrowed: false };
  const energy = view.q === 'energy';
  const primary =
    view.src === EACH
      ? energy
        ? eachMeter(c)
        : []
      : linesOf(c, { src: view.src, q: view.q }, null, view.phases && !energy);
  if (view.src === EACH && !energy) c.notes.add('Pick a meter or the whole site.');
  const extras = energy || view.src === EACH ? [] : extrasOf(c);
  const added = view.more.flatMap((entry, i) => {
    const l = resolveLine(view, entry);
    const isEnergy = l.q === 'energy';
    if (isEnergy !== energy) {
      c.notes.add(
        `Energy is drawn per hour or day, so it cannot share a chart with other values: ${quantityOf(l.q)?.label ?? tagLabel(l.q)} for ${placeName(plant, l.src)} is left out.`,
      );
      return [];
    }
    return linesOf(c, l, i, view.phases && !energy);
  });
  const earlier =
    view.src === EACH ? [] : view.ago.flatMap((ago) => primary.map((l) => ({ ...l, ago })));

  const units: string[] = [];
  const lines: PlotLine[] = [];
  let over = 0;
  const thirdUnit = new Set<string>();
  // "Each meter" is one stacked question, not lines to tell apart: the 8-line limit is for comparing.
  const max = view.src === EACH ? Infinity : MAX_LINES;
  for (const d of [...primary, ...extras, ...added, ...earlier]) {
    const g = unitGroup(d.unit);
    if (!units.includes(g) && units.length >= MAX_UNITS) {
      thirdUnit.add(`${d.what} (${g || 'no unit'})`);
      continue;
    }
    if (lines.length >= max) {
      over += 1;
      continue;
    }
    if (!units.includes(g)) units.push(g);
    const axis = !view.oneAxis && units.indexOf(g) === 1 ? 1 : 0;
    lines.push({ ...d, axis, key: `${d.src}|${d.tag}|${d.ago ?? ''}|${lines.length}` });
  }
  if (over)
    c.notes.add(
      `A chart shows up to ${MAX_LINES} lines, so ${over} more ${over === 1 ? 'is' : 'are'} left out. Remove a line to see ${over === 1 ? 'it' : 'them'}.`,
    );
  if (thirdUnit.size)
    c.notes.add(
      `A chart has room for ${MAX_UNITS} units (${units.map(groupWords).join(' and ')} are on it). Left out: ${[...thirdUnit].join(', ')}.`,
    );
  return { lines, energy, notes: [...c.notes], units, narrowed: c.narrowed, choose: c.choose };
}

/** Why "+ Compare" cannot add a line of this quantity, or null when it can. */
export function addBlocked(plan: Plan, q: string): string | null {
  if ((q === 'energy') !== plan.energy)
    return 'Energy is drawn per hour or day, so it cannot share a chart with other values.';
  if (plan.lines.length >= MAX_LINES)
    return `A chart shows up to ${MAX_LINES} lines. Remove one to add another.`;
  const unit = quantityOf(q)?.unit ?? UNIT_OF_TAG(q);
  if (!plan.units.includes(unitGroup(unit)) && plan.units.length >= MAX_UNITS)
    return `A chart has room for ${MAX_UNITS} units (${plan.units.map(groupWords).join(' and ')}). Remove a line to add a third.`;
  return null;
}

/** "Whole site (Main Incomer), kW"-style legend text of a line. */
export function lineName(l: PlotLine, plan: Plan, plant: Plant): string {
  const sameWhat = plan.lines.every((x) => x.what === l.what);
  const samePlace = plan.lines.every((x) => x.place === l.place);
  const read =
    isSiteSrc(plant, l.src) && l.devices.length === 1
      ? ` (${plant.names.get(l.devices[0]!) ?? l.devices[0]})`
      : '';
  const who = `${l.place}${read}`;
  const base = sameWhat && !samePlace ? who : samePlace && !sameWhat ? l.what : `${who}: ${l.what}`;
  const text = plan.lines.length === 1 ? who : base;
  return l.ago ? `${text}, ${AGO[l.ago].label}` : text;
}
