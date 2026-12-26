import { describe, expect, it, beforeEach } from 'vitest';
import {
  LIMIT_NAMES,
  SiteSettingsUpdateSchema,
  validateHierarchy,
  type DeviceLatest,
  type Device,
  type HierarchyResponse,
  type Overview,
  type SiteSettings,
} from '@qtech-ems/contracts';
import type { MockContext, MockHandler } from '../../../handlers/types';
import { getMockupData, MOCKUP_NOW } from '../demo-data';
import { devicesHandler } from './devices';
import { hierarchyHandler, resetFixtureHierarchy } from './hierarchy';
import { createFixtureLiveSource } from './live';
import { overviewHandler } from './overview';
import { settingsHandler, resetFixtureSettings } from './settings';
import { sitesHandler } from './sites';
import { fixtureHierarchyDoc, MOCKUP_DAY_START } from './topology';

const ctx = (
  path: string,
  method = 'GET',
  body?: unknown,
  headers: HeadersInit = {},
): MockContext => ({
  path,
  url: new URL(`http://x/api/v1${path}`),
  method,
  body,
  headers: new Headers(headers),
});
async function ask<T>(h: MockHandler, path: string): Promise<T> {
  const res = h(ctx(path));
  expect(res).toBeDefined();
  return (await res!.json()) as T;
}
const d = getMockupData();

describe('fixture hierarchy', () => {
  beforeEach(resetFixtureHierarchy);

  it('is valid under the contract rules and carries the mockup tree', async () => {
    const doc = fixtureHierarchyDoc();
    const devices = new Map(d.allMeters().map((m) => [m.id, { siteId: 'site1' }]));
    expect(validateHierarchy(doc, { devices })).toEqual([]);
    const h = await ask<HierarchyResponse>(hierarchyHandler, '/hierarchy');
    const byId = new Map(h.nodes.map((n) => [n.id, n]));
    expect(byId.get('utility')).toMatchObject({ kind: 'supply', ratingKv: 11, parentId: 'site1' });
    expect(byId.get('xfmr')).toMatchObject({ kind: 'transformer', parentId: 'utility' });
    expect(byId.get('m01')).toMatchObject({ kind: 'meter', isTotal: true, icon: 'building' });
    expect(h.nodes.filter((n) => n.isTotal)).toHaveLength(1);
    expect(h.nodes.filter((n) => n.kind === 'meter')).toHaveLength(12);
    expect(byId.get('m01')!.parentId).toBe('xfmr');
    for (const a of ['area-a', 'area-b', 'utilities', 'warehouse'])
      expect(byId.get(a)).toMatchObject({ kind: 'area', parentId: 'xfmr' });
    expect(byId.get('m12')!.parentId).toBe('utilities');
    expect(byId.get('m02')!.parentId).toBe('area-a');
    expect(byId.get('m08')!.icon).toBe('lighting');
    expect(h.nodes.filter((n) => n.kind === 'supply' || n.kind === 'transformer')).toHaveLength(2);
  });

  it('flags the retired meter and leaves nothing unassigned', async () => {
    const h = await ask<HierarchyResponse>(hierarchyHandler, '/hierarchy');
    expect(h.retired.map((r) => r.id)).toEqual(['m12']);
    expect(h.retired[0]!.nodeId).toBe('m12');
    expect(h.unassigned).toEqual([]);
  });

  it('supports If-Match saves', async () => {
    const h = await ask<HierarchyResponse>(hierarchyHandler, '/hierarchy');
    const doc = fixtureHierarchyDoc();
    expect(hierarchyHandler(ctx('/hierarchy', 'PUT', doc))!.status).toBe(428);
    expect(hierarchyHandler(ctx('/hierarchy', 'PUT', doc, { 'If-Match': '9' }))!.status).toBe(409);
    const ok = hierarchyHandler(ctx('/hierarchy', 'PUT', doc, { 'If-Match': String(h.revision) }))!;
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as HierarchyResponse).revision).toBe(h.revision + 1);
  });

  it('passes unrelated paths on', () => {
    expect(hierarchyHandler(ctx('/overview'))).toBeUndefined();
  });
});

describe('fixture devices and sites', () => {
  it('lists the mockup meters, the retired one disabled', async () => {
    const list = await ask<Device[]>(devicesHandler, '/devices');
    expect(list).toHaveLength(12);
    expect(list.find((x) => x.id === 'm12')!.enabled).toBe(false);
    expect(list.filter((x) => x.enabled)).toHaveLength(d.meters().length);
    expect(list.find((x) => x.id === 'm02')!.name).toBe('Press Line 1');
  });

  it('answers device, tags and latest; unknown is 404', async () => {
    expect((await ask<Device>(devicesHandler, '/devices/m01')).name).toBe('Main Incomer');
    expect(devicesHandler(ctx('/devices/nope'))!.status).toBe(404);
    expect(devicesHandler(ctx('/devices/nope/latest'))!.status).toBe(404);
    const latest = await ask<DeviceLatest>(devicesHandler, '/devices/m02/latest');
    const p = latest.values.find((v) => v.key === 'p_total')!;
    expect(p.value).toBe(Math.round(d.live('m02', 0)!.kW * 10) / 10);
    expect(latest.values.find((v) => v.key === 'e_act_del')!.value).toBeGreaterThan(0);
    const off = await ask<DeviceLatest>(devicesHandler, '/devices/m06/latest');
    expect(off.values.every((v) => v.value === null && v.quality === 2)).toBe(true);
  });

  it('serves the mockup site', async () => {
    expect(await ask(sitesHandler, '/sites')).toEqual([
      { id: 'site1', name: 'Demo Plant (example)', timezone: 'Asia/Karachi' },
    ]);
  });
});

describe('fixture overview', () => {
  it('lists active meters only, with mockup today energy', async () => {
    const ov = await ask<Overview>(overviewHandler, '/overview');
    expect(ov.devices.map((x) => x.id)).not.toContain('m12');
    expect(ov.devices).toHaveLength(d.meters().length);
    for (const dev of ov.devices)
      expect(dev.today_kwh).toBe(d.energy(dev.id, MOCKUP_DAY_START, MOCKUP_NOW, 'total'));
    const m06 = ov.devices.find((x) => x.id === 'm06')!;
    expect(m06.online).toBe(false);
    expect(m06.values.p_total!.value).toBeNull();
    expect(Date.parse(ov.generated_at) - Date.parse(m06.last_seen!)).toBeCloseTo(
      6.8 * 3_600_000,
      -3,
    );
  });

  it('data rules: the total equals the incomer, never the sum of ancestor + descendants', async () => {
    const ov = await ask<Overview>(overviewHandler, '/overview');
    const main = ov.devices.find((x) => x.id === 'm01')!.today_kwh!;
    expect(main).toBe(d.energy([], MOCKUP_DAY_START, MOCKUP_NOW, 'total'));
    const leaves = ov.devices.filter((x) => x.id !== 'm01').reduce((a, x) => a + x.today_kwh!, 0);
    // the incomer measures the leaves plus 3-5 % loss; summing both would double count
    expect(main).toBeGreaterThan(leaves);
    expect(main).toBeLessThan(leaves * 1.06);
  });
});

describe('fixture settings', () => {
  beforeEach(resetFixtureSettings);
  it('gives the mockup contract MDI and emission factor', async () => {
    const s = await ask<SiteSettings>(settingsHandler, '/settings/site/site1');
    expect(s).toEqual({
      ...Object.fromEntries(LIMIT_NAMES.map((n) => [n, null])),
      siteId: 'site1',
      contractMdiKw: d.contractMdiKw,
      energyGuardTolerance: null,
      emissionFactorKgPerKwh: 0.4,
      demandIntervalMin: 30,
      demandMethod: 'fixed',
    });
    expect(settingsHandler(ctx('/settings/site/other'))!.status).toBe(404);
  });
  it('keeps a PUT for the session and rejects bad bodies', async () => {
    expect(SiteSettingsUpdateSchema.safeParse({ contractMdiKw: 900 }).success).toBe(true);
    const res = settingsHandler(ctx('/settings/site/site1', 'PUT', { contractMdiKw: 900 }))!;
    expect(((await res.json()) as SiteSettings).contractMdiKw).toBe(900);
    expect(settingsHandler(ctx('/settings/site/site1', 'PUT', { contractMdiKw: -1 }))!.status).toBe(
      400,
    );
  });
});

describe('fixture live source', () => {
  const src = createFixtureLiveSource(() => Date.UTC(2026, 11, 4, 12));
  it('snapshot has every active meter, the offline one null', () => {
    const snap = src.snapshot();
    expect(snap.devices).toHaveLength(d.meters().length);
    expect(snap.devices.find((x) => x.id === 'm06')).toMatchObject({ online: false });
    expect(snap.devices.find((x) => x.id === 'm06')!.values.p_total!.v).toBeNull();
    expect(snap.devices.find((x) => x.id === 'm01')!.values.p_total!.v).toBe(
      Math.round(d.live('m01', 0)!.kW * 10) / 10,
    );
  });
  it('re-sends unchanged values every tick, online meters only', () => {
    const a = src.tick();
    const b = src.tick();
    expect(a).toEqual(b);
    expect(new Set(a.map((u) => u.device_id))).toEqual(
      new Set(
        d
          .meters()
          .filter((m) => m.online)
          .map((m) => m.id),
      ),
    );
  });
  it('backfills 5 minutes of p_total, oldest first', () => {
    const bf = src.backfill();
    expect(bf.every((u) => u.key === 'p_total')).toBe(true);
    const m01 = bf.filter((u) => u.device_id === 'm01').map((u) => Date.parse(u.t));
    expect(m01).toHaveLength(60);
    expect([...m01].sort((x, y) => x - y)).toEqual(m01);
  });
});
