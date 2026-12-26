import { ReportModelSchema } from '@qtech-ems/contracts';
import { ReportError } from '../report.model';
import { ALARM_LIST_CAP, alarmStateText, alarmSummaryTemplate } from './alarm-summary';
import type { AlarmPage, AlarmRow, ReportDataPorts } from './report-scope';
import { NOW, never, params, snapshot, unusedPorts } from './scope.fixtures';

const at = (iso: string): Date => new Date(iso);
let seq = 0;
const alarm = (over: Partial<AlarmRow> = {}): AlarmRow => ({
  id: `a${String(++seq).padStart(4, '0')}`,
  deviceId: 'd2',
  priority: 'medium',
  state: 'cleared',
  startedAt: at('2026-12-02T10:00:00+05:00'),
  acknowledgedAt: at('2026-12-02T11:00:00+05:00'),
  shelvedUntil: null,
  suppressed: false,
  type: 'Voltage unbalance',
  message: 'Voltage unbalance on Press 1',
  ...over,
});

type Q = Parameters<ReportDataPorts['alarmPage']>[0];

/** A site of `n` metered places; meter `m1` took over from the retired meter `old` on 1 December. */
const replacedSite = (n: number): Partial<ReportDataPorts> => {
  const ids = Array.from({ length: n }, (_, i) => `m${i + 1}`);
  const devices = [
    ...ids.map((id) => ({ id, name: `Meter ${id}`, enabled: true })),
    { id: 'old', name: 'Old meter', enabled: false },
  ];
  const base = snapshot();
  return {
    hierarchy: () =>
      Promise.resolve({
        ...base,
        nodes: [
          base.nodes[0]!,
          ...ids.map((id) => ({
            ...base.nodes[3]!,
            id: `n-${id}`,
            name: `Meter ${id}`,
            deviceId: id,
          })),
        ],
        devices,
        retired: [],
        unassigned: [],
      }),
    places: () =>
      Promise.resolve([
        {
          oldDeviceId: 'old',
          newDeviceId: 'm1',
          oldEndAt: at('2026-12-01T12:00:00+05:00'),
          newStartAt: at('2026-12-01T12:00:00+05:00'),
        },
      ]),
  };
};

function makePorts(
  pages: AlarmRow[][],
  over: Partial<ReportDataPorts> = {},
): ReportDataPorts & { queries: Q[]; signals: AbortSignal[] } {
  const queries: Q[] = [];
  const signals: AbortSignal[] = [];
  return {
    ...unusedPorts(),
    now: () => NOW,
    hierarchy: () => Promise.resolve(snapshot()),
    alarmPage: (q, signal) => {
      queries.push(q);
      signals.push(signal);
      const i = q.after === null ? 0 : (q.after as number);
      // like the repository: only alarms that started in [from, to)
      const items = (pages[i] ?? []).filter((a) => {
        const t = a.startedAt.getTime();
        return t >= q.from.getTime() && t < q.to.getTime();
      });
      const out: AlarmPage = { items, next: i + 1 < pages.length ? i + 1 : null };
      return Promise.resolve(out);
    },
    ...over,
    queries,
    signals,
  };
}

const run = (
  ports: ReportDataPorts,
  p = params({ template: 'alarm_summary' }),
  signal = new AbortController().signal,
) => alarmSummaryTemplate.build(ports, p, signal, { id: 'u1', name: 'Ayesha' });

describe('alarmStateText', () => {
  const past = at('2026-12-08T00:00:00Z');
  const future = new Date(NOW + 3_600_000);
  const acked = at('2026-12-02T00:00:00Z');
  it.each([
    ['active', null, null, 'Active'],
    ['active', acked, null, 'Active (acked)'],
    ['cleared', null, null, 'Cleared'],
    ['cleared', acked, null, 'Cleared (acked)'],
    ['active', null, future, 'Active, shelved'],
    ['cleared', acked, future, 'Cleared (acked), shelved'],
    ['active', acked, past, 'Active (acked)'], // a shelf that already ended is not shown
  ] as const)(
    '%s, acknowledged %s, shelved until %s -> %s',
    (state, acknowledgedAt, shelvedUntil, text) => {
      expect(alarmStateText({ state, acknowledgedAt, shelvedUntil }, NOW)).toBe(text);
    },
  );
});

describe('Alarm Summary template', () => {
  const fixture = (): AlarmRow[][] => [
    [
      alarm({
        priority: 'high',
        state: 'active',
        acknowledgedAt: null,
        type: 'Demand above limit',
        deviceId: 'd1',
      }),
      alarm({ priority: 'high', state: 'active', startedAt: at('2026-12-03T09:00:00+05:00') }), // active, acked
      alarm({
        priority: 'medium',
        state: 'cleared',
        acknowledgedAt: null,
        type: 'Demand above limit',
        deviceId: 'd3',
      }),
      alarm({ priority: 'low', state: 'cleared' }),
      alarm({
        priority: 'medium',
        state: 'active',
        acknowledgedAt: null,
        shelvedUntil: new Date(NOW + 3_600_000),
      }),
      alarm({ priority: 'info', state: 'active', acknowledgedAt: null }), // info: never counted
      alarm({ priority: 'high', state: 'active', suppressed: true }), // suppressed: never counted
      alarm({ priority: 'high', deviceId: 'd5' }), // retired meter: never counted
      alarm({ priority: 'high', startedAt: at('2026-11-30T23:00:00+05:00') }), // started before the period
      alarm({ priority: 'high', startedAt: at('2026-12-04T00:00:00+05:00') }), // started after it
      alarm({
        priority: 'low',
        deviceId: '',
        type: 'Communication loss',
        state: 'active',
        acknowledgedAt: null,
      }), // site wide
    ],
  ];

  it('counts what was raised in the period, with info, suppressed, retired and out-of-period alarms left out', async () => {
    const m = await run(makePorts(fixture()));
    expect(ReportModelSchema.safeParse(m).success).toBe(true);
    expect(m.title).toBe('Alarm Summary');
    // raised: 2 high + 2 medium + 2 low = 6
    expect(m.kpis.map((k) => [k.label, k.value])).toEqual([
      ['Alarms raised', '6'],
      ['High priority', '2'],
      // AD-B3 "open": active (acked or not) not shelved: d1 high, d2 high, site-wide low = 3
      ['Still active', '3'],
      // unacknowledged and counted: d1 high, d3 medium (cleared, unacked), site-wide low = 3; the shelved one is out
      ['Unacknowledged', '3'],
      ['Most frequent', 'Voltage unbalance'],
    ]);
    expect(m.kpis[4]?.note).toBe('3 alarms');
  });

  it('has the mockup columns, newest first, with the meter name and the state text', async () => {
    const m = await run(makePorts(fixture()));
    expect(m.table.headers).toEqual(['Time', 'Meter', 'Type', 'Priority', 'Message', 'State']);
    expect(m.table.rows).toHaveLength(6);
    expect(m.table.rows[0]).toEqual([
      '03 Dec 2026 09:00',
      'Press 1',
      'Voltage unbalance',
      'High',
      'Voltage unbalance on Press 1',
      'Active (acked)',
    ]);
    const states = m.table.rows.map((r) => r[5]);
    expect(states).toEqual(
      expect.arrayContaining([
        'Active',
        'Active (acked)',
        'Cleared',
        'Cleared (acked)',
        'Active, shelved',
      ]),
    );
    expect(m.table.rows.find((r) => r[2] === 'Communication loss')?.[1]).toBe('Site');
    expect(m.table.rows.map((r) => r[3])).not.toContain('Info');
  });

  it('stacks High, Medium and Low per bucket and shows only buckets that have started', async () => {
    const m = await run(makePorts(fixture()));
    expect(m.chart).toMatchObject({
      kind: 'stackedBar',
      categories: ['01 Dec', '02 Dec', '03 Dec'],
      yName: 'Alarms',
    });
    if (m.chart.kind !== 'stackedBar') throw new Error('stacked bars expected');
    expect(m.chart.series.map((s) => [s.name, s.data])).toEqual([
      ['High', [0, 1, 1]],
      ['Medium', [0, 2, 0]],
      ['Low', [0, 2, 0]],
    ]);
  });

  it('caps the list at 300 rows with the note, while the KPIs count every alarm', async () => {
    const many = Array.from({ length: 305 }, () => alarm());
    const m = await run(makePorts([many]));
    expect(m.table.rows).toHaveLength(ALARM_LIST_CAP);
    expect(m.kpis[0]?.value).toBe('305');
    expect(m.notes).toContain('Showing the first 300 of 305 alarms.');
    const small = await run(makePorts([many.slice(0, 3)]));
    expect(small.notes.join(' ')).not.toMatch(/Showing the first/);
  });

  it('asks only for alarms started in the period, so one started before it and still active is left out', async () => {
    const ports = makePorts([
      [
        alarm({ priority: 'high', state: 'active', startedAt: at('2026-11-20T10:00:00+05:00') }), // before, still active
        alarm({ priority: 'high', state: 'active', startedAt: at('2026-12-02T10:00:00+05:00') }),
      ],
    ]);
    const m = await run(ports);
    expect(m.kpis.map((k) => [k.label, k.value]).slice(0, 3)).toEqual([
      ['Alarms raised', '1'],
      ['High priority', '1'],
      ['Still active', '1'],
    ]);
    expect(ports.queries[0]?.from.toISOString()).toBe('2026-11-30T19:00:00.000Z');
    expect(ports.queries[0]?.to.toISOString()).toBe('2026-12-03T19:00:00.000Z');
  });

  it('reads every page and passes the signal and the period to each query', async () => {
    const pages = [[alarm()], [alarm({ priority: 'high' })], [alarm({ priority: 'low' })]];
    const ports = makePorts(pages);
    const ctl = new AbortController();
    const m = await run(ports, params({ template: 'alarm_summary' }), ctl.signal);
    expect(m.kpis[0]?.value).toBe('3');
    expect(ports.queries.map((q) => q.after)).toEqual([null, 1, 2]);
    expect(ports.queries.every((q) => q.from.toISOString() === '2026-11-30T19:00:00.000Z')).toBe(
      true,
    );
    expect(ports.queries.every((q) => q.to.toISOString() === '2026-12-03T19:00:00.000Z')).toBe(
      true,
    );
    expect(ports.signals.every((s) => s === ctl.signal)).toBe(true);
    expect(ports.queries[0]?.deviceIds).toBeUndefined();
  });

  it('scopes to the meters below the sources, passes them to the query and drops retired ones', async () => {
    const ports = makePorts(fixture());
    const m = await run(
      ports,
      params({
        template: 'alarm_summary',
        sources: [
          { kind: 'node', id: 'a1' },
          { kind: 'node', id: 'a2' },
        ],
      }),
    );
    expect(ports.queries[0]?.deviceIds?.sort()).toEqual(['d2', 'd3', 'd4']);
    // d1 and the site-wide alarm are outside the selection; d5 is retired
    expect(m.kpis[0]?.value).toBe('4');
    // a sole retired meter shows its own alarms, with a note
    const sole = makePorts(fixture());
    const own = await run(
      sole,
      params({ template: 'alarm_summary', sources: [{ kind: 'device', id: 'd5' }] }),
    );
    expect(sole.queries[0]?.deviceIds).toEqual(['d5']);
    expect(own.kpis[0]?.value).toBe('1');
    expect(own.notes).toContain('Old pump is retired; showing its own data.');
    // a node with no active meter reads nothing
    const none = makePorts(fixture());
    const empty = await run(
      none,
      params({ template: 'alarm_summary', sources: [{ kind: 'node', id: 'nope' }] }),
    ).catch((e: unknown) => e);
    expect(empty).toBeInstanceOf(ReportError);
    expect(none.queries).toHaveLength(0);
  });

  it('reads as many pages as the period holds, with no page cap', async () => {
    const pages = Array.from({ length: 120 }, () => [alarm()]);
    const ports = makePorts(pages);
    const m = await run(ports);
    expect(m.kpis[0]?.value).toBe('120');
    expect(ports.queries).toHaveLength(120);
  });

  it('rejects promptly when the run is aborted, whichever query is pending', async () => {
    for (const hang of [{ hierarchy: () => never<never>() }, { alarmPage: () => never<never>() }]) {
      const ctl = new AbortController();
      const p = run(
        makePorts([[alarm()]], hang),
        params({ template: 'alarm_summary' }),
        ctl.signal,
      );
      setTimeout(() => ctl.abort(new ReportError('The report took too long.')), 5);
      await expect(p).rejects.toThrow('The report took too long.');
    }
  });
});

describe('Alarm Summary with a replaced meter (F-11)', () => {
  const chosen = (ids: string[]) =>
    params({ template: 'alarm_summary', sources: ids.map((id) => ({ kind: 'device', id })) });
  const rows = [
    alarm({ deviceId: 'old', startedAt: at('2026-12-01T10:00:00+05:00') }),
    alarm({ deviceId: 'm1' }),
  ];

  it('says an old meter chosen with its place is counted as part of it, not left out', async () => {
    const both = await run(makePorts([rows], replacedSite(2)), chosen(['old', 'm1']));
    expect(both.notes).toContain('Old meter is counted as part of its place.');
    expect(both.notes.join(' ')).not.toContain('left out');
    expect(both.table?.rows).toHaveLength(2);
    // without the place it is left out, as before
    const other = await run(makePorts([rows], replacedSite(2)), chosen(['old', 'm2']));
    expect(other.notes).toContain('1 retired meter in the selection was left out.');
  });

  it('counts the earlier meters of a place towards the limit of the query filter', async () => {
    const filtered = async (n: number) => {
      const ports = makePorts([rows], replacedSite(n));
      const model = await run(ports, chosen(Array.from({ length: n }, (_, i) => `m${i + 1}`)));
      expect(model.table?.rows).toHaveLength(2);
      return ports.queries[0]!.deviceIds?.length;
    };
    // the old meter of one place comes with the chosen meters
    expect(await filtered(499)).toBe(500);
    expect(await filtered(500)).toBeUndefined();
  });
});

describe('Alarm Summary with a retired meter (F-11, owner answer 81)', () => {
  /** `snapshot()` with its retired d5 (area a2, beside d4) retired on 2 December at 12:00. */
  const dated: Partial<ReportDataPorts> = {
    hierarchy: () => {
      const s = snapshot();
      const retiredAt = '2026-12-02T12:00:00+05:00';
      return Promise.resolve({ ...s, retired: s.retired.map((r) => ({ ...r, retiredAt })) });
    },
  };
  const rows = () =>
    ['11:59', '12:00', '13:00'].map((hhmm) =>
      alarm({ deviceId: 'd5', startedAt: at(`2026-12-02T${hhmm}:00+05:00`), message: hhmm }),
    );
  const built = async (ids: Array<['node' | 'device', string]>) => {
    const m = await run(
      makePorts([rows()], dated),
      params({ template: 'alarm_summary', sources: ids.map(([kind, id]) => ({ kind, id })) }),
    );
    return { times: (m.table?.rows ?? []).map((r) => r[4]), count: m.kpis[0]?.value, m };
  };

  it.each([
    ['the site', []],
    ['its area', [['node', 'a2']]],
    [
      'a choice of several',
      [
        ['device', 'd5'],
        ['device', 'd4'],
      ],
    ],
  ] as Array<[string, Array<['node' | 'device', string]>]>)(
    'counts in %s what it raised before its date, not on it or after',
    async (_name, ids) => {
      const r = await built(ids);
      expect([r.count, r.times]).toEqual(['1', ['11:59']]);
      expect(r.m.notes.join(' ')).not.toContain('left out');
    },
  );

  it('shows all its own alarms when it is asked for alone, as before', async () => {
    const r = await built([['device', 'd5']]);
    expect([r.count, r.times]).toEqual(['3', ['13:00', '12:00', '11:59']]);
    expect(r.m.notes).toContain('Old pump is retired; showing its own data.');
  });
});

describe('Alarm Summary with a meter replaced, used again elsewhere and then retired (F-11)', () => {
  const when = (hhmm: string) => `2026-12-02T${hhmm}:00+05:00`;
  /** d0 stood in area A until d1 took over at 06:00, then stood in area B and was retired at 16:00. */
  const moved: Partial<ReportDataPorts> = {
    hierarchy: () => {
      const s = snapshot();
      const [root, , areaA, meter, , areaB] = s.nodes;
      const d0 = { id: 'd0', name: 'Moved meter', enabled: false };
      return Promise.resolve({
        ...s,
        nodes: [
          root!,
          areaA!,
          { ...meter!, id: 'n-d1', parentId: areaA!.id, deviceId: 'd1' },
          areaB!,
          { ...meter!, id: 'n-d0', parentId: areaB!.id, deviceId: 'd0' },
        ],
        devices: [d0, { id: 'd1', name: 'Successor', enabled: true }],
        retired: [{ ...d0, nodeId: 'n-d0', retiredAt: when('16:00') }],
        unassigned: [],
      });
    },
    places: () =>
      Promise.resolve([
        {
          oldDeviceId: 'd0',
          newDeviceId: 'd1',
          oldEndAt: at(when('06:00')),
          newStartAt: at(when('06:00')),
        },
      ]),
  };
  const rows = () =>
    ['02:00', '08:00', '18:00'].map((hhmm) =>
      alarm({ deviceId: 'd0', startedAt: at(when(hhmm)), message: hhmm }),
    );
  const node = (id: string) => ({ kind: 'node' as const, id });
  const device = (id: string) => ({ kind: 'device' as const, id });

  it.each([
    ['the site', [], ['02:00', '08:00']],
    ['area A, where it stood first', [node('a1')], ['02:00']],
    ['area B, where it stood after', [node('a2')], ['08:00']],
    ['areas A and B', [node('a1'), node('a2')], ['02:00', '08:00']],
    ['both meters', [device('d0'), device('d1')], ['02:00', '08:00']],
  ])('counts for %s what it raised there before its date', async (_name, sources, times) => {
    const m = await run(makePorts([rows()], moved), params({ template: 'alarm_summary', sources }));
    expect((m.table?.rows ?? []).map((r) => r[4]).sort()).toEqual(times);
    expect(m.kpis[0]?.value).toBe(String(times.length));
    expect(m.notes.join(' ')).not.toContain('left out');
  });
});

describe('Alarm Summary with a replaced meter that kept its own node, dated by the change (F-11)', () => {
  const when = (day: number, hhmm: string) => `2026-12-0${day}T${hhmm}:00+05:00`;
  /** d4 took over from d5 on 2 December at 12:00; d5 is still on its node in area a2, beside d4. */
  const kept = (retiredAt: string): Partial<ReportDataPorts> => ({
    hierarchy: () => {
      const s = snapshot();
      return Promise.resolve({ ...s, retired: s.retired.map((r) => ({ ...r, retiredAt })) });
    },
    places: () =>
      Promise.resolve([
        {
          oldDeviceId: 'd5',
          newDeviceId: 'd4',
          oldEndAt: at(when(2, '12:00')),
          newStartAt: at(when(2, '12:00')),
        },
      ]),
  });
  const rows = () =>
    [
      ['d5', '08:00'],
      ['d2', '09:00'],
      ['d4', '14:00'],
    ].map(([deviceId, hhmm]) =>
      alarm({ deviceId, startedAt: at(when(2, hhmm!)), message: `${deviceId} ${hhmm}` }),
    );
  const device = (id: string) => ({ kind: 'device' as const, id });
  const part = 'Old pump is counted as part of its place.';

  describe.each([
    ['on the change', when(2, '12:00')],
    ['a day before it', when(1, '12:00')],
  ])('dated %s', (_date, retiredAt) => {
    it.each([
      [
        'it and another meter',
        [device('d5'), device('d2')],
        ['d2 09:00'],
        '1 retired meter in the selection was left out.',
      ],
      ['it and its successor', [device('d5'), device('d4')], ['d4 14:00', 'd5 08:00'], part],
      ['their area', [{ kind: 'node' as const, id: 'a2' }], ['d4 14:00', 'd5 08:00'], part],
    ])('still names it for %s', async (_name, sources, listed, sentence) => {
      const m = await run(
        makePorts([rows()], kept(retiredAt)),
        params({ template: 'alarm_summary', sources }),
      );
      expect((m.table?.rows ?? []).map((r) => r[4]).sort()).toEqual(listed);
      expect(m.notes).toContain(sentence);
    });
  });
});

describe('Alarm Summary with a retirement date between the two meters of a change (F-11)', () => {
  const when = (hhmm: string) => `2026-12-02T${hhmm}:00+05:00`;

  it('counts the old meter up to its date, which is after its own end', async () => {
    // d5 ended at 06:00, was retired at 09:00 and d4 started at 12:00; d5 is still on its own node
    const s = snapshot();
    const gap: Partial<ReportDataPorts> = {
      hierarchy: () =>
        Promise.resolve({
          ...s,
          retired: s.retired.map((r) => ({ ...r, retiredAt: when('09:00') })),
        }),
      places: () =>
        Promise.resolve([
          {
            oldDeviceId: 'd5',
            newDeviceId: 'd4',
            oldEndAt: at(when('06:00')),
            newStartAt: at(when('12:00')),
          },
        ]),
    };
    const rows = ['05:00', '08:00', '10:00'].map((hhmm) =>
      alarm({ deviceId: 'd5', startedAt: at(when(hhmm)), message: hhmm }),
    );
    const m = await run(makePorts([rows], gap));
    expect((m.table?.rows ?? []).map((r) => r[4]).sort()).toEqual(['05:00', '08:00']);
  });
});

describe('Alarm Summary of a period that ends before a change of meter (F-11)', () => {
  const when = (day: number, hhmm: string) => `2026-12-0${day}T${hhmm}:00+05:00`;
  /** d5 kept its node and is dated after its change to d4; the report is of 1 to 3 December. */
  const later = (changed: string): Partial<ReportDataPorts> => ({
    hierarchy: () => {
      const s = snapshot();
      const retiredAt = when(6, '12:00');
      return Promise.resolve({ ...s, retired: s.retired.map((r) => ({ ...r, retiredAt })) });
    },
    places: () =>
      Promise.resolve([
        { oldDeviceId: 'd5', newDeviceId: 'd4', oldEndAt: at(changed), newStartAt: at(changed) },
      ]),
  });
  const rows = () =>
    ['d5', 'd2'].map((deviceId) =>
      alarm({ deviceId, startedAt: at(when(2, '08:00')), message: deviceId }),
    );

  describe.each([
    ['after the period', when(5, '12:00')],
    ['exactly at its end', when(4, '00:00')],
  ])('the change %s', (_when, changed) => {
    it.each([
      [
        'its area',
        [{ kind: 'node' as const, id: 'a2' }],
        ['d5'],
        'Old pump is counted as part of its place.',
      ],
      [
        'it and another meter',
        [
          { kind: 'device' as const, id: 'd5' },
          { kind: 'device' as const, id: 'd2' },
        ],
        ['d2'],
        '1 retired meter in the selection was left out.',
      ],
    ])('names the old meter for %s', async (_name, sources, listed, sentence) => {
      const m = await run(
        makePorts([rows()], later(changed)),
        params({ template: 'alarm_summary', sources }),
      );
      expect((m.table?.rows ?? []).map((r) => r[4])).toEqual(listed);
      expect(m.notes).toContain(sentence);
    });
  });
});
