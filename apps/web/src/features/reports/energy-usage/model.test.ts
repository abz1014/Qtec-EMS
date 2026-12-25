import { describe, expect, it } from 'vitest';
import { EnergyUsageReportDocSchema, type NodeEnergy } from '@qtech-ems/contracts';
import { mockHandlers } from '@/shared/api/mock/handlers';
import { mockHierarchy } from '@/shared/api/mock/handlers/hierarchy';
import { resolveSources } from '@/shared/hierarchy';
import { presetRange, toSiteIso } from '@/features/energy/model';
import {
  REPORT_PRESETS,
  buildEnergyUsageReport,
  carbonFactor,
  carbonOf,
  periodText,
  reportCsv,
} from './model';

const AVG = { unit: 'day' as const, dataUnits: 7, periodUnits: 7, estimatedMinutes: 0 };
const ask = async (search: string): Promise<NodeEnergy> => {
  const path = '/energy/nodes';
  const url = new URL(`http://x/api/v1${path}${search}`);
  for (const h of mockHandlers) {
    const r = h({ path, url, method: 'GET', headers: new Headers() });
    if (r) return r.json();
  }
  throw new Error('no handler');
};

describe('report presets', () => {
  it('names Today to Last month plus Custom (the label stored in a report document)', () => {
    expect(REPORT_PRESETS.map((p) => p.key)).toEqual([
      'today',
      'yesterday',
      '7d',
      'month',
      '30d',
      'last_month',
      'custom',
    ]);
  });
});

describe('periodText', () => {
  const text = (from: string, to: string) =>
    periodText({ period: { from, to } } as Parameters<typeof periodText>[0]);

  it('shows the hours of a run cut on the production day', () => {
    expect(text('2026-12-23T06:00:00+05:00', '2026-12-24T06:00:00+05:00')).toBe(
      'Wed 23 Dec 2026, 06:00 to Thu 24 Dec 2026, 06:00',
    );
    expect(text('2026-11-01T06:00:00+05:00', '2026-12-01T06:00:00+05:00')).toBe(
      'Sun 1 Nov 2026, 06:00 to Tue 1 Dec 2026, 06:00',
    );
    // today so far: starts at the day start, ends now
    expect(text('2026-12-24T06:00:00+05:00', '2026-12-24T14:30:00+05:00')).toBe(
      'Thu 24 Dec 2026, 06:00 to Thu 24 Dec 2026, 14:30',
    );
  });

  it('keeps dates only for a run that starts at midnight', () => {
    expect(text('2026-11-01T00:00:00+05:00', '2026-12-01T00:00:00+05:00')).toBe(
      'Sun 1 Nov 2026 to Mon 30 Nov 2026',
    );
    expect(text('2026-12-23T00:00:00+05:00', '2026-12-24T00:00:00+05:00')).toBe('Wed 23 Dec 2026');
    expect(text('2026-12-18T00:00:00+05:00', '2026-12-24T14:30:00+05:00')).toBe(
      'Fri 18 Dec 2026 to Thu 24 Dec 2026',
    );
  });
});

describe('Energy usage report', () => {
  const h = mockHierarchy();
  const range = presetRange('7d', Date.now())!;
  const run = async () => {
    const data = await ask(
      `?tagKey=e_act_del&grain=day&from=${encodeURIComponent(toSiteIso(range.from))}&to=${encodeURIComponent(toSiteIso(range.to))}`,
    );
    const ids = ['main', 'prod', 'air', 'util'];
    const sources = resolveSources(ids, h);
    return {
      data,
      sources,
      doc: buildEnergyUsageReport({
        data,
        sources,
        siteId: 'site1',
        siteName: 'Demo Plant',
        generatedBy: 'Tester',
        now: Date.now(),
        preset: '7d',
        range,
        rollup: 'day',
        average: AVG,
        includeQuality: true,
      }),
    };
  };

  it('every source total equals the energy service total for that node', async () => {
    const { data, doc } = await run();
    expect(EnergyUsageReportDocSchema.safeParse(doc).success).toBe(true);
    for (const s of doc.sources) {
      const node = data.nodes.find((n) => n.nodeId === s.id)!;
      expect(node.total).not.toBeNull();
      expect(s.total).toBeCloseTo(node.total as number, 3);
    }
    const inc = doc.sources.find((s) => s.id === 'main')!;
    const plant = data.nodes.find((n) => n.nodeId === 'main')!;
    expect(inc.total).toBe(Math.round((plant.total as number) * 1000) / 1000);
  });

  it('per-day cells add up to the source total (nothing re-counted)', async () => {
    const { doc } = await run();
    doc.sources.forEach((s, k) => {
      const sum = doc.buckets.reduce((a, b) => a + (b.values[k] ?? 0), 0);
      expect(sum).toBeCloseTo(s.total as number, 1);
    });
  });

  it('CSV has a header block, the table, a totals row and the quality notes', async () => {
    const { doc } = await run();
    const csv = reportCsv(doc);
    expect(csv).toContain('Site,Demo Plant');
    expect(csv).toContain('Time zone,Asia/Karachi');
    expect(csv).toContain('period_start,Main Incomer (kWh)');
    const totalLine = csv.split('\r\n').find((l) => l.startsWith('Total over the period'))!;
    expect(totalLine).toContain((doc.sources[0]!.total as number).toFixed(3));
    expect(csv).toContain('Data quality notes');
  });

  it('carbon column and CSV row appear only when a factor is set, and equal total x factor', async () => {
    const { data, sources } = await run();
    const base = {
      data,
      sources,
      siteId: 'site1',
      siteName: 'S',
      generatedBy: 'T',
      now: Date.now(),
      preset: '7d' as const,
      range,
      rollup: 'day' as const,
      average: AVG,
      includeQuality: false,
    };
    const none = buildEnergyUsageReport(base);
    expect(carbonFactor(none)).toBeNull();
    expect(reportCsv(none)).not.toContain('Carbon');
    const doc = buildEnergyUsageReport({ ...base, emissionFactorKgPerKwh: 0.45 });
    expect(EnergyUsageReportDocSchema.safeParse(doc).success).toBe(true);
    expect(carbonFactor(doc)).toBe(0.45);
    const csv = reportCsv(doc);
    expect(csv).toContain('Emission factor (kgCO2e per kWh),0.45');
    const line = csv.split('\r\n').find((l) => l.startsWith('Carbon over the period'))!;
    expect(line).toContain(((doc.sources[0]!.total as number) * 0.45).toFixed(3));
    expect(carbonOf(null, 0.45)).toBeNull();
  });

  it('notes are empty when not requested', async () => {
    const { data, sources } = await run();
    const doc = buildEnergyUsageReport({
      data,
      sources,
      siteId: 'site1',
      siteName: 'S',
      generatedBy: 'T',
      now: Date.now(),
      preset: '7d',
      range,
      rollup: 'day',
      average: AVG,
      includeQuality: false,
    });
    expect(doc.notes).toEqual([]);
    expect(reportCsv(doc)).not.toContain('Data quality notes');
  });
});

describe('Energy usage report: retired meters (owner decision 2026-12-04)', () => {
  // util-m1 (mtr-12) is treated as retired; the numbers come from the same mock energy service
  const base = mockHierarchy();
  const h = {
    ...base,
    retired: [{ id: 'mtr-12', name: 'HVAC Plant', enabled: false, nodeId: 'util-m1' }],
  };
  const range = presetRange('7d', Date.now())!;
  const build = async (ids: string[]) => {
    const data = await ask(
      `?tagKey=e_act_del&grain=day&from=${encodeURIComponent(toSiteIso(range.from))}&to=${encodeURIComponent(toSiteIso(range.to))}`,
    );
    const sources = resolveSources(ids, h);
    const doc = buildEnergyUsageReport({
      data,
      sources,
      siteId: 'site1',
      siteName: 'S',
      generatedBy: 'T',
      now: Date.now(),
      preset: '7d',
      range,
      rollup: 'day',
      average: AVG,
      includeQuality: true,
    });
    return { data, doc };
  };

  it('a single retired meter shows its own history, labelled retired', async () => {
    const { data, doc } = await build(['util-m1']);
    const own = data.devices.find((d) => d.deviceId === 'mtr-12')!.total as number;
    expect(own).toBeGreaterThan(0);
    expect(doc.sources[0]).toMatchObject({ id: 'util-m1', mode: 'device', meterCount: 1 });
    expect(doc.sources[0]!.total).toBeCloseTo(own, 3);
    expect(doc.notes.join(' ')).toContain('retired meter, showing its own history');
  });

  it('inside a multi selection it is excluded and the reason is the retired one', async () => {
    const { doc } = await build(['main', 'util-m1']);
    expect(doc.sources[1]).toMatchObject({ id: 'util-m1', mode: 'empty', meterCount: 0 });
    expect(doc.sources[1]!.total).toBeNull();
    expect(doc.sources[1]!.complete).toBe(false);
    // No grand total exists; every bucket value for the excluded source is empty.
    expect(doc.buckets.every((b) => b.values[1] === null)).toBe(true);
    expect(doc.notes.join(' ')).toContain('Retired meter: not counted in totals');
    expect(doc.notes.join(' ')).not.toMatch(/no meters below it/);
  });
});

describe('Energy usage report: partial totals (F-10)', () => {
  it('names the missing meters in the quality notes', async () => {
    const h = mockHierarchy();
    const range = reportRange('7d', Date.now())!;
    const data = await ask(
      `?tagKey=e_act_del&grain=day&from=${encodeURIComponent(toSiteIso(range.from))}&to=${encodeURIComponent(toSiteIso(range.to))}`,
    );
    const doc = buildEnergyUsageReport({
      data: {
        ...data,
        nodes: data.nodes.map((n) => ({
          ...n,
          coverage: {
            expected: 2,
            withData: 1,
            missing: [{ id: 'b', name: 'B', reason: 'communication_lost' as const }],
          },
        })),
      },
      sources: resolveSources(['prod'], h),
      siteId: 'site1',
      siteName: 'Demo Plant',
      generatedBy: 'Tester',
      now: Date.now(),
      preset: '7d',
      range,
      rollup: 'day',
      average: AVG,
      includeQuality: true,
    });
    expect(doc.notes).toContain('The totals are partial: data from 1 of 2 meters (B: comm lost).');
  });
});
