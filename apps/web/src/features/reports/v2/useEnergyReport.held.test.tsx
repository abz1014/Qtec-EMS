import {
  QueryClient,
  QueryClientProvider,
  focusManager,
  onlineManager,
} from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UNASSIGNED_PREFIX } from '@/shared/hierarchy';
import { useEnergyReport, type RunParams } from './useEnergyReport';

const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });
const FROM = Date.parse('2026-11-01T00:00:00+05:00');
const run: RunParams = {
  id: 1,
  now: Date.parse('2026-12-05T12:00:00+05:00'),
  selection: [],
  preset: 'custom',
  from: FROM,
  to: FROM + 30 * 24 * 3_600_000,
  rollup: 'day',
  generatedBy: 'Tester',
};
const LINE = '1 reading was held for review when this report was made (Main). It is not counted.';

function stub(held: () => Response | Promise<Response>, unassigned: object[] = []) {
  const calls: URL[] = [];
  let counted = 0;
  const meter = (id: string, deviceId: string, isTotal: boolean) => ({
    id,
    parentId: 'site',
    kind: 'meter',
    name: id,
    deviceId,
    isTotal,
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const u = new URL(String(input), 'http://x');
      calls.push(u);
      const p = u.pathname;
      if (p.endsWith('/sites')) return json([{ id: 's1', name: 'Plant' }]);
      if (p.endsWith('/hierarchy'))
        return json({
          siteId: 's1',
          revision: 1,
          nodes: [
            {
              id: 'site',
              parentId: null,
              kind: 'site',
              name: 'Plant',
              deviceId: null,
              isTotal: false,
            },
            meter('main', 'd-main', true),
            meter('feed', 'd-feed', false),
          ],
          unassigned,
          retired: [],
        });
      if (p.endsWith('/energy-guard/report-notes')) return held();
      if (p.endsWith('/energy/average'))
        return json({ unit: 'day', dataUnits: 3, periodUnits: 30, estimatedMinutes: 0 });
      if (p.endsWith('/energy/nodes'))
        return json({
          siteId: 's1',
          tagKey: 'e_act_del',
          grain: 'day',
          from: '',
          to: '',
          unit: 'kWh',
          // the meter goes on counting: every answer is higher than the one before
          nodes: [{ nodeId: 'site', total: 8534 + 302 * counted++, complete: true }],
          unassigned: [],
          warnings: [],
          devices: [],
        });
      return json({});
    }),
  );
  return (path = '/energy-guard/report-notes') => calls.filter((u) => u.pathname.endsWith(path));
}

async function generate(params: RunParams = run) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>
      <MemoryRouter>{children}</MemoryRouter>
    </QueryClientProvider>
  );
  const { result } = renderHook(() => useEnergyReport(params), { wrapper });
  await waitFor(() => expect(result.current.state).toBe('ready'));
  if (result.current.state !== 'ready') throw new Error('not ready');
  return result.current.doc;
}

afterEach(() => {
  vi.useRealTimers();
  focusManager.setFocused(undefined);
  onlineManager.setOnline(true);
  vi.unstubAllGlobals();
});

describe('Energy Usage report: held readings (C-1)', () => {
  it('asks for the main meter only for the site total, once, and keeps the line in the run', async () => {
    const asked = stub(() => json({ notes: [LINE] }));
    const doc = await generate();
    expect(doc.notes[0]).toBe(LINE);
    expect(asked()).toHaveLength(1);
    expect(Object.fromEntries(asked()[0]!.searchParams)).toEqual({
      deviceIds: 'd-main',
      from: '2026-11-01T00:00:00+05:00',
      to: '2026-12-01T00:00:00+05:00',
    });
  });

  it('asks for the meters ticked', async () => {
    const asked = stub(() => json({ notes: [] }));
    const doc = await generate({ ...run, selection: ['feed'] });
    expect(asked()[0]!.searchParams.get('deviceIds')).toBe('d-feed');
    expect(doc.notes.join()).not.toMatch(/held/);
  });

  it('asks about a meter that is not in the plant tree too', async () => {
    const asked = stub(
      () => json({ notes: [] }),
      [{ deviceId: 'd-lone', name: 'Lone', enabled: true }],
    );
    await generate({ ...run, selection: ['feed', `${UNASSIGNED_PREFIX}d-lone`] });
    expect(asked()[0]!.searchParams.get('deviceIds')).toBe('d-feed,d-lone');
  });

  it('is not ready, so nothing is saved by itself, until the held readings have answered', async () => {
    let answer: (r: Response) => void = () => {};
    const asked = stub(() => new Promise<Response>((r) => (answer = r)));
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>
        <MemoryRouter>{children}</MemoryRouter>
      </QueryClientProvider>
    );
    const { result } = renderHook(() => useEnergyReport(run), { wrapper });
    await waitFor(() => expect(asked()).toHaveLength(1));
    await waitFor(() => expect(asked('/energy/nodes').length).toBeGreaterThan(0));
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(result.current.state).toBe('loading');
    await act(async () => answer(json({ notes: [LINE] })));
    await waitFor(() => expect(result.current.state).toBe('ready'));
    expect(result.current.state === 'ready' && result.current.doc.notes[0]).toBe(LINE);
  });

  it('shows the line the server sends when its check ran out of time', async () => {
    const line = 'Could not check for held energy readings, so this total may leave energy out.';
    stub(() => json({ notes: [line] }));
    expect((await generate()).notes[0]).toBe(line);
  });

  it('says it could not check rather than nothing', async () => {
    stub(() => json({ message: 'boom' }, 500));
    const doc = await generate();
    expect(doc.notes[0]).toBe(
      'Could not check for held energy readings, so this total may leave energy out.',
    );
  });
});

describe('Energy Usage report: nothing moves after Generated (C-1)', () => {
  it('keeps the figures through 6 minutes, window focus and a reconnect, for a period still running', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(run.now);
    const open = { ...run, to: run.now + 2 * 24 * 3_600_000 };
    const asked = stub(() => json({ notes: [LINE] }));
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>
        <MemoryRouter>{children}</MemoryRouter>
      </QueryClientProvider>
    );
    const { result } = renderHook(() => useEnergyReport(open), { wrapper });
    const shown = () => (result.current.state === 'ready' ? result.current : null);
    await waitFor(() => expect(shown()?.cost.state).toMatch(/^(?!loading)/));
    const before = shown()!;
    expect(before.doc.sources[0]!.total).toBeGreaterThan(8000);
    const count = () =>
      ['/energy/nodes', '/cost', '/energy-guard/report-notes'].map((p) => asked(p).length);
    const first = count();

    await act(() => vi.advanceTimersByTimeAsync(6 * 60_000));
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
      await qc.invalidateQueries();
      await vi.advanceTimersByTimeAsync(1000);
    });

    expect(count()).toEqual(first);
    // what a Save stores is what is on the screen
    expect(shown()!.doc).toBe(before.doc);
    expect(shown()!.cost).toEqual(before.cost);
  });
});
