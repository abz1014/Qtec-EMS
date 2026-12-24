import { beforeEach, describe, expect, it } from 'vitest';
import * as engine from '../engine';
import { deviceExtHandler, resetMockDeviceSettings } from './devices-ext';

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
    expect(a).toMatchObject({ ctPrimaryA: 800, maxKwSource: 'ct_voltage' });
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
