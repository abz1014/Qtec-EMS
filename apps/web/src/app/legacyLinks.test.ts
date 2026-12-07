import { describe, expect, it } from 'vitest';
import { PLANT_SUMMARY_ID as PS } from '@/features/dashboards/plantSummary';
import { PLANT_SUMMARY_ID, v2DashboardPath, v2DevicePath, withQuery } from './legacyLinks';

describe('v2DevicePath', () => {
  it.each([
    ['mtr-10', '', '/diagrams/device/mtr-10'],
    ['mtr-10', '?tab=pq', '/diagrams/device/mtr-10?tab=pq'],
    ['mtr-10', '?tab=energy', '/diagrams/device/mtr-10?tab=ed'],
    ['mtr-10', '?tab=logs', '/diagrams/device/mtr-10?tab=logs'],
    ['mtr-10', '?tab=setup', '/diagrams/device/mtr-10?tab=setup'],
    ['mtr-10', '?tab=bogus', '/diagrams/device/mtr-10'],
    ['mtr-10', '?tab=energy&x=1', '/diagrams/device/mtr-10?tab=ed&x=1'],
    ['mtr-10', '?x=1', '/diagrams/device/mtr-10?x=1'],
    ['a b', '', '/diagrams/device/a%20b'],
  ])('%s %s -> %s', (id, search, to) => expect(v2DevicePath(id, search)).toBe(to));
});

describe('withQuery', () => {
  it.each([
    ['/trends/new', '', '/trends/new'],
    ['/trends/new', '?', '/trends/new'],
    ['/trends/energy-meter', '?meters=a,b&preset=7d', '/trends/energy-meter?meters=a,b&preset=7d'],
    ['/alarms/events', 'a=1', '/alarms/events?a=1'],
  ])('%s %s -> %s', (p, s, to) => expect(withQuery(p, s)).toBe(to));
});

describe('v2DashboardPath', () => {
  it.each([
    ['', '/dashboards/plant-energy/summary'],
    ['abc123', '/dashboards/my/abc123'],
    ['abc123/', '/dashboards/my/abc123'],
    ['abc123/gadgets/g1', '/dashboards/my/abc123'],
    ['plant-summary', '/dashboards/plant-energy/summary'],
    ['plant-summary/gadgets/g1', '/dashboards/plant-energy/summary'],
    ['a/b', '/dashboards/plant-energy/summary'],
    ['a/b/c/d', '/dashboards/plant-energy/summary'],
    ['a/other/g', '/dashboards/plant-energy/summary'],
  ])('%j -> %s', (splat, to) => expect(v2DashboardPath(splat)).toBe(to));
});

it('PLANT_SUMMARY_ID matches the dashboards feature', () => expect(PLANT_SUMMARY_ID).toBe(PS));
