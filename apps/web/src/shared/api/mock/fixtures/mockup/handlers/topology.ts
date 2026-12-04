/**
 * Shared pieces of the topology fixtures (FX1): ids, the device list, and the live value map. Pure functions
 * over `getMockupData()`; the fixture handlers session/hierarchy/devices/overview/sites/settings/live use it.
 *
 * Time: the demo data stores PKT wall-clock as UTC ms (see ../demo-data.ts). Day windows for "today" are
 * therefore plain `[MOCKUP_DAY_START, MOCKUP_NOW)` ms values handed to the data functions; response timestamps
 * (`time`, `last_seen`, `generated_at`) are real instants (now, or now minus an offset) so staleness logic in
 * the pages behaves.
 */
import type { Device, HierarchyDoc, LiveValue } from '@qtech-ems/contracts';
import { getMockupData, MOCKUP_CO2_FACTOR, MOCKUP_NOW } from '../demo-data';
import type { MockupMeterInfo } from '../types';

export const FIXTURE_SITE_ID = 'site1';
export const FIXTURE_SITE_NAME = 'Demo Plant (example)';
export const FIXTURE_TIMEZONE = 'Asia/Karachi';
export const FIXTURE_EMISSION_FACTOR = MOCKUP_CO2_FACTOR;
const HR = 3_600_000;
const DAY = 24 * HR;

/** Start of the demo "today" (03 Dec 2026 00:00 PKT, PKT-as-UTC convention). */
export const MOCKUP_DAY_START = Math.floor(MOCKUP_NOW / DAY) * DAY;

export const GOOD = 0 as const;
export const BAD = 2 as const;

/** The mockup's meters as devices, retired ones included (enabled:false, like the real device list). */
export function fixtureDevices(): Device[] {
  return getMockupData()
    .allMeters()
    .map((m) => ({
      id: m.id,
      name: m.name,
      template: 'generic_modbus',
      unit_id: m.unit ?? 0,
      connection: m.gateway ?? 'GW-1',
      enabled: !m.retired,
    }));
}

/** Active (non-retired) meters only. */
export const activeMeters = (): MockupMeterInfo[] => getMockupData().meters();

/**
 * The mockup's hierarchy in contract shape: site1 -> utility (supply, 11 kV) -> xfmr (transformer, 0.4 kV) ->
 * m01 (incomer meter, `isTotal`) and the areas area-a, area-b, utilities, warehouse, meters m02..m12 below the
 * areas (m12 retired). Supply and transformer are non-metered and draw on the one-line diagram only. A meter
 * cannot hold children in the contract, so the areas are siblings of the incomer under the transformer.
 * FX2 derives its node model from this document.
 */
export function fixtureHierarchyDoc(): HierarchyDoc {
  const d = getMockupData();
  const nodes: HierarchyDoc['nodes'] = [
    {
      id: FIXTURE_SITE_ID,
      parentId: null,
      kind: 'site',
      name: FIXTURE_SITE_NAME,
      deviceId: null,
      isTotal: false,
    },
    {
      id: 'utility',
      parentId: FIXTURE_SITE_ID,
      kind: 'supply',
      name: d.node('utility')!.name,
      deviceId: null,
      isTotal: false,
      ratingKv: 11,
    },
    {
      id: 'xfmr',
      parentId: 'utility',
      kind: 'transformer',
      name: d.node('xfmr')!.name,
      deviceId: null,
      isTotal: false,
      ratingKv: 0.4,
    },
  ];
  const meterNode = (id: string, parentId: string, isTotal: boolean) => {
    const n = d.node(id)!;
    return {
      id,
      parentId,
      kind: 'meter' as const,
      name: n.name,
      deviceId: id,
      isTotal,
      ...(n.icon ? { icon: n.icon as HierarchyDoc['nodes'][number]['icon'] } : {}),
    };
  };
  nodes.push(meterNode(d.MAIN, 'xfmr', true));
  for (const areaId of d.node(d.MAIN)!.children) {
    const a = d.node(areaId)!;
    nodes.push({
      id: a.id,
      parentId: 'xfmr',
      kind: 'area',
      name: a.name,
      deviceId: null,
      isTotal: false,
    });
    for (const mid of a.children) nodes.push(meterNode(mid, a.id, false));
  }
  return { siteId: FIXTURE_SITE_ID, nodes };
}

const r1 = (n: number) => Math.round(n * 10) / 10;
const r2 = (n: number) => Math.round(n * 100) / 100;

/** Line-to-line voltage of two phase voltages 120 degrees apart (G2: the mockup derives L-L this way). */
const ll = (a: number, b: number) => Math.sqrt(a * a + b * b + a * b);

/** The live value map of one meter at tick `tickN` (null for retired/unknown). Offline meters: all null. */
export function liveValues(
  meterId: string,
  tickN: number,
  time: string,
): { online: boolean; values: Record<string, LiveValue> } | null {
  const l = getMockupData().live(meterId, tickN);
  if (!l) return null;
  const q = l.online ? GOOD : BAD;
  const v = (n: number | null): LiveValue => ({ v: l.online ? n : null, q, t: time });
  const tan = Math.tan(Math.acos(l.PF || 1));
  const vln = l.VLN;
  const iAvg = (l.I[0]! + l.I[1]! + l.I[2]!) / 3;
  const vlnAvg = (vln[0]! + vln[1]! + vln[2]!) / 3;
  return {
    online: l.online,
    values: {
      p_total: v(r1(l.kW)),
      p_a: v(r1(l.kW / 3)),
      p_b: v(r1(l.kW / 3)),
      p_c: v(r1(l.kW / 3)),
      q_total: v(r1(l.kW * tan)),
      s_total: v(r1(l.PF ? l.kW / l.PF : 0)),
      v_an: v(r1(vln[0]!)),
      v_bn: v(r1(vln[1]!)),
      v_cn: v(r1(vln[2]!)),
      v_ln_avg: v(r1(vlnAvg)),
      // L-L as the mockup shows it: from the phase voltages (120 degree phasors), not one flat value
      v_ab: v(r1(ll(vln[0]!, vln[1]!))),
      v_bc: v(r1(ll(vln[1]!, vln[2]!))),
      v_ca: v(r1(ll(vln[2]!, vln[0]!))),
      v_ll_avg: v(r1(l.VLL)),
      i_a: v(r1(l.I[0]!)),
      i_b: v(r1(l.I[1]!)),
      i_c: v(r1(l.I[2]!)),
      i_avg: v(r1(iAvg)),
      pf_total: v(r2(l.PF)),
      freq: v(r2(l.Hz)),
    },
  };
}

/** Units of the keys `liveValues` emits (same as the real device tag list). */
export const LIVE_UNITS: Record<string, string | null> = {
  p_total: 'kW',
  p_a: 'kW',
  p_b: 'kW',
  p_c: 'kW',
  q_total: 'kVAR',
  s_total: 'kVA',
  p_dmd_present: 'kW',
  p_dmd_peak: 'kW',
  v_an: 'V',
  v_bn: 'V',
  v_cn: 'V',
  v_ln_avg: 'V',
  v_ab: 'V',
  v_bc: 'V',
  v_ca: 'V',
  v_ll_avg: 'V',
  i_a: 'A',
  i_b: 'A',
  i_c: 'A',
  i_avg: 'A',
  pf_total: null,
  freq: 'Hz',
  e_act_del: 'Wh',
  e_react_del: 'VARh',
};

/** Real-clock instant for "now minus `hours`" (offsets of the frozen demo clock, e.g. an offline meter). */
export const isoAgo = (hours: number, nowMs = Date.now()): string =>
  new Date(nowMs - hours * HR).toISOString();
