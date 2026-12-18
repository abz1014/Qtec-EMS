import { describe, expect, it } from 'vitest';
import { TrendDocSchema, type TrendDoc } from '@qtech-ems/contracts';
import { testHierarchy } from '@/shared/hierarchy/fixtures';
import { trendRange } from '../model';
import { batchNotes, mixesKwh, planBatch, resolveDoc, savedRange, siteIso } from './api';

const NOW = Date.parse('2026-12-03T21:16:29+05:00');
const doc = (over: Record<string, unknown>): TrendDoc =>
  TrendDocSchema.parse({ schemaVersion: 1, ...over });

describe('siteIso', () => {
  it('writes the +05:00 site offset and keeps milliseconds', () => {
    expect(siteIso(Date.parse('2026-12-03T00:00:00.007+05:00'))).toBe(
      '2026-12-03T00:00:00.007+05:00',
    );
    expect(siteIso(Date.UTC(2026, 11, 3, 0, 0))).toBe('2026-12-03T05:00:00.000+05:00');
  });
});

describe('savedRange', () => {
  it('builder periods use trendRange; a window uses the stored one', () => {
    expect(savedRange('today', NOW, null)).toEqual(trendRange('today', NOW));
    const w = { from: 1, to: 2 };
    expect(savedRange('window', NOW, w)).toMatchObject(w);
  });
  it('other presets run from the period start and never past the next full hour', () => {
    const r = savedRange('this_week', NOW, null);
    expect(r.to).toBe(Date.parse('2026-12-03T22:00:00+05:00'));
    expect(r.from).toBe(Date.parse('2026-11-30T00:00:00+05:00'));
    expect(r.live).toBe(true);
    const past = savedRange('last_month', NOW, null);
    expect(past.live).toBe(false);
    expect(past.to).toBe(Date.parse('2026-12-01T00:00:00+05:00'));
  });
});

describe('resolveDoc (kWh path, client side)', () => {
  const h = testHierarchy();
  const dev = (id: string, label?: string) => ({
    source: { kind: 'device' as const, id },
    tagKey: 'e_act_del',
    ...(label ? { label } : {}),
  });
  const node = (id: string) => ({ source: { kind: 'node' as const, id }, tagKey: 'e_act_del' });

  it('reads a device, an unassigned device and a node through its total meter', () => {
    const r = resolveDoc(doc({ series: [dev('d1'), dev('dx'), node('s'), node('b')] }), h);
    expect(r.series.map((s) => [s.index, s.deviceId, s.name])).toEqual([
      [0, 'd1', 'Meter One'],
      [1, 'dx', 'Spare Meter'],
      [2, 'd-main', 'Plant'],
      // ancestor wins: Beta is its total meter, never the total plus Beta One
      [3, 'd4', 'Beta'],
    ]);
    expect(r.dropped).toEqual([]);
  });

  it('never adds an ancestor and its descendant: each series is one meter', () => {
    const r = resolveDoc(doc({ series: [node('b'), dev('d5')] }), h);
    expect(r.series.map((s) => s.deviceId)).toEqual(['d4', 'd5']);
  });

  it('drops a retired device and a retired meter node with the retired note, never reading them', () => {
    const r = resolveDoc(doc({ series: [dev('d3'), node('m3'), dev('d1')] }), h);
    expect(r.series.map((s) => s.deviceId)).toEqual(['d1']);
    expect(r.dropped).toEqual([
      'Old Meter: retired meter, not shown.',
      'Old Meter: retired meter, not shown.',
    ]);
  });

  it('drops a removed device, a removed node and a node with no total meter', () => {
    const r = resolveDoc(doc({ series: [dev('ghost'), node('gone'), node('a')] }), h);
    expect(r.series).toEqual([]);
    expect(r.dropped[0]).toMatch(/no longer exists/);
    expect(r.dropped[1]).toMatch(/no longer exists/);
    expect(r.dropped[2]).toMatch(/Alpha: no total meter/);
  });

  it('says so when the total meter exists but is retired', () => {
    const hh = testHierarchy();
    hh.retired.push({ id: 'd4', name: 'Beta Total', enabled: false, nodeId: 'bt' });
    const r = resolveDoc(doc({ series: [node('b')] }), hh);
    expect(r.series).toEqual([]);
    expect(r.dropped).toEqual(['Beta: its total meter is retired, so it is not shown.']);
  });

  it('uses the stored label as the name', () => {
    expect(resolveDoc(doc({ series: [dev('d1', 'Line 1')] }), h).series[0]!.name).toBe('Line 1');
  });
});

describe('planBatch (one resolver: the server reads node sources)', () => {
  const h = testHierarchy();
  const dev = (id: string) => ({ source: { kind: 'device' as const, id }, tagKey: 'p_total' });
  const node = (id: string, axis = 'left') => ({
    source: { kind: 'node' as const, id },
    tagKey: 'p_total',
    axis,
  });

  it('sends a node as node:<id>:<tag>:<axis> and a device as dev:...', () => {
    const r = planBatch(doc({ series: [node('b', 'right'), dev('d1'), dev('dx')] }), h);
    expect(r.series.map((s) => s.param)).toEqual([
      'node:b:p_total:right',
      'dev:d1:p_total:left',
      'dev:dx:p_total:left',
    ]);
    expect(r.dropped).toEqual([]);
  });

  it('drops a retired device and a retired meter node (not drawn, with a note), and removed ones', () => {
    const r = planBatch(
      doc({ series: [dev('d3'), node('m3'), dev('ghost'), node('gone'), node('a')] }),
      h,
    );
    expect(r.series.map((s) => s.param)).toEqual(['node:a:p_total:left']);
    expect(r.dropped).toEqual([
      'Old Meter: retired meter, not shown.',
      'Old Meter: retired meter, not shown.',
      'ghost: this meter no longer exists.',
      'gone: this node no longer exists.',
    ]);
  });

  it('notes the series the server could not read, and says when the total meter is retired', () => {
    const hh = testHierarchy();
    hh.retired.push({ id: 'd4', name: 'Beta Total', enabled: false, nodeId: 'bt' });
    const d = doc({ series: [node('a'), node('b'), dev('d1')] });
    const plan = planBatch(d, hh).series;
    expect(batchNotes(plan, d, ['no_total_meter', 'no_total_meter', 'not_found'], hh)).toEqual([
      'Alpha: no total meter, so it cannot be drawn as one line.',
      'Beta: its total meter is retired, so it is not shown.',
      'Meter One: not found.',
    ]);
    expect(batchNotes(plan, d, [null, null, null], hh)).toEqual([]);
  });
});

describe('mixesKwh', () => {
  it('is true only for a doc that mixes the energy counter with other tags', () => {
    const s = (tagKey: string) => ({ source: { kind: 'device', id: 'd1' }, tagKey });
    expect(mixesKwh(doc({ series: [s('e_act_del'), s('p_total')] }))).toBe(true);
    expect(mixesKwh(doc({ series: [s('e_act_del')] }))).toBe(false);
    expect(mixesKwh(doc({ series: [s('p_total')] }))).toBe(false);
  });
});
