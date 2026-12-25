/** F-9b, owner answers 161/169, 182 and 196/201 (162 and 195 are stored by the service: see the e2e). */
import { BUCKET_MS, replayWindow, type BucketRow } from './catchup';
import { END_NOT_KNOWN_NOTE, AlarmEngineCore } from './engine';
import { endedAndCameBack, incidentEnd, recordedEnd, SeenMinutes } from './outage';
import type { InstanceSnapshot } from './state';
import { T0, engineWith, hiRule, upserts } from './testkit';

const M = BUCKET_MS;
const B0 = Math.floor(T0 / M) * M;
const min = (n: number) => B0 + n * M;

/** Replays one value of `v_an` per minute (limit 100) and returns [kind, minute, note]. */
async function replay(core: AlarmEngineCore, values: (number | null)[], newest?: boolean) {
  const rows: BucketRow[] = values.map((v, n) => ({
    bucketMs: min(n),
    deviceId: 'm1',
    tagKey: 'v_an',
    avg: v,
    min: v,
    max: v,
    quality: v === null ? 2 : 0,
  }));
  const events: [string, number, string | null][] = [];
  await replayWindow(
    core,
    { fromMs: min(0), toMs: min(values.length), ...(newest === undefined ? {} : { newest }) },
    [{ deviceId: 'm1', tagKey: 'v_an' }],
    async (f, t) => rows.filter((r) => r.bucketMs >= f && r.bucketMs < t),
    (out) => {
      for (const { transition: t } of upserts(out))
        if (t && (t.kind === 'pickup' || t.kind === 'dropout'))
          events.push([t.kind, (t.at - min(0)) / M, t.note ?? null]);
    },
  );
  return events;
}
const open: Partial<InstanceSnapshot> = {
  ruleId: 'hi',
  deviceId: 'm1',
  level: 'hi',
  state: 'active_unacked',
  episode: 1,
  occurrences: 1,
  startedAt: min(-30),
  priority: 'high',
  setpoint: 100,
  direction: 'high',
  tagKey: 'v_an',
};

describe('old recheck windows (161, 169)', () => {
  it.each([
    ['still over the limit', [90, 130, 130]],
    ['with no readings at its end', [90, 130, null]],
  ])('an alarm found and %s is closed at the window end, end not known', async (_name, values) => {
    const core = engineWith([hiRule()], min(0));
    expect(await replay(core, values, false)).toEqual([
      ['pickup', 1, null],
      ['dropout', 3, END_NOT_KNOWN_NOTE],
    ]);
    expect(core.snapshot('hi|m1|hi')?.state).toBe('rtn_unacked');
    expect(core.openIncidents().length).toBe(1);
  });

  it('an alarm that cleared inside the window keeps its real end and no note', async () => {
    const core = engineWith([hiRule()], min(0));
    expect(await replay(core, [130, 90, 90], false)).toEqual([
      ['pickup', 0, null],
      ['dropout', 1, null],
    ]);
  });

  it('the newest window, and a window that does not say, leave the alarm on', async () => {
    for (const newest of [true, undefined]) {
      const core = engineWith([hiRule()], min(0));
      expect(await replay(core, [90, 130, 130], newest)).toEqual([['pickup', 1, null]]);
      expect(core.snapshot('hi|m1|hi')?.state).toBe('active_unacked');
    }
  });

  it('a restored alarm is left on, also when it ended and came back inside the window', async () => {
    const core = engineWith([hiRule()], min(0));
    core.restore([open], min(0));
    expect(await replay(core, [130, 90, 130], false)).toEqual([
      ['dropout', 1, null],
      ['pickup', 2, null],
    ]);
    expect(core.snapshot('hi|m1|hi')?.state).toBe('active_unacked');
  });
});

describe('an alarm open before the window (182)', () => {
  const after = async (values: number[]) => {
    const core = engineWith([hiRule()], min(0));
    core.restore([open], min(0));
    await replay(core, values, false);
    return core.snapshot('hi|m1|hi')!;
  };

  it('has real times to record only when it ended and came back', async () => {
    expect(endedAndCameBack(await after([130, 90, 130]), min(0))).toBe(true);
    expect((await after([130, 90, 130])).startedAt).toBe(min(2));
    expect(endedAndCameBack(await after([130, 130]), min(0))).toBe(false);
    expect(endedAndCameBack(await after([130, 90]), min(0))).toBe(false);
  });
});

describe('the end of an alarm row (196, 201)', () => {
  const restart = min(100);
  const row = (cleared: number | null, clearReason?: string) => ({
    startedAt: new Date(min(5)),
    clearedAt: cleared === null ? null : new Date(min(cleared)),
    detail: clearReason ? { clearReason } : {},
  });

  it.each([
    ['cleared before the restart', row(12), min(12)],
    ['cleared when it was raised to alarm level', row(12, 'raised_to_alarm'), min(12)],
    ['still on', row(null), null],
    ['cleared by live readings after the restart', row(101), null],
    ['closed by housekeeping', row(12, 'startup_close'), null],
    ['closed at the end of a recheck window', row(12, 'end_not_known'), null],
    ['cleared before it began', row(4), null],
    [
      'cleared by a recheck that did not see it end',
      { ...row(12), detail: { endNotSeen: true } },
      null,
    ],
  ])('%s', (_name, r, expected) => {
    expect(recordedEnd(r, restart)).toBe(expected);
  });
});

describe('the end of an incident open at the stop (196, 201)', () => {
  const restart = min(100);
  const started = min(2);

  it('is the last real end of its alarms', () => {
    expect(incidentEnd([min(7), min(12), min(3)], restart, started)).toEqual({
      endedAt: min(12),
      approximate: false,
    });
  });

  it.each([
    ['only one of its alarms ended', [min(7), null, null]],
    ['it has no alarm', []],
    ['the end would lie before it began', [min(1)]],
  ])('is the restart time, marked approximate, when %s', (_name, ends) => {
    expect(incidentEnd(ends, restart, started)).toEqual({ endedAt: restart, approximate: true });
  });

  it('is never before the start, also when the restart time is (clock set back)', () => {
    expect(incidentEnd([null], min(1), started)).toEqual({ endedAt: started, approximate: true });
  });
});

describe('the minutes before an end (196)', () => {
  const pair = [{ deviceId: 'm1', tagKey: 'v_an' }];
  const seenWith = (...good: number[]) => {
    const seen = new SeenMinutes();
    seen.add(
      good.map((n) => ({ bucketMs: min(n), deviceId: 'm1', tagKey: 'v_an', avg: 200, quality: 0 })),
    );
    return seen;
  };

  it.each([
    ['all there', [1, 2, 3, 4, 5], 5, 1, true],
    ['two minutes missing', [1, 2, 5], 5, 1, true],
    ['three minutes missing', [1, 5], 5, 1, false],
    ['nothing before it', [5], 5, 1, false],
    ['nothing at all', [], 5, 1, false],
    ['a hole that ended before the normal minutes began', [1, 7, 8, 9, 10, 11], 11, 3, true],
    ['a hole inside the clear delay', [1, 2, 7, 8], 8, 3, false],
  ])('%s', (_name, good, at, offMinutes, expected) => {
    expect(seenWith(...good).before(pair, min(at), offMinutes)).toBe(expected);
  });

  it('asks for every reading the history had, and not for one it never had', () => {
    const both = [...pair, { deviceId: 'm1', tagKey: 'v_bn' }];
    const seen = seenWith(1, 2, 3, 4, 5, 6, 7);
    expect(seen.before(both, min(7), 1)).toBe(true);
    seen.add([{ bucketMs: min(1), deviceId: 'm1', tagKey: 'v_bn', avg: 200, quality: 0 }]);
    expect(seen.before(both, min(7), 1)).toBe(false);
  });
});
