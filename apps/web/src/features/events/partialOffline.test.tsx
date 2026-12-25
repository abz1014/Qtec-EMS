import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, renderHook, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { eventsCsv, eventsFromFeed } from '@/features/alarms/v2/events';
import { useEventsDetail } from '@/features/dashboards/detail/views/eventsDetail';
import type { DetailCtx } from '@/features/dashboards/detail/types';
import { buildRecentEvents } from '@/features/dashboards/gadgets/RecentEvents';
import { commTimeline } from '@/features/dashboards/v2/gadgets/operations/model';
import { LogsTab } from '@/features/diagrams/device/LogsTab';
import { EventsPage } from './EventsPage';
import { groupRuns, kindMeta } from './model';

const NOW = Date.UTC(2026, 11, 2, 12);
const ev = (n: number, detail: Record<string, unknown>) => ({
  id: `id-${n}`,
  time: new Date(NOW - n * 60_000).toISOString(),
  deviceId: 'a',
  kind: 'partial_read_restored',
  detail,
});
const dead = ev(1, { reason: 'offline' });
const well = ev(2, {});
const TEXT = 'Partial read ended: the meter went offline';
const GOOD = 'All registers reading';

const json = (b: unknown) =>
  new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } });

function providers() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) =>
      new URL(String(input), 'http://localhost').pathname.endsWith('/devices')
        ? json([
            {
              id: 'a',
              name: 'Main Incomer',
              template: 't',
              unit_id: 1,
              connection: 'c',
              enabled: true,
            },
          ])
        : json({ items: [dead], nextCursor: null }),
    ),
  );
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>
      <MemoryRouter>{children}</MemoryRouter>
    </QueryClientProvider>
  );
}
afterEach(() => vi.unstubAllGlobals());

describe('a partial read that ends because the meter went offline', () => {
  it('has a neutral mark and says so; the real all-clear is unchanged', () => {
    const m = kindMeta(dead.kind, dead.detail);
    expect(m).toMatchObject({ label: TEXT, severity: 'info' });
    expect(m.hint).not.toMatch(/answers again/);
    expect(kindMeta(well.kind, well.detail)).toMatchObject({ label: GOOD, severity: 'good' });
  });

  it('is not folded into a run with a real all-clear', () => {
    expect(groupRuns([dead, well])).toHaveLength(2);
  });

  it('the alarm events list and its file', () => {
    const list = eventsFromFeed([dead]);
    expect(list[0]).toMatchObject({ dot: '', text: `${TEXT} (a)` });
    expect(eventsCsv(list)[0]![2]).toBe(`${TEXT} (a)`);
  });

  it('the communication timeline', () => {
    const [row] = commTimeline([], [dead], NOW, { from: NOW - 3600_000, to: NOW });
    expect(row!.text).toBe(TEXT);
  });

  it('the recent events gadget', () => {
    const { rows } = buildRecentEvents([dead], new Map(), null, 5);
    expect(rows[0]).toMatchObject({ label: TEXT, severity: 'info' });
  });

  it('the classic device log', async () => {
    render(<LogsTab id="a" />, { wrapper: providers() });
    expect(await screen.findByText(TEXT)).toBeInTheDocument();
    expect(screen.queryByText(GOOD)).not.toBeInTheDocument();
  });

  it('the events page', async () => {
    render(<EventsPage />, { wrapper: providers() });
    const row = await screen.findByRole('button', { name: new RegExp(TEXT) });
    expect(row).toHaveTextContent('Info');
    expect(row).not.toHaveTextContent('Recovered');
  });

  it('the events detail view and its table', async () => {
    const d = {
      ctx: { deviceIds: null },
      period: {
        current: { from: NOW - 3600_000, to: NOW, label: 'Today' },
        now: NOW,
        grain: 'hour',
        buckets: [NOW - 3600_000],
      },
    } as unknown as DetailCtx;
    const { result } = renderHook(() => useEventsDetail(d), { wrapper: providers() });
    await waitFor(() => expect(result.current.state).toBe('ready'));
    const r = result.current as unknown as { data: { table: { rows: unknown[][] } } };
    expect(r.data.table.rows[0]!.slice(1, 4)).toEqual([TEXT, 'Main Incomer', 'Info']);
  });
});
