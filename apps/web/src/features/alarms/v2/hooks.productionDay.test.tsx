import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CALENDAR_RULE } from '@qtech-ems/contracts';
import { ALARMS_PAGES, DEFAULT_TOOLBAR, buildListQuery, historyFrom } from './model';
import { useAlarmList } from './hooks';

// F-1b: "This week" and "This month" of the alarm history start at the production day start (06:00), not midnight.
const NOW = Date.parse('2026-12-03T22:00:00Z'); // 03:00 PKT on Fri 4 Dec
const cut = { rules: [DEFAULT_CALENDAR_RULE], timeZone: 'Asia/Karachi' };
const history = ALARMS_PAGES.find((p) => p.id === 'history')!;
const active = ALARMS_PAGES.find((p) => p.id === 'active')!;

afterEach(() => vi.unstubAllGlobals());

describe('alarm history periods on the production day', () => {
  it('historyFrom: this week and this month start at 06:00, the rolling ones do not move', () => {
    expect(new Date(historyFrom('this_week', NOW, cut)!).toISOString()).toBe(
      '2026-11-30T01:00:00.000Z',
    );
    // Fri 4 Dec 03:00 is still Thu 3 Dec's production day; the month began on 1 Dec at 06:00 (01:00 UTC)
    expect(new Date(historyFrom('this_month', NOW, cut)!).toISOString()).toBe(
      '2026-12-01T01:00:00.000Z',
    );
    expect(historyFrom('last_24h', NOW, cut)).toBe(NOW - 86_400_000);
    // without the calendar: site midnight, as before
    expect(new Date(historyFrom('this_week', NOW)!).toISOString()).toBe('2026-11-29T19:00:00.000Z');
  });

  it('buildListQuery carries it', () => {
    const q = buildListQuery(
      history,
      { ...DEFAULT_TOOLBAR, period: 'this_week' },
      NOW,
      undefined,
      cut,
    );
    expect(q.from).toBe('2026-11-30T01:00:00.000Z');
  });
});

function listCalls(page: typeof history) {
  const calls: URL[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const u = new URL(String(input), 'http://localhost');
      calls.push(u);
      const body = u.pathname.endsWith('/alarms') ? { items: [], nextCursor: null } : {};
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }),
  );
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      {children}
    </QueryClientProvider>
  );
  const { result } = renderHook(
    () => useAlarmList(page, { ...DEFAULT_TOOLBAR, period: 'this_week' }, NOW),
    { wrapper },
  );
  return { calls, result };
}

describe('useAlarmList and the calendar', () => {
  it('the history page asks from Monday 06:00', async () => {
    const { calls, result } = listCalls(history);
    await waitFor(() => expect(result.current.data).toBeDefined());
    const list = calls.find((u) => u.pathname.endsWith('/alarms'))!;
    expect(list.searchParams.get('from')).toBe('2026-11-30T01:00:00.000Z');
  });

  it('the other pages do not load the calendar at all', async () => {
    const { calls, result } = listCalls(active);
    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(calls.some((u) => u.pathname.includes('production-calendar'))).toBe(false);
    expect(calls.some((u) => u.pathname.endsWith('/sites'))).toBe(false);
  });
});
