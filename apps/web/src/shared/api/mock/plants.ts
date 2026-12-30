/**
 * Practice plants for the one-line page (mock builds only): `?plant=image` (the owner's picture), `?plant=20`
 * or `?plant=30`, remembered for the browser tab (sessionStorage `ems.plant`); `?plant=off` clears it.
 * `VITE_PLANT` is the default when neither is given. Without a plant the default mock meters stay as they are.
 */
import type { HierarchyDoc } from '@qtech-ems/contracts';

export type PlantId = 'image' | '20' | '30';

export interface PlantMeter {
  unit: number;
  name: string;
  /** Mean load: live readings and energy hold it, with no daily shape. */
  kw: number;
  pf: number;
  lead: boolean;
  online: boolean;
}

/** With the breaker's name, which the contract does not carry yet: the mock's GET adds it again. */
export type PlantNode = HierarchyDoc['nodes'][number] & { breakerName?: string };

export interface Plant {
  meters: PlantMeter[];
  nodes: PlantNode[];
}

const KEY = 'ems.plant';
const isPlant = (v: string | null | undefined): v is PlantId =>
  v === 'image' || v === '20' || v === '30';

export function readPlant(
  search: string = globalThis.location?.search ?? '',
  mock: boolean = import.meta.env.VITE_MOCK === '1',
  preset: string | undefined = import.meta.env.VITE_PLANT,
): PlantId | null {
  if (!mock) return null;
  const q = new URLSearchParams(search).get('plant');
  try {
    // "off" is stored too, so that it also wins over VITE_PLANT after the redirect drops the query
    if (isPlant(q) || q === 'off') sessionStorage.setItem(KEY, q);
    const chosen = sessionStorage.getItem(KEY) ?? preset;
    return isPlant(chosen) ? chosen : null;
  } catch {
    return null;
  }
}

/** Mean volts line to line of every plant meter. */
export const PLANT_VOLTS_LL = 396;
/** Units start here: below are the default mock's meters and its special cases (8 to 13). */
const FIRST_UNIT = 21;

type Feeder = [name: string, kw: number, state?: 'offline' | 'leading'];
interface Area {
  name: string;
  feeders: Feeder[];
  areas?: Area[];
}

function build(
  mains: { grid: number; gridPf: number },
  direct: Feeder[],
  areas: Area[],
  feederPf: number,
): Plant {
  const meters: PlantMeter[] = [];
  const nodes: PlantNode[] = [];
  // breaker names in drawing order: Q1 to Q3 are the three sources', then the loads' depth first
  let q = 3;
  const breaker = () => ({ breakerName: `Q${(q += 1)}` });
  const add = (
    id: string,
    parentId: string | null,
    kind: HierarchyDoc['nodes'][number]['kind'],
    name: string,
    more: Partial<PlantNode> = {},
  ) => nodes.push({ id, parentId, kind, name, deviceId: null, isTotal: false, ...more });
  const meter = (
    parentId: string,
    name: string,
    kw: number,
    pf: number,
    isTotal = false,
    state?: Feeder[2],
  ) => {
    const unit = FIRST_UNIT + meters.length;
    meters.push({
      unit,
      name,
      kw,
      pf: state === 'leading' ? 0.82 : pf,
      lead: state === 'leading',
      online: state !== 'offline',
    });
    add(`m-${unit}`, parentId, 'meter', name, {
      deviceId: `mtr-${unit}`,
      isTotal,
      ...(isTotal ? {} : breaker()),
    });
  };
  const area = (a: Area, parentId: string, id: string) => {
    add(id, parentId, 'area', a.name, breaker());
    for (const [name, kw, state] of a.feeders) meter(id, name, kw, feederPf, false, state);
    a.areas?.forEach((sub, i) => area(sub, id, `${id}-${i + 1}`));
  };

  add('site1', null, 'site', 'Demo Plant');
  add('grid', 'site1', 'supply', 'Utility', { ratingKv: 11 });
  add('tx1', 'grid', 'transformer', 'Transformer 1', {
    ratingKv: 0.4,
    ratingKva: 1600,
    breakerName: 'Q1',
  });
  meter('tx1', 'Grid Incomer', mains.grid, mains.gridPf, true);
  for (const [name, kw] of direct) meter('tx1', name, kw, feederPf);
  areas.forEach((a, i) => area(a, 'tx1', `area${i + 1}`));
  // Setup's validation does not allow a meter directly under a supply; GET /hierarchy does not validate.
  add('solar', 'site1', 'supply', 'Solar', { supplyType: 'solar', breakerName: 'Q2' });
  meter('solar', 'Solar Incomer', 210, 0.999, true);
  add('gen', 'site1', 'supply', 'Generator', { supplyType: 'generator', breakerName: 'Q3' });
  meter('gen', 'Generator', 0, 1, true);
  return { meters, nodes };
}

/** A large plant: the grid carries what solar does not, plus 2 % of losses. */
function large(areas: Area[]): Plant {
  const sum = (a: Area): number =>
    a.feeders.reduce((t, f) => t + f[1], 0) + (a.areas ?? []).reduce((t, s) => t + sum(s), 0);
  const total = areas.reduce((t, a) => t + sum(a), 0);
  return build({ grid: Math.round(total * 1.02 - 210), gridPf: 0.94 }, [], areas, 0.92);
}

const compressedAir: Area = {
  name: 'Compressed Air',
  feeders: [
    ['Compressor 1', 74],
    ['Compressor 2', 58],
  ],
};

const PLANTS: Record<PlantId, () => Plant> = {
  image: () =>
    build(
      { grid: 524.06, gridPf: 0.94 },
      [
        ['Spinning', 412.36],
        ['Compressor Room', 180.2],
        ['HVAC Plant', 96.5],
        ['Water Pumps', 45],
      ],
      [],
      // just above the 0.9 alarm limit: the picture has no alarm
      0.905,
    ),
  '20': () =>
    large([
      {
        name: 'Spinning',
        feeders: [
          ['Ring Frame 1', 96],
          ['Ring Frame 2', 91],
          ['Carding', 72],
          ['Blow Room', 55],
          ['Winder', 38, 'offline'],
        ],
      },
      {
        name: 'Weaving',
        feeders: [
          ['Loom Shed 1', 88],
          ['Loom Shed 2', 83],
          ['Warping', 24],
          ['Sizing', 46],
          ['Humidification', 62],
        ],
      },
      {
        name: 'Finishing',
        feeders: [
          ['Stenter', 77],
          ['Jet Dyeing', 64],
          ['Calender', 29],
        ],
      },
      {
        name: 'Utilities',
        feeders: [
          ['Chiller', 85, 'leading'],
          ['Water Pumps', 34],
        ],
        areas: [compressedAir],
      },
    ]),
  '30': () =>
    large([
      {
        name: 'Spinning',
        feeders: [
          ['Ring Frame 1', 92],
          ['Ring Frame 2', 88],
          ['Ring Frame 3', 85],
          ['Carding', 66],
          ['Blow Room', 48],
          ['Draw Frame', 26],
          ['Roving', 31],
          ['Winder', 35, 'offline'],
        ],
      },
      {
        name: 'Weaving',
        feeders: [
          ['Loom Shed 1', 79],
          ['Loom Shed 2', 74],
          ['Loom Shed 3', 68],
          ['Warping', 22],
          ['Sizing', 41],
          ['Drawing-in', 9],
          ['Humidification', 56],
        ],
      },
      {
        name: 'Finishing',
        feeders: [
          ['Stenter', 72],
          ['Jet Dyeing', 58],
          ['Bleaching', 37],
          ['Calender', 25],
          ['Printing', 44],
        ],
      },
      {
        name: 'Utilities',
        feeders: [
          ['Chiller', 80, 'leading'],
          ['Water Pumps', 32],
          ['Boiler House', 27],
        ],
        areas: [compressedAir],
      },
      {
        name: 'Warehouse',
        feeders: [
          ['Lighting', 14],
          ['Forklift Chargers', 18],
        ],
      },
    ]),
};

export const plantOf = (id: PlantId): Plant => PLANTS[id]();

const active = readPlant();
/** The plant of this browser tab, read once when the module loads; null = the default mock. */
export const PLANT: Plant | null = active ? plantOf(active) : null;
