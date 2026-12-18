import type { HierarchyNode, ReportParams } from '@qtech-ems/contracts';
import type { HierarchySnapshot, ReportDataPorts } from './report-scope';

/** 2026-12-09 10:00 PKT. */
export const NOW = Date.parse('2026-12-09T10:00:00+05:00');

const node = (
  id: string,
  parentId: string | null,
  kind: HierarchyNode['kind'],
  name: string,
  deviceId: string | null = null,
  isTotal = false,
): HierarchyNode => ({
  id,
  parentId,
  kind,
  name,
  deviceId,
  isTotal,
  sortOrder: 0,
  path: `/${id}/`,
  depth: parentId === null ? 0 : 1,
});

/**
 * site1
 *   main (d1, Total)
 *   a1 "Production": m2 (d2 Press 1), m3 (d3 Press 2)
 *   a2 "Utilities":  m4 (d4 Chiller), m5 (d5 Old pump, RETIRED)
 * d6 "Spare" is enabled but not placed.
 */
export function snapshot(): HierarchySnapshot {
  return {
    siteId: 'site1',
    siteName: 'Demo site',
    nodes: [
      node('site1', null, 'site', 'Demo site'),
      node('main', 'site1', 'meter', 'Main incomer', 'd1', true),
      node('a1', 'site1', 'area', 'Production'),
      node('m2', 'a1', 'meter', 'Press 1', 'd2'),
      node('m3', 'a1', 'meter', 'Press 2', 'd3'),
      node('a2', 'site1', 'area', 'Utilities'),
      node('m4', 'a2', 'meter', 'Chiller', 'd4'),
      node('m5', 'a2', 'meter', 'Old pump', 'd5'),
    ],
    retired: [{ id: 'd5', name: 'Old pump', enabled: false, nodeId: 'm5' }],
    unassigned: [{ id: 'd6', name: 'Spare', enabled: true }],
    devices: [
      { id: 'd1', name: 'Main incomer', enabled: true },
      { id: 'd2', name: 'Press 1', enabled: true },
      { id: 'd3', name: 'Press 2', enabled: true },
      { id: 'd4', name: 'Chiller', enabled: true },
      { id: 'd5', name: 'Old pump', enabled: false },
      { id: 'd6', name: 'Spare', enabled: true },
    ],
  };
}

/** 1 to 3 December 2026 (PKT), daily. */
export const params = (over: Partial<ReportParams> = {}): ReportParams => ({
  template: 'data_health',
  sources: [],
  period: 'custom',
  from: '2026-12-01T00:00:00+05:00',
  to: '2026-12-04T00:00:00+05:00',
  rollup: 'day',
  compare: false,
  includeQuality: false,
  options: {},
  ...over,
});

/** A promise that never settles: a port that hangs until the run is aborted. */
export const never = <T>(): Promise<T> => new Promise<T>(() => undefined);

/**
 * `snapshot()` plus d7 "Scrapped", a disabled meter that is not placed in the tree. The port lists it under
 * `retired` with `nodeId: ''` (`HierarchyService.get` itself lists retired meters only when they are placed).
 */
export function siteWithUnplacedRetired(): HierarchySnapshot {
  const s = snapshot();
  return {
    ...s,
    retired: [...s.retired, { id: 'd7', name: 'Scrapped', enabled: false, nodeId: '' }],
    devices: [...s.devices, { id: 'd7', name: 'Scrapped', enabled: false }],
  };
}

/** `snapshot()` plus area a3 "Annex" whose only meter, m8 (d8 "Old annex meter"), is retired. */
export function siteWithRetiredOnlyArea(): HierarchySnapshot {
  const s = snapshot();
  return {
    ...s,
    nodes: [
      ...s.nodes,
      node('a3', 'site1', 'area', 'Annex'),
      node('m8', 'a3', 'meter', 'Old annex meter', 'd8'),
    ],
    retired: [...s.retired, { id: 'd8', name: 'Old annex meter', enabled: false, nodeId: 'm8' }],
    devices: [...s.devices, { id: 'd8', name: 'Old annex meter', enabled: false }],
  };
}

const unexpected = (name: string) => (): Promise<never> =>
  Promise.reject(new Error(`unexpected port call: ${name}`));

/** Every data port, each failing when called: a spec overrides the ones its template reads. */
export function unusedPorts(): ReportDataPorts {
  return {
    now: () => NOW,
    hierarchy: unexpected('hierarchy'),
    nodeEnergy: unexpected('nodeEnergy'),
    deviceEnergy: unexpected('deviceEnergy'),
    productionCalendar: unexpected('productionCalendar'),
    stats: unexpected('stats'),
    bucketPeaks: unexpected('bucketPeaks'),
    cost: unexpected('cost'),
    siteSettings: unexpected('siteSettings'),
    availability: unexpected('availability'),
    liveStatus: unexpected('liveStatus'),
    alarmPage: unexpected('alarmPage'),
  };
}
