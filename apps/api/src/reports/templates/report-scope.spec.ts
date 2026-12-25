import { DEFAULT_CALENDAR_RULE, type HierarchyResponse } from '@qtech-ems/contracts';
import { ReportError } from '../report.model';
import { energyUsageTemplate } from './energy-usage';
import {
  abortable,
  hierarchySnapshot,
  listScope,
  mapLimit,
  reportWindow,
  resolveScope,
  snapshotForWindow,
  sumScope,
  withPeriodNote,
} from './report-scope';
import { NOW, params, siteWithRetiredOnlyArea, siteWithUnplacedRetired } from './scope.fixtures';
import {
  ACTIVE_WH,
  fakePorts,
  params as tmplParams,
  siteWithUnplacedRetired as tmplUnplacedRetired,
} from './template.fixtures';

const dev = (id: string) => ({ kind: 'device' as const, id });
const node = (id: string) => ({ kind: 'node' as const, id });

describe('hierarchySnapshot (the port)', () => {
  it('lists a disabled meter that is not placed under retired with nodeId empty', () => {
    const h: HierarchyResponse = {
      siteId: 's',
      revision: 1,
      nodes: [],
      unassigned: [{ id: 'u', name: 'U', enabled: true }],
      retired: [{ id: 'r', name: 'R', enabled: false, nodeId: 'n' }],
    };
    const snap = hierarchySnapshot(h, 'Site', [
      { id: 'u', name: 'U', enabled: true },
      { id: 'r', name: 'R', enabled: false },
      { id: 'x', name: 'X', enabled: false },
    ]);
    expect(snap.siteName).toBe('Site');
    expect(snap.retired).toEqual([
      { id: 'r', name: 'R', enabled: false, nodeId: 'n' },
      { id: 'x', name: 'X', enabled: false, nodeId: '', retiredAt: null },
    ]);
  });
});

describe('one retired and validation rule for every scope', () => {
  const snap = siteWithUnplacedRetired(); // d7 is disabled and not placed

  it('a sole-selected unplaced retired meter shows its own history with the note', () => {
    expect(sumScope(snap, [dev('d7')])).toMatchObject({
      deviceIds: ['d7'],
      notes: ['Scrapped is retired; showing its own data.'],
    });
    const l = listScope(snap, [dev('d7')]);
    expect(l.active.map((d) => d.id)).toEqual(['d7']);
    expect(l.notes).toEqual(['Scrapped is retired; showing its own data.']);
    const r = resolveScope(snap, [dev('d7')]);
    expect(r.deviceIds).toEqual(['d7']);
    expect(r.sources[0]).toMatchObject({ mode: 'device', retiredDeviceIds: ['d7'] });
  });

  it('is never counted in a multi-source sum', () => {
    expect(sumScope(snap, [dev('d7'), dev('d1')]).deviceIds).toEqual(['d1']);
    expect(listScope(snap, [dev('d7'), dev('d1')]).active.map((d) => d.id)).toEqual(['d1']);
    const r = resolveScope(snap, [dev('d7'), dev('d1')]);
    expect(r.deviceIds).toEqual(['d1']);
    expect(r.sources.find((s) => s.selectionId === 'unassigned:d7')).toMatchObject({
      mode: 'empty',
      retiredExcluded: true,
    });
  });

  it('an empty selection never includes it in a sum', () => {
    expect(sumScope(snap, []).deviceIds).not.toContain('d7');
    expect(resolveScope(snap, []).deviceIds).not.toContain('d7');
  });

  it.each([
    ['sumScope', (s: typeof snap) => sumScope(s, [dev('nope')])],
    ['listScope', (s: typeof snap) => listScope(s, [dev('nope')])],
    ['resolveScope', (s: typeof snap) => resolveScope(s, [dev('nope')])],
  ])('%s rejects an unknown meter with a user-safe error', (_n, run) => {
    expect(() => run(snap)).toThrow(new ReportError('A selected meter no longer exists.'));
  });

  it.each([
    ['sumScope', (s: typeof snap) => sumScope(s, [node('nope')])],
    ['listScope', (s: typeof snap) => listScope(s, [node('nope')])],
    ['resolveScope', (s: typeof snap) => resolveScope(s, [node('nope')])],
  ])('%s rejects an unknown node with a user-safe error', (_n, run) => {
    expect(() => run(snap)).toThrow(new ReportError('A selected node no longer exists.'));
  });
});

describe('Energy Usage with a disabled meter that is not placed', () => {
  const D6 = [10_000, 20_000, 30_000];
  const build = async (sources: ReturnType<typeof dev>[]) =>
    energyUsageTemplate().build(
      fakePorts({
        hierarchy: tmplUnplacedRetired(),
        active: { ...ACTIVE_WH, D6 },
      }),
      tmplParams({ sources }),
      new AbortController().signal,
    );

  it('a sole selection shows its own history with the note', async () => {
    const m = await build([dev('D6')]);
    expect(m.table.rows.map((r) => r[1])).toEqual([10, 20, 30]);
    expect(m.notes.join('\n')).toContain('retired meter, showing its own history');
  });

  it('never adds it to a multi-source sum', async () => {
    const alone = await build([dev('D1')]);
    const mix = await build([dev('D1'), dev('D6')]);
    expect(mix.table.rows.map((r) => r[1])).toEqual(alone.table.rows.map((r) => r[1]));
    expect(mix.notes.join('\n')).toContain('Retired meter: not counted in totals');
  });
});

describe('reportWindow', () => {
  it('ends a running period at the end of today, for every template', () => {
    const w = reportWindow(params({ period: 'this_month', from: undefined, to: undefined }), NOW);
    expect(w.to).toBe(Date.parse('2026-12-10T00:00:00+05:00'));
    expect(w.buckets).toHaveLength(9);
    expect(w.periodText).toBe('01 Dec 2026 to 09 Dec 2026 (Pakistan Time)');
  });

  it('is at least one day long', () => {
    const w = reportWindow(
      params({ from: '2026-12-02T10:00:00+05:00', to: '2026-12-02T12:00:00+05:00' }),
      NOW,
    );
    expect(w.to - w.from).toBe(86_400_000);
  });
});

describe('abortable and mapLimit', () => {
  it('rejects at once when the signal aborts while the query hangs', async () => {
    const ac = new AbortController();
    const p = abortable(ac.signal, () => new Promise<never>(() => undefined));
    ac.abort(new ReportError('The report took too long.'));
    await expect(p).rejects.toThrow('The report took too long.');
  });

  it('rejects for an already aborted signal without calling the query', async () => {
    const ac = new AbortController();
    ac.abort();
    const run = jest.fn(() => Promise.resolve(1));
    await expect(abortable(ac.signal, run)).rejects.toBeInstanceOf(Error);
    expect(run).not.toHaveBeenCalled();
  });

  it('mapLimit keeps order and never runs more than the limit at once', async () => {
    let live = 0;
    let most = 0;
    const out = await mapLimit([1, 2, 3, 4, 5, 6], 2, new AbortController().signal, async (n) => {
      live++;
      most = Math.max(most, live);
      await new Promise((r) => setImmediate(r));
      live--;
      return n * 2;
    });
    expect(out).toEqual([2, 4, 6, 8, 10, 12]);
    expect(most).toBe(2);
  });
});

describe('one sole-retired rule: a meter node or unplaced meter that is the only explicit selection', () => {
  const area = siteWithRetiredOnlyArea();

  it('an area whose only meter is retired is empty in every resolver, with a note where the template has one', () => {
    expect(listScope(area, [node('a3')]).active).toEqual([]);
    expect(listScope(area, [node('a3')]).notes).toEqual([
      '1 retired meter in the selection was left out.',
    ]);
    expect(sumScope(area, [node('a3')])).toMatchObject({
      deviceIds: [],
      notes: ['Annex: no meters below it, so it has no data.'],
    });
    const r = resolveScope(area, [node('a3')]);
    expect(r.deviceIds).toEqual([]);
    expect(r.sources[0]).toMatchObject({ mode: 'empty' });
  });

  it('the same retired meter picked as a node and as a device is one explicit selection', () => {
    const picks = [node('m8'), dev('d8')];
    expect(sumScope(area, picks).deviceIds).toEqual(['d8']);
    expect(listScope(area, picks).active.map((d) => d.id)).toEqual(['d8']);
    expect(resolveScope(area, picks).deviceIds).toEqual(['d8']);
    expect(sumScope(area, picks).sourcesText).toBe('Old annex meter');
  });
});

describe('mapLimit failure and limit', () => {
  it('stops issuing items after one fails', async () => {
    const seen: number[] = [];
    await expect(
      mapLimit([1, 2, 3, 4, 5, 6], 1, new AbortController().signal, (n) => {
        seen.push(n);
        return n === 2 ? Promise.reject(new Error('boom')) : Promise.resolve(n);
      }),
    ).rejects.toThrow('boom');
    expect(seen).toEqual([1, 2]);
  });

  it('rejects a limit below 1', async () => {
    await expect(
      mapLimit([1], 0, new AbortController().signal, (n) => Promise.resolve(n)),
    ).rejects.toThrow('limit');
  });
});

describe('snapshotForWindow (OD-05, C-4)', () => {
  const base = siteWithRetiredOnlyArea(); // m8 / d8 is a placed retired meter
  const dated = (at: string | null) => ({
    ...base,
    retired: base.retired.map((r) => (r.id === 'd8' ? { ...r, retiredAt: at } : r)),
  });
  const from = Date.parse('2026-11-01T00:00:00Z');
  const to = Date.parse('2026-11-10T00:00:00Z');

  it('a retired meter with no date stays retired (never counted)', () => {
    const snap = snapshotForWindow(dated(null), from, to);
    expect(snap.retired.map((r) => r.id)).toContain('d8');
    expect(snap.devices.find((d) => d.id === 'd8')!.enabled).toBe(false);
  });

  it('one retired inside or after the window is live for it; one retired before the start is not', () => {
    for (const at of ['2026-11-05T00:00:00Z', '2026-11-20T00:00:00Z']) {
      const snap = snapshotForWindow(dated(at), from, to);
      expect(snap.retired.map((r) => r.id)).not.toContain('d8');
      expect(snap.devices.find((d) => d.id === 'd8')!.enabled).toBe(true);
    }
    const old = snapshotForWindow(dated('2026-10-20T00:00:00Z'), from, to);
    expect(old.retired.map((r) => r.id)).toContain('d8');
  });

  it('a retired meter that is not placed in the tree stays retired even with a date', () => {
    const snap = siteWithUnplacedRetired();
    const withDate = {
      ...snap,
      retired: snap.retired.map((r) =>
        r.id === 'd7' ? { ...r, retiredAt: '2026-11-05T00:00:00Z' } : r,
      ),
    };
    expect(snapshotForWindow(withDate, from, to).retired.map((r) => r.id)).toContain('d7');
  });
});

describe('withPeriodNote (F-1d: reports still run from midnight)', () => {
  const ports = {
    ...fakePorts({}),
    productionCut: async () => ({ rules: [DEFAULT_CALENDAR_RULE], timeZone: 'Asia/Karachi' }),
  };
  const model = { meta: { periodText: 'x' } } as never;
  const note = async (over: Record<string, unknown>) =>
    (
      await withPeriodNote(
        model,
        ports,
        { ...tmplParams(), ...over } as never,
        new AbortController().signal,
        NOW,
      )
    ).meta.periodNote;

  it('names the day start on Last 30 days; not on This week or the demand report', async () => {
    expect(await note({ template: 'energy_usage', period: 'last_30d' })).toContain('from 06:00');
    expect(await note({ template: 'energy_usage', period: 'this_week' })).toBeUndefined();
    expect(await note({ template: 'demand_mdi', period: 'last_30d' })).toBeUndefined();
  });
});
