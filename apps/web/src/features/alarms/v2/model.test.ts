import { describe, expect, it } from 'vitest';
import { countAlarmsAd3, isCountedAd3 } from '@/shared/alarms';
import { alarm } from './testData';
import {
  ackProblem,
  alarmMessage,
  areaOf,
  buildListQuery,
  canShelveAlarm,
  csvRows,
  dailyCounts,
  DEFAULT_TOOLBAR,
  fmtDateTime,
  fmtDuration,
  fmtOccurrences,
  fmtShelfLeft,
  isShelved,
  fmtValueVsLimit,
  groupByPriority,
  ALL_AVAILABLE_FROM,
  historyFrom,
  listRefetchInterval,
  ALARMS_PAGES,
  pageFromPath,
  trendWindowHref,
} from './model';

const NOW = Date.parse('2026-12-03T16:16:29.000Z'); // 21:16 PKT

describe('pages', () => {
  it('maps paths to pages, with the plan path as an alias', () => {
    expect(pageFromPath('/alarms/active').id).toBe('active');
    expect(pageFromPath('/alarms/unacked').id).toBe('unacked');
    expect(pageFromPath('/alarms/unacknowledged').id).toBe('unacked');
    expect(pageFromPath('/alarms/priority').id).toBe('priority');
    expect(pageFromPath('/alarms/events').id).toBe('events');
    expect(pageFromPath('/alarms').id).toBe('active');
  });
  it('queries the API view each page needs', () => {
    const q = (id: string) =>
      buildListQuery(
        ALARMS_PAGES.find((p) => p.id === id)!,
        DEFAULT_TOOLBAR,
        NOW,
      );
    expect(q('active').view).toBe('active');
    expect(q('unacked').view).toBe('unacked');
    expect(q('history').view).toBe('recent');
    expect(q('active').from).toBeUndefined();
    expect(
      buildListQuery(
        ALARMS_PAGES.find((p) => p.id === 'priority')!,
        { ...DEFAULT_TOOLBAR, pageSize: 10 },
        NOW,
      ).limit,
    ).toBe(100);
    expect(q('priority').from).toBe(new Date(NOW - 30 * 86_400_000).toISOString());
  });
});

describe('list query', () => {
  const hist = ALARMS_PAGES.find((p) => p.id === 'history')!;
  it('carries the toolbar filters', () => {
    const q = buildListQuery(
      hist,
      {
        ...DEFAULT_TOOLBAR,
        priority: ['high', 'low'],
        kind: 'comm_loss',
        category: 'system_health',
        q: ' fan ',
        deviceIds: ['a', 'b'],
        pageSize: 25,
      },
      NOW,
      'c1',
    );
    expect(q).toMatchObject({
      priority: 'high,low',
      kind: 'comm_loss',
      category: 'system_health',
      q: 'fan',
      deviceId: 'a,b',
      limit: 25,
      cursor: 'c1',
    });
  });
  it('history periods: rolling ones count back from now, "All" has no start', () => {
    expect(historyFrom('last_24h', NOW)).toBe(NOW - 86_400_000);
    expect(historyFrom('last_7d', NOW)).toBe(NOW - 7 * 86_400_000);
    expect(historyFrom('all', NOW)).toBeNull();
  });
  it('"All available" sends an explicit early from (the API recent view defaults to 24 h without one)', () => {
    const all = buildListQuery(hist, { ...DEFAULT_TOOLBAR, period: 'all' }, NOW);
    expect(all.from).toBe(ALL_AVAILABLE_FROM);
    expect(Date.parse(String(all.from))).toBeLessThan(Date.parse('2000-01-01'));
    expect(all.view).toBe('recent');
    expect(buildListQuery(hist, { ...DEFAULT_TOOLBAR, period: 'last_24h' }, NOW).from).toBe(
      new Date(NOW - 86_400_000).toISOString(),
    );
  });
  it('This week starts on Monday 00:00 PKT', () => {
    // Thu 03 Dec 2026 21:16 PKT -> Mon 30 Nov 2026 00:00 PKT = 29 Nov 19:00 UTC
    expect(historyFrom('this_week', NOW)).toBe(Date.parse('2026-11-29T19:00:00.000Z'));
    expect(historyFrom('this_month', NOW)).toBe(Date.parse('2026-11-30T19:00:00.000Z'));
  });
});

describe('cell text (mockup formats)', () => {
  it('shows site time, not the machine time zone', () => {
    expect(fmtDateTime(Date.parse('2026-12-03T08:36:00Z'))).toBe('03 Dec 2026 13:36');
  });
  it('durations', () => {
    const a = alarm({ id: '1' });
    expect(fmtDuration(a, Date.parse('2026-12-03T16:16:29Z'))).toBe('ongoing 7.7 h');
    expect(
      fmtDuration(
        alarm({ id: '2', state: 'cleared', clearedAt: '2026-12-03T08:36:45Z', durationS: 45 }),
        NOW,
      ),
    ).toBe('45 s');
    expect(
      fmtDuration(
        alarm({
          id: '3',
          state: 'cleared',
          startedAt: '2026-12-03T08:00:00Z',
          clearedAt: '2026-12-03T08:20:00Z',
        }),
        NOW,
      ),
    ).toBe('20 min');
    expect(
      fmtDuration(alarm({ id: '4', state: 'active', startedAt: '2026-12-03T16:16:00Z' }), NOW),
    ).toBe('ongoing 29 s');
  });
  it('value vs limit', () => {
    expect(fmtValueVsLimit(alarm({ id: '1' }))).toBe('216.2 V vs 218.5 V');
    expect(
      fmtValueVsLimit(
        alarm({ id: '2', unit: 'kW', peakValue: 1035, lastValue: 1035, threshold: 990 }),
      ),
    ).toBe('1,035 kW vs 990 kW');
    expect(
      fmtValueVsLimit(
        alarm({ id: '3', unit: '', peakValue: null, lastValue: null, threshold: null }),
      ),
    ).toBe('-');
    expect(
      fmtValueVsLimit(
        alarm({ id: '4', unit: 'Hz', peakValue: 49.62, lastValue: 49.7, threshold: 49.7 }),
      ),
    ).toBe('49.62 Hz vs 49.70 Hz');
  });
  it('a value under the limit never prints equal to it (X3Q-P3-08)', () => {
    const pf = (v: number, limit = 0.9) =>
      fmtValueVsLimit(alarm({ id: 'pf', unit: '', peakValue: v, lastValue: v, threshold: limit }));
    expect(pf(0.896)).toBe('0.896 vs 0.900');
    expect(pf(0.8996)).toBe('0.8996 vs 0.9000');
    expect(pf(0.85)).toBe('0.85 vs 0.90');
    expect(pf(0.9)).toBe('0.90 vs 0.90');
    expect(
      fmtValueVsLimit(
        alarm({ id: 'kw', unit: 'kW', peakValue: 989.6, lastValue: 989.6, threshold: 990 }),
      ),
    ).toBe('989.6 kW vs 990.0 kW');
  });
  it('occurrence text is a count of this rule on this meter, not an ordinal (X3Q-P3-05)', () => {
    expect([1, 2, 4, 0].map(fmtOccurrences)).toEqual([
      '1 occurrence',
      '2 occurrences',
      '4 occurrences',
      '1 occurrence',
    ]);
  });
  it('area is the node above the meter', () => {
    expect(areaOf(alarm({ id: '1' }))).toBe('Area B');
    expect(areaOf(alarm({ id: '2', nodePath: null }))).toBe('-');
    expect(
      areaOf(alarm({ id: '3', nodePath: 'Demo Plant / Main Incomer', deviceName: 'Main Incomer' })),
    ).toBe('Demo Plant');
  });
  it('says whether an alarm of a two-level limit is the warning or the alarm (N-12)', () => {
    const of = (ruleName: string, over = {}) =>
      alarmMessage(alarm({ id: 'n', ruleName, detail: {}, direction: 'high', ...over }));
    expect(of('Phase voltage (warning)')).toBe('Voltage L-N high (warning)');
    expect(of('Phase voltage (alarm)')).toBe('Voltage L-N high (alarm)');
    expect(of('Voltage THD (alarm)', { ruleType: 'threshold', kind: 'threshold' })).toBe(
      'Voltage THD high (alarm)',
    );
  });

  it('message: the API text, else built from the rule', () => {
    expect(alarmMessage(alarm({ id: '1' }))).toBe('Voltage L-N low (phase B)');
    expect(
      alarmMessage(alarm({ id: '2', detail: {}, ruleType: 'frequency', kind: 'frequency' })),
    ).toBe('Frequency low');
    expect(
      alarmMessage(alarm({ id: '3', detail: {}, ruleType: 'comm_loss', kind: 'comm_loss' })),
    ).toBe('No response from meter (timeout)');
  });
});

describe('trend window link (drawer)', () => {
  it('is pickup - 30 min to clear + 30 min with the setpoint as mark', () => {
    const a = alarm({
      id: '1',
      startedAt: '2026-12-03T08:00:00Z',
      clearedAt: '2026-12-03T08:20:00Z',
      state: 'cleared',
      threshold: 218.5,
    });
    const u = new URL(trendWindowHref(a), 'http://x');
    expect(u.pathname).toBe('/trends/site-voltage');
    expect(Number(u.searchParams.get('from'))).toBe(Date.parse('2026-12-03T07:30:00Z'));
    expect(Number(u.searchParams.get('to'))).toBe(Date.parse('2026-12-03T08:50:00Z'));
    expect(u.searchParams.get('mark')).toBe('218.5');
    expect(Number(u.searchParams.get('start'))).toBe(Date.parse('2026-12-03T08:00:00Z'));
    expect(Number(u.searchParams.get('end'))).toBe(Date.parse('2026-12-03T08:20:00Z'));
  });
  it('rounds the setpoint', () => {
    const u = new URL(trendWindowHref(alarm({ id: '1', threshold: 0.1 + 0.2 })), 'http://x');
    expect(u.searchParams.get('mark')).toBe('0.3');
  });
  it('an active alarm ends at now; the row button is +/- 1 h around the pick-up; no setpoint, no mark', () => {
    const a = alarm({
      id: '1',
      startedAt: '2026-12-03T08:00:00Z',
      threshold: null,
      kind: 'frequency',
      ruleType: 'frequency',
    });
    const d = new URL(trendWindowHref(a, 'drawer', NOW), 'http://x');
    expect(d.pathname).toBe('/trends/site-load');
    expect(Number(d.searchParams.get('to'))).toBe(NOW + 30 * 60_000);
    expect(d.searchParams.has('mark')).toBe(false);
    const r = new URL(trendWindowHref(a, 'row', NOW), 'http://x');
    expect(Number(r.searchParams.get('start'))).toBe(Date.parse('2026-12-03T08:00:00Z'));
    expect(Number(r.searchParams.get('end'))).toBe(NOW);
    expect(Number(r.searchParams.get('from'))).toBe(Date.parse('2026-12-03T07:00:00Z'));
    expect(Number(r.searchParams.get('to'))).toBe(Date.parse('2026-12-03T09:00:00Z'));
  });
});

describe('list refetch interval', () => {
  it('By Priority does not poll its loaded pages while the stream is up, even before the first frame', () => {
    expect(listRefetchInterval('priority', true, 15_000)).toBe(false);
    expect(listRefetchInterval('priority', false, 15_000)).toBe(15_000);
  });
  it('the other pages follow the shared poll interval', () => {
    expect(listRefetchInterval('active', true, 15_000)).toBe(15_000);
    expect(listRefetchInterval('active', true, false)).toBe(false);
    expect(listRefetchInterval('history', false, 15_000)).toBe(15_000);
  });
});

describe('AD-B3 counts', () => {
  const rows = [
    alarm({ id: 'a1', priority: 'high' }),
    alarm({
      id: 'a2',
      priority: 'high',
      acknowledgedAt: '2026-12-03T09:00:00Z',
      ackState: 'active_acked',
    }),
    alarm({
      id: 'r1',
      priority: 'high',
      state: 'cleared',
      clearedAt: '2026-12-03T09:00:00Z',
      ackState: 'rtn_unacked',
    }),
    alarm({
      id: 'n1',
      priority: 'high',
      state: 'cleared',
      acknowledgedAt: '2026-12-03T09:10:00Z',
      ackState: 'normal',
    }),
    alarm({ id: 'm1', priority: 'medium' }),
    alarm({ id: 's1', priority: 'medium', shelvedUntil: '2026-12-04T00:00:00Z' }),
    alarm({ id: 'x1', priority: 'low', suppressed: true }),
    alarm({ id: 'i1', priority: 'info' }),
  ];
  it('counts active and returned-unacknowledged, not normal, shelved or suppressed; info is its own bucket', () => {
    expect(countAlarmsAd3(rows, NOW)).toEqual({
      high: 3,
      medium: 1,
      low: 0,
      info: 1,
      unacked: 4,
      shelved: 1,
    });
  });
});

describe('grouping, daily counts, ack messages, CSV', () => {
  it('groups most severe first and drops empty groups', () => {
    const g = groupByPriority([
      alarm({ id: '1', priority: 'low' }),
      alarm({ id: '2', priority: 'high' }),
    ]);
    expect(g.map((x) => x.priority)).toEqual(['high', 'low']);
  });
  it('daily counts are per site day', () => {
    const items = [
      alarm({ id: '1', priority: 'high', startedAt: '2026-12-03T08:00:00Z' }),
      alarm({ id: '2', priority: 'high', startedAt: '2026-12-03T19:30:00Z' }), // 00:30 PKT on the 4th
      alarm({ id: '3', priority: 'low', startedAt: '2026-12-02T08:00:00Z' }),
    ];
    const d = dailyCounts(items, NOW, 3);
    expect(d.categories).toEqual(['01 Dec', '02 Dec', '03 Dec']);
    expect(d.series.high).toEqual([0, 0, 1]);
    expect(d.series.low).toEqual([0, 1, 0]);
  });
  it('ack problems read as sentences', () => {
    expect(
      ackProblem([
        { id: 'a', outcome: 'ok' },
        { id: 'b', outcome: 'already' },
      ]),
    ).toBeNull();
    expect(ackProblem([{ id: 'a', outcome: 'conflict', currentRevision: 3 }])).toMatch(
      /changed this alarm/,
    );
    expect(
      ackProblem([
        { id: 'a', outcome: 'conflict' },
        { id: 'b', outcome: 'conflict' },
      ]),
    ).toMatch(/2 alarms were changed/);
    expect(ackProblem([{ id: 'a', outcome: 'not_found' }])).toBe('1 alarm was not found.');
  });
  it('CSV rows follow the mockup columns', () => {
    const [r] = csvRows([alarm({ id: 'A-1' })], NOW);
    expect(r).toEqual([
      'A-1',
      'M',
      'Active',
      'No',
      '03 Dec 2026 13:36',
      'Extruder B2',
      'Area B',
      'Voltage (L-N)',
      'Voltage L-N low (phase B)',
      '216.2 V vs 218.5 V',
      'ongoing 7.7 h',
    ]);
  });
});

describe('shelve helpers (B2.6b)', () => {
  const now = Date.parse('2026-12-03T10:00:00Z');
  it('isShelved is true only while the shelf end is ahead', () => {
    expect(isShelved({ shelvedUntil: null }, now)).toBe(false);
    expect(isShelved({ shelvedUntil: '2026-12-03T09:59:00Z' }, now)).toBe(false);
    expect(isShelved({ shelvedUntil: '2026-12-03T10:30:00Z' }, now)).toBe(true);
  });
  it('a shelved alarm never counts (AD-B3, the shared helper)', () => {
    const a = { priority: 'high', state: 'active', acknowledgedAt: null };
    expect(isCountedAd3(a, now)).toBe(true);
    expect(isCountedAd3({ ...a, shelvedUntil: '2026-12-03T10:30:00Z' }, now)).toBe(false);
  });
  it('fmtShelfLeft reads minutes, hours and days', () => {
    const at = (min: number) => new Date(now + min * 60_000).toISOString();
    expect(fmtShelfLeft(at(30), now)).toBe('30 min left');
    expect(fmtShelfLeft(at(29.5), now)).toBe('30 min left');
    expect(fmtShelfLeft(at(0.2), now)).toBe('1 min left');
    expect(fmtShelfLeft(at(-1), now)).toBe('less than 1 min left');
    expect(fmtShelfLeft(at(60), now)).toBe('1 h left');
    expect(fmtShelfLeft(at(125), now)).toBe('2 h 5 min left');
    expect(fmtShelfLeft(at(1440), now)).toBe('1 d left');
  });
  it('canShelveAlarm refuses a cleared and acknowledged alarm', () => {
    expect(canShelveAlarm({ state: 'active', acknowledgedAt: 'x' })).toBe(true);
    expect(canShelveAlarm({ state: 'cleared', acknowledgedAt: null })).toBe(true);
    expect(canShelveAlarm({ state: 'cleared', acknowledgedAt: 'x' })).toBe(false);
  });
  it('the chip asks the API for shelved alarms only', () => {
    const page = ALARMS_PAGES.find((p) => p.id === 'active')!;
    expect(buildListQuery(page, DEFAULT_TOOLBAR, now).shelved).toBeUndefined();
    expect(buildListQuery(page, { ...DEFAULT_TOOLBAR, shelvedOnly: true }, now).shelved).toBe(
      'only',
    );
  });
});

describe('F-12b: built-in check alarms', () => {
  it('the message is the rule text, with no high or low', () => {
    expect(
      alarmMessage(
        alarm({
          id: 'g1',
          kind: 'system',
          ruleType: 'system',
          ruleName: 'Line or gateway down',
          detail: { ruleName: 'Line or gateway down' },
          direction: 'high',
        }),
      ),
    ).toBe('Line or gateway down');
  });

  it('the data-gap record is in no count', () => {
    const gap = {
      priority: 'low',
      state: 'active',
      acknowledgedAt: null,
      detail: { notCounted: true },
    };
    expect(isCountedAd3(gap)).toBe(false);
    expect(countAlarmsAd3([gap])).toMatchObject({ low: 0, unacked: 0 });
    expect(countAlarmsAd3([{ ...gap, detail: {} }])).toMatchObject({ low: 1, unacked: 1 });
  });
});
