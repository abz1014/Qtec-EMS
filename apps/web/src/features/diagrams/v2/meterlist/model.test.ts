import { describe, expect, it } from 'vitest';
import type { HierarchyResponse } from '@qtech-ems/contracts';
import { meterListModel, sinceText } from './model';

const n = (id: string, parentId: string | null, kind: string, extra = {}) => ({
  id,
  parentId,
  kind,
  name: id,
  deviceId: null,
  isTotal: false,
  sortOrder: 0,
  path: `/${id}/`,
  depth: 0,
  ...extra,
});

const h = {
  siteId: 's',
  revision: 1,
  nodes: [
    n('site', null, 'site'),
    n('main', 'site', 'meter', { deviceId: 'm01', isTotal: true, icon: 'building' }),
    n('areaA', 'site', 'area'),
    n('pl1', 'areaA', 'meter', { deviceId: 'm02' }),
    n('old', 'areaA', 'meter', { deviceId: 'm09' }),
  ],
  unassigned: [],
  retired: [{ id: 'm09', name: 'old', enabled: false, nodeId: 'old' }],
} as unknown as HierarchyResponse;

describe('meterListModel', () => {
  it('lists active meters in tree order with their area and keeps retired apart', () => {
    const m = meterListModel(h);
    expect(m.active.map((c) => [c.deviceId, c.area])).toEqual([
      ['m01', 'Site'],
      ['m02', 'areaA'],
    ]);
    expect(m.retired.map((c) => c.deviceId)).toEqual(['m09']);
  });
  it('formats elapsed time', () => {
    expect(sinceText(14 * 3_600_000 + 3 * 60_000)).toBe('14h 3m');
    expect(sinceText(26 * 3_600_000)).toBe('1d 2h 0m');
  });
});
