import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, renderHook, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useEventsDetail } from '@/features/dashboards/detail/views/eventsDetail';
import type { DetailCtx } from '@/features/dashboards/detail/types';
import { LogsTab } from '@/features/diagrams/device/LogsTab';

const NOW = Date.UTC(2026, 11, 2, 12);
const ev = (n: number, kind: string, detail: Record<string, unknown> = {}) => ({
  id: `id-${n}`,
  time: new Date(NOW - n * 60_000).toISOString(),
  deviceId: 'a',
  kind,
  detail,
});
// the collector's all-clear at its own start next to a real event
const items = [ev(1, 'partial_read_restored', { start: true }), ev(2, 'partial_read')];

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
        : json({ items, nextCursor: null }),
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

describe('the all-clear of a collector start is in no event list', () => {
  it('the classic device log', async () => {
    render(<LogsTab id="a" />, { wrapper: providers() });
    expect(await screen.findByText('Partial read')).toBeInTheDocument();
    expect(screen.queryByText('All registers reading')).not.toBeInTheDocument();
  });

  it('the events detail view', async () => {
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
    // (React's own links back to the tree are left out)
    const shown = JSON.stringify(result.current, (k, v: unknown) =>
      k.startsWith('_') ? undefined : v,
    );
    expect(shown).toContain('Partial read');
    expect(shown).not.toContain('All registers reading');
  });
});
