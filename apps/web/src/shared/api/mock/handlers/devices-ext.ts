import {
  DeviceSettingsUpdateSchema,
  emptyDeviceSettings,
  withKwLimit,
  type DeviceSettings,
  type DeviceSettingsUpdate,
} from '@qtech-ems/contracts';
import * as engine from '../engine';
import { json, notFound, type MockHandler } from './types';

const KEY = 'qtech.mock.deviceSettings';

type Stored = Record<string, DeviceSettings>;

let memory: Stored = {};

const storage = (): Storage | null => {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null;
  }
};

function load(): Stored {
  const raw = storage()?.getItem(KEY);
  if (!raw) return memory;
  try {
    return JSON.parse(raw) as Stored;
  } catch {
    return memory;
  }
}

function save(all: Stored): void {
  memory = all;
  storage()?.setItem(KEY, JSON.stringify(all));
}

/** Test helper: forget every saved device setting. */
export function resetMockDeviceSettings(): void {
  memory = {};
  storage()?.removeItem(KEY);
}

const NUMBER_FIELDS = [
  'ratedCurrentA',
  'nominalVoltageV',
  'ratedKva',
  'maxKw',
  'ctPrimaryA',
  'lineVoltageV',
] as const;

/** Merge rule of the real API: omitted keys stay, null clears, a number sets. */
function merge(prev: DeviceSettings, update: DeviceSettingsUpdate): DeviceSettings {
  const next: DeviceSettings = { ...prev };
  for (const f of NUMBER_FIELDS) {
    const v = update[f];
    if (v !== undefined) next[f] = v;
  }
  if (update.wiring !== undefined) next.wiring = update.wiring;
  Object.assign(next, withKwLimit(next));
  next.updatedAt = new Date().toISOString();
  next.updatedBy = 'mock';
  return next;
}

const RETIREMENT_KEY = 'qtech.mock.retirement';
let retirementMemory: Record<string, string | null> = {};

/** Retired meters of the mock site: they are not in the engine, so they have no live data. */
export const MOCK_RETIRED = {
  placed: { id: 'mtr-9', name: 'Old Chiller' },
  unplaced: { id: 'mtr-8', name: 'Old Pump' },
};

/** The newest good reading of the retired placed meter: 10:15 site time, three days ago. */
const mockLastGood = (now = Date.now()) =>
  new Date((Math.floor(now / 86_400_000) - 3) * 86_400_000 + 5.25 * 3_600_000).toISOString();

function loadRetirement(): Record<string, string | null> {
  const raw = storage()?.getItem(RETIREMENT_KEY);
  if (!raw) return retirementMemory;
  try {
    return JSON.parse(raw) as Record<string, string | null>;
  } catch {
    return retirementMemory;
  }
}

/** The retirement date saved for a meter in the mock; null = none. */
export const mockRetiredAt = (id: string): string | null => loadRetirement()[id] ?? null;

/** Test helper: forget every saved retirement date. */
export function resetMockRetirement(): void {
  retirementMemory = {};
  storage()?.removeItem(RETIREMENT_KEY);
}

/**
 * Real-mode mock for GET/PUT /devices/:id/settings (owner: B3.2). Values persist for the browser session
 * (sessionStorage). The mock does not enforce roles (the UI hides the form from roles without
 * `devices.settings.write`, the real API answers 403).
 */
export const deviceExtHandler: MockHandler = ({ path, method, body }) => {
  const r = /^\/devices\/([^/]+)\/retirement$/.exec(path);
  if (r && (method === 'PUT' || method === 'GET')) {
    const id = decodeURIComponent(r[1]!);
    const retired = Object.values(MOCK_RETIRED).some((d) => d.id === id);
    if (!retired && !engine.getDevice(id)) return notFound(`device "${id}" not found`);
    if (method === 'GET') {
      const lastGoodAt = id === MOCK_RETIRED.placed.id ? mockLastGood() : null;
      return json({ deviceId: id, lastGoodAt });
    }
    let at = (body as { retiredAt?: string | null } | undefined)?.retiredAt ?? null;
    if (at !== null && Date.parse(at) > Date.now()) {
      const message = 'a retirement date cannot be in the future';
      return json({ statusCode: 400, error: 'Bad Request', message }, 400);
    }
    // as the server does: a date in the minute of the last reading is stored as the end of that minute
    const last = id === MOCK_RETIRED.placed.id ? Date.parse(mockLastGood()) : NaN;
    if (at !== null && Math.floor(Date.parse(at) / 60_000) === last / 60_000) {
      at = new Date(last + 60_000).toISOString();
    }
    retirementMemory = { ...loadRetirement(), [id]: at };
    storage()?.setItem(RETIREMENT_KEY, JSON.stringify(retirementMemory));
    return json({ deviceId: id, retiredAt: at });
  }
  const m = /^\/devices\/([^/]+)\/settings$/.exec(path);
  if (!m) return undefined;
  const id = decodeURIComponent(m[1]!);
  if (method !== 'GET' && method !== 'PUT') return undefined;
  if (!engine.getDevice(id)) return notFound(`device "${id}" not found`);
  const all = load();
  // A value saved in this browser session before a field existed still gets the field.
  const current = { ...emptyDeviceSettings(id), ...all[id] };
  if (method === 'GET') return json(current);
  const parsed = DeviceSettingsUpdateSchema.safeParse(body);
  if (!parsed.success) {
    return json({ statusCode: 400, error: 'Bad Request', message: parsed.error.message }, 400);
  }
  const next = merge(current, parsed.data);
  save({ ...all, [id]: next });
  return json(next);
};
