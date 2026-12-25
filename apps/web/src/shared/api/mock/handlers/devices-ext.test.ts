import { beforeEach, describe, expect, it } from 'vitest';
import * as engine from '../engine';
import {
  MOCK_RETIRED,
  deviceExtHandler,
  mockRetiredAt,
  resetMockDeviceSettings,
  resetMockRetirement,
} from './devices-ext';

const call = (path: string, method = 'GET', body?: unknown) =>
  deviceExtHandler({ path, method, body, url: new URL(`http://x${path}`), headers: new Headers() });

const id = engine.listDevices()[0]!.id;

describe('mock device settings handler', () => {
  beforeEach(() => resetMockDeviceSettings());

  it('ignores other paths and methods', () => {
    expect(call('/devices')).toBeUndefined();
    expect(call(`/devices/${id}/stats`)).toBeUndefined();
    expect(call(`/devices/${id}/settings`, 'DELETE')).toBeUndefined();
  });

  it('GET is all-null for a device without settings; 404 for an unknown device', async () => {
    expect(await call(`/devices/${id}/settings`)!.json()).toEqual({
      deviceId: id,
      ratedCurrentA: null,
      nominalVoltageV: null,
      ratedKva: null,
      wiring: null,
      maxKw: null,
      ctPrimaryA: null,
      lineVoltageV: null,
      effectiveMaxKw: 5000,
      maxKwSource: 'default',
      updatedAt: null,
      updatedBy: null,
    });
    expect(call('/devices/nope/settings')!.status).toBe(404);
    expect(call('/devices/nope/settings', 'PUT', { ratedKva: 5 })!.status).toBe(404);
  });

  it('PUT merges, clears with null and persists across calls', async () => {
    const a = await call(`/devices/${id}/settings`, 'PUT', {
      ratedCurrentA: 400,
      nominalVoltageV: 230,
    })!.json();
    expect(a).toMatchObject({ ratedCurrentA: 400, nominalVoltageV: 230, ratedKva: null });
    expect(a.updatedAt).toEqual(expect.any(String));
    const b = await call(`/devices/${id}/settings`, 'PUT', {
      ratedCurrentA: null,
      ratedKva: 630,
    })!.json();
    expect(b).toMatchObject({ ratedCurrentA: null, nominalVoltageV: 230, ratedKva: 630 });
    expect(await call(`/devices/${id}/settings`)!.json()).toMatchObject({
      nominalVoltageV: 230,
      ratedKva: 630,
    });
  });

  it('keeps the three guard settings and answers with the limit they give', async () => {
    const a = await call(`/devices/${id}/settings`, 'PUT', {
      ctPrimaryA: 800,
      lineVoltageV: 400,
    })!.json();
    expect(a).toMatchObject({ ctPrimaryA: 800, maxKwSource: 'derived' });
    expect(Math.round(a.effectiveMaxKw)).toBe(554);
    const b = await call(`/devices/${id}/settings`, 'PUT', { maxKw: 90 })!.json();
    expect(b).toMatchObject({ maxKw: 90, effectiveMaxKw: 90, maxKwSource: 'entered' });
  });

  it('PUT answers 400 for empty, non-positive, unknown or non-numeric bodies and keeps the data', async () => {
    await call(`/devices/${id}/settings`, 'PUT', { ratedKva: 5 });
    for (const bad of [{}, { ratedKva: 0 }, { ratedKva: '5' }, { colour: 'red' }, undefined]) {
      expect(call(`/devices/${id}/settings`, 'PUT', bad)!.status).toBe(400);
    }
    expect((await call(`/devices/${id}/settings`)!.json()).ratedKva).toBe(5);
  });
});

describe('mock retirement handler (C-4)', () => {
  beforeEach(() => resetMockRetirement());

  it('keeps what was saved and refuses a date in the future', async () => {
    const path = `/devices/${MOCK_RETIRED.placed.id}/retirement`;
    expect((await call(path)!.json()).lastGoodAt).toMatch(/T05:15:00\.000Z$/);
    expect(mockRetiredAt(MOCK_RETIRED.placed.id)).toBeNull();
    const retiredAt = '2025-03-12T00:00:00.000Z';
    expect(call(path, 'PUT', { retiredAt })!.status).toBe(200);
    expect(mockRetiredAt(MOCK_RETIRED.placed.id)).toBe(retiredAt);
    // set at the last reading: stored one minute later, so the reading counts
    const last = (await call(path)!.json()).lastGoodAt as string;
    call(path, 'PUT', { retiredAt: last });
    expect(Date.parse(mockRetiredAt(MOCK_RETIRED.placed.id)!)).toBe(Date.parse(last) + 60_000);
    call(path, 'PUT', { retiredAt });
    const future = new Date(Date.now() + 86_400_000).toISOString();
    expect(call(path, 'PUT', { retiredAt: future })!.status).toBe(400);
    expect(mockRetiredAt(MOCK_RETIRED.placed.id)).toBe(retiredAt);
  });
});
