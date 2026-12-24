import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useEnergyReport, type RunParams } from './useEnergyReport';

const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });
const H = 3_600_000;
const FROM = Date.parse('2026-11-01T00:00:00+05:00');

const run: RunParams = {
  id: 1,
  now: Date.parse('2026-12-05T12:00:00+05:00'),
  selection: [],
  preset: 'custom',
  from: FROM,
  to: FROM + 30 * 24 * H,
  rollup: 'day',
  generatedBy: 'Tester',
};

/** Two sites; the server answers /energy/average only for a request that names its site (as the real one does). */
function stub(average: (u: URL) => Response, { meters = ['d1'] }: { meters?: string[] } = {}) {
  const calls: URL[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const u = new URL(String(input), 'http://x');
      calls.push(u);
      const p = u.pathname;
      if (p.endsWith('/sites'))
        return json([
          { id: 's1', name: 'Plant one' },
          { id: 's2', name: 'Plant two' },
        ]);
      if (p.endsWith('/hierarchy'))
        return json({
          siteId: u.searchParams.get('siteId') ?? 's1',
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
            ...meters.map((deviceId, i) => ({
              id: `m${i + 1}`,
              parentId: 'site',
              kind: 'meter',
              name: `M${i + 1}`,
              deviceId,
              isTotal: false,
            })),
          ],
          unassigned: [],
          retired: [],
        });
      if (p.endsWith('/energy/average')) return average(u);
      if (p.endsWith('/energy/nodes'))
        return json({
          siteId: 's1',
          tagKey: 'e_act_del',
          grain: 'day',
          from: '',
          to: '',
          unit: 'kWh',
          nodes: [],
          unassigned: [],
          warnings: [],
          devices: [
            {
              deviceId: 'd1',
              tagKey: 'e_act_del',
              unit: 'Wh',
              series: [],
              total: null,
              complete: true,
            },
          ],
        });
      return json({});
    }),
  );
  return calls;
}

function render(client: QueryClient, params: RunParams = run) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <MemoryRouter>{children}</MemoryRouter>
    </QueryClientProvider>
  );
  return renderHook(() => useEnergyReport(params), { wrapper });
}
const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

afterEach(() => vi.unstubAllGlobals());

describe('Energy Usage report: the average call (B-1)', () => {
  it('names the site in /energy/average, as /energy/nodes does (two sites)', async () => {
    const calls = stub((u) =>
      u.searchParams.get('siteId')
        ? json({ unit: 'day', dataUnits: 3, periodUnits: 30, estimatedMinutes: 0 })
        : json({ message: 'siteId is required' }, 400),
    );
    const { result } = render(client());
    await waitFor(() => expect(result.current.state).toBe('ready'));
    // no call went out before the site was known
    expect(
      calls
        .filter((u) => u.pathname.endsWith('/energy/average'))
        .every((u) => u.searchParams.get('siteId')),
    ).toBe(true);
    const avg = calls.find((u) => u.pathname.endsWith('/energy/average'))!;
    expect(avg.searchParams.get('siteId')).toBe('s1');
    const nodes = calls.filter((u) => u.pathname.endsWith('/energy/nodes')).at(-1)!;
    expect(avg.searchParams.get('siteId')).toBe(nodes.searchParams.get('siteId'));
  });

  it('drops a meter ticked with the site above it and records that the sources do not overlap', async () => {
    stub(() => json({ unit: 'day', dataUnits: 3, periodUnits: 30, estimatedMinutes: 0 }));
    const { result } = render(client(), { ...run, selection: ['site', 'm1'] });
    await waitFor(() => expect(result.current.state).toBe('ready'));
    const r = result.current;
    if (r.state !== 'ready') throw new Error('expected ready');
    expect(r.doc.sources.map((s) => s.id)).toEqual(['site']);
    expect(r.doc.sourcesDisjoint).toBe(true);
  });

  it('leaves the mark off when two sources read the same meter', async () => {
    stub(() => json({ unit: 'day', dataUnits: 3, periodUnits: 30, estimatedMinutes: 0 }), {
      meters: ['d1', 'd1'],
    });
    const { result } = render(client(), { ...run, selection: ['m1', 'm2'] });
    await waitFor(() => expect(result.current.state).toBe('ready'));
    const r = result.current;
    if (r.state !== 'ready') throw new Error('expected ready');
    expect(r.doc.sources).toHaveLength(2);
    expect(r.doc.sourcesDisjoint).toBeUndefined();
  });

  it('a failed average shows the error with a retry, not a report that says "no data" and not a spinner', async () => {
    let fail = true;
    const calls = stub(() =>
      fail
        ? json({ message: 'boom' }, 500)
        : json({ unit: 'day', dataUnits: 3, periodUnits: 30, estimatedMinutes: 0 }),
    );
    const { result } = render(client());
    await waitFor(() => expect(result.current.state).toBe('error'));
    const before = calls.filter((u) => u.pathname.endsWith('/energy/average')).length;
    fail = false;
    act(() => {
      if (result.current.state === 'error') result.current.retry();
    });
    await waitFor(() => expect(result.current.state).toBe('ready'));
    expect(calls.filter((u) => u.pathname.endsWith('/energy/average')).length).toBeGreaterThan(
      before,
    );
  });

  it('keeps one object while ready, however often it re-renders (the view and charts are not rebuilt)', async () => {
    stub(() => json({ unit: 'day', dataUnits: 3, periodUnits: 30, estimatedMinutes: 0 }));
    const { result, rerender } = render(client());
    await waitFor(() => expect(result.current.state).toBe('ready'));
    const first = result.current;
    rerender();
    rerender();
    expect(result.current).toBe(first);
  });

  it('a request that is too big says so in plain words and offers no retry', async () => {
    const calls = stub(() =>
      json(
        {
          statusCode: 400,
          error: 'Bad Request',
          message:
            'This selection is too big for one report. Choose a shorter period or fewer areas.',
          details: { code: 'too_big' },
        },
        400,
      ),
    );
    const { result } = render(client());
    await waitFor(() => expect(result.current.state).toBe('error'));
    const r = result.current;
    if (r.state !== 'error') throw new Error('expected error');
    expect(r.tooBig).toContain('too big for one report');
    expect(r.tooBig).toContain('shorter period or fewer areas');
    expect(calls.filter((u) => u.pathname.endsWith('/energy/average')).length).toBe(1);
  });

  it('any other failure has no too-big text (so the screen offers Try again)', async () => {
    stub(() => json({ message: 'boom' }, 500));
    const { result } = render(client());
    await waitFor(() => expect(result.current.state).toBe('error'));
    expect(result.current.state === 'error' && result.current.tooBig).toBe(null);
  });
});
