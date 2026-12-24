import { ReportModelSchema } from '@qtech-ems/contracts';
import { alarmSummaryTemplate } from './alarm-summary';
import { co2Template } from './co2';
import { createReportRegistry } from './registry';
import { ReportError } from '../report.model';
import { dataHealthTemplate } from './data-health';
import type { ReportDataPorts } from './report-scope';
import { NOW, never, params, snapshot, unusedPorts } from './scope.fixtures';

function makePorts(over: Partial<ReportDataPorts> = {}): ReportDataPorts & {
  availabilityCalls: { from: Date; to: Date; siteId: string; signal: AbortSignal }[];
} {
  const availabilityCalls: { from: Date; to: Date; siteId: string; signal: AbortSignal }[] = [];
  return {
    ...unusedPorts(),
    now: () => NOW,
    hierarchy: () => Promise.resolve(snapshot()),
    availability: (q, signal) => {
      availabilityCalls.push({ ...q, signal });
      // d6 (Spare) has no analog tags: it is absent. d5 (retired) has data but must never be listed.
      return Promise.resolve([
        { id: 'd1', pct: 99.5, lastGood: '2026-12-09T04:59:00Z' },
        { id: 'd2', pct: 80, lastGood: '2026-12-09T04:00:00Z' },
        { id: 'd3', pct: 95, lastGood: null },
        { id: 'd4', pct: 60.25, lastGood: '2026-12-08T20:00:00Z' },
        { id: 'd5', pct: 10, lastGood: null },
      ]);
    },
    liveStatus: () =>
      Promise.resolve([
        { id: 'd1', gateway: 'gw-1', online: true, lastSeen: '2026-12-09T04:59:00Z' },
        { id: 'd2', gateway: 'gw-1', online: true, lastSeen: '2026-12-09T04:58:00Z' },
        { id: 'd3', gateway: 'gw-2', online: false, lastSeen: '2026-12-08T10:00:00Z' },
        { id: 'd4', gateway: 'gw-2', online: true, lastSeen: null },
        { id: 'd6', gateway: null, online: false, lastSeen: null },
      ]),
    ...over,
    availabilityCalls,
  };
}

const run = (ports: ReportDataPorts, p = params(), signal = new AbortController().signal) =>
  dataHealthTemplate.build(ports, p, signal, { id: 'u1', name: 'Ayesha' });

describe('Data Health template', () => {
  it('builds the model for an empty selection: every active meter, never a retired one', async () => {
    const m = await run(makePorts());
    expect(ReportModelSchema.safeParse(m).success).toBe(true);
    expect(m.title).toBe('Data Health');
    expect(m.generatedBy).toBe('Ayesha');
    expect(m.meta.sourcesText).toBe('All active meters');
    expect(m.meta.periodText).toBe('01 Dec 2026 to 03 Dec 2026 (Pakistan Time)');
    expect(m.table.headers).toEqual([
      'Meter',
      'Area',
      'Gateway',
      'Status',
      'Last seen',
      'Availability (%)',
    ]);
    const names = m.table.rows.map((r) => r[0]);
    expect(names).toEqual(['Chiller', 'Main incomer', 'Press 1', 'Press 2', 'Spare']);
    expect(names).not.toContain('Old pump');
    expect(m.table.rows[0]).toEqual(['Chiller', 'Utilities', 'gw-2', 'Online', 'Now', 60.25]);
    expect(m.table.rows[1]?.[1]).toBe('Demo site');
    expect(m.table.rows[2]).toEqual(['Press 1', 'Production', 'gw-1', 'Online', 'Now', 80]);
    // no availability figure: a dash (null), never 0
    expect(m.table.rows[4]).toEqual(['Spare', null, null, 'Offline', null, null]);
  });

  it('has the four KPIs, the retired count and the average over meters that have a figure', async () => {
    const m = await run(makePorts());
    expect(m.kpis).toEqual([
      { label: 'Meters in scope', value: '5', unit: '', note: '1 retired excluded' },
      { label: 'Online now', value: '3', unit: 'of 5' },
      { label: 'Offline now', value: '2', unit: '' },
      { label: 'Average availability', value: '83.7', unit: '%' },
    ]);
  });

  it('draws the horizontal bars worst first and leaves out a meter with no availability', async () => {
    const m = await run(makePorts());
    expect(m.chart).toEqual({
      kind: 'hbar',
      categories: ['Chiller', 'Press 1', 'Press 2', 'Main incomer'],
      values: [60.3, 80, 95, 99.5],
      unit: '%',
    });
    expect(m.notes.join(' ')).toMatch(/1 meter has no availability figure/);
  });

  it('shows dashes, not 0, when no meter has availability', async () => {
    const m = await run(makePorts({ availability: () => Promise.resolve([]) }));
    expect(m.kpis[3]).toEqual({ label: 'Average availability', value: '—', unit: '' });
    expect(m.chart).toMatchObject({ kind: 'hbar', categories: [], values: [] });
    expect(m.table.rows.every((r) => r[5] === null)).toBe(true);
  });

  it('lists the meters below a node once, also when an ancestor and a descendant are both picked', async () => {
    const m = await run(
      makePorts(),
      params({
        sources: [
          { kind: 'node', id: 'a1' },
          { kind: 'device', id: 'd2' },
        ],
      }),
    );
    expect(m.table.rows.map((r) => r[0])).toEqual(['Press 1', 'Press 2']);
    expect(m.meta.sourcesText).toBe('Production, Press 1');
    expect(m.kpis[0]?.value).toBe('2');
  });

  it('never lists a retired meter in a selection, but shows a sole retired meter with a note', async () => {
    const m = await run(makePorts(), params({ sources: [{ kind: 'device', id: 'd5' }] }));
    expect(m.table.rows.map((r) => r[0])).toEqual(['Old pump']);
    expect(m.notes).toContain('Old pump is retired; showing its own data.');
    expect(m.kpis[0]).toMatchObject({ value: '1', note: '0 retired excluded' });
    const mixed = await run(
      makePorts(),
      params({
        sources: [
          { kind: 'node', id: 'a2' },
          { kind: 'device', id: 'd5' },
        ],
      }),
    );
    expect(mixed.table.rows.map((r) => r[0])).toEqual(['Chiller']);
    expect(mixed.notes).toContain('1 retired meter in the selection was left out.');
  });

  it('shows a meter with no live status as unknown, not offline, and says so', async () => {
    const m = await run(
      makePorts({
        liveStatus: () =>
          Promise.resolve([{ id: 'd1', gateway: 'gw-1', online: true, lastSeen: null }]),
      }),
      params({ sources: [{ kind: 'node', id: 'a1' }] }),
    );
    expect(m.table.rows[0]).toEqual(['Press 1', 'Production', null, null, null, 80]);
    expect(m.kpis[1]).toMatchObject({ value: '0', unit: 'of 2' });
    expect(m.kpis[2]).toMatchObject({ value: '0' });
    expect(m.notes).toContain('2 meters have no live status and are shown as unknown.');
  });

  it('measures availability up to now for a period that is still running, and passes the signal', async () => {
    const ports = makePorts();
    const ctl = new AbortController();
    await run(ports, params({ period: 'today', from: undefined, to: undefined }), ctl.signal);
    const call = ports.availabilityCalls[0]!;
    expect(call.siteId).toBe('site1');
    expect(call.from.toISOString()).toBe('2026-12-08T19:00:00.000Z');
    expect(call.to.getTime()).toBe(NOW);
    expect(call.signal).toBe(ctl.signal);
  });

  it('fails with a readable error for a node that no longer exists', async () => {
    await expect(
      run(makePorts(), params({ sources: [{ kind: 'node', id: 'gone' }] })),
    ).rejects.toBeInstanceOf(ReportError);
  });

  it('rejects promptly when the run is aborted, whichever query is pending', async () => {
    for (const hang of [
      { hierarchy: () => never<never>() },
      { availability: () => never<never>() },
      { liveStatus: () => never<never>() },
    ]) {
      const ctl = new AbortController();
      const p = run(makePorts(hang), params(), ctl.signal);
      setTimeout(() => ctl.abort(new ReportError('The report took too long.')), 5);
      await expect(p).rejects.toThrow('The report took too long.');
    }
    const ctl = new AbortController();
    ctl.abort();
    await expect(run(makePorts(), params(), ctl.signal)).rejects.toBeInstanceOf(ReportError);
  });
});

describe('templates 4-6 in the registry', () => {
  it('plug into createReportRegistry in place of the stubs', () => {
    const reg = createReportRegistry([dataHealthTemplate, alarmSummaryTemplate, co2Template]);
    expect(reg.data_health).toBe(dataHealthTemplate);
    expect(reg.alarm_summary).toBe(alarmSummaryTemplate);
    expect(reg.co2).toBe(co2Template);
    expect(reg.energy_usage.label).toBe('Energy Usage');
  });
});
