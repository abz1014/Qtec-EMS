import {
  DeviceSettingsUpdateSchema,
  emptyDeviceSettings,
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

const NUMBER_FIELDS = ['ratedCurrentA', 'nominalVoltageV', 'ratedKva'] as const;

/** Merge rule of the real API: omitted keys stay, null clears, a number sets. */
function merge(prev: DeviceSettings, update: DeviceSettingsUpdate): DeviceSettings {
  const next: DeviceSettings = { ...prev };
  for (const f of NUMBER_FIELDS) {
    const v = update[f];
    if (v !== undefined) next[f] = v;
  }
  if (update.wiring !== undefined) next.wiring = update.wiring;
  next.updatedAt = new Date().toISOString();
  next.updatedBy = 'mock';
  return next;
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
    if (!engine.getDevice(id)) return notFound(`device "${id}" not found`);
    if (method === 'GET') return json({ deviceId: id, lastGoodAt: null });
    const at = (body as { retiredAt?: string | null } | undefined)?.retiredAt ?? null;
    if (at !== null && Date.parse(at) > Date.now()) {
      const message = 'a retirement date cannot be in the future';
      return json({ statusCode: 400, error: 'Bad Request', message }, 400);
    }
    return json({ deviceId: id, retiredAt: at });
  }
  const m = /^\/devices\/([^/]+)\/settings$/.exec(path);
  if (!m) return undefined;
  const id = decodeURIComponent(m[1]!);
  if (method !== 'GET' && method !== 'PUT') return undefined;
  if (!engine.getDevice(id)) return notFound(`device "${id}" not found`);
  const all = load();
  const current = all[id] ?? emptyDeviceSettings(id);
  if (method === 'GET') return json(current);
  const parsed = DeviceSettingsUpdateSchema.safeParse(body);
  if (!parsed.success) {
    return json({ statusCode: 400, error: 'Bad Request', message: parsed.error.message }, 400);
  }
  const next = merge(current, parsed.data);
  save({ ...all, [id]: next });
  return json(next);
};
