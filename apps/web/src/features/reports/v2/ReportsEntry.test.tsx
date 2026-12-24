import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DEFAULT_CALENDAR_RULE, SUB_HOUR_DAY_START_MESSAGE } from '@qtech-ems/contracts';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ReportsEntry } from './ReportsEntry';

vi.mock('@/app/auth', () => ({
  useAuth: () => ({ can: () => true, me: { user: { displayName: 'Engineer' } } }),
}));

const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });

let go: (to: string) => void = () => {};
function Nav() {
  const nav = useNavigate();
  go = (to) => nav(to);
  return null;
}

afterEach(() => vi.unstubAllGlobals());

describe('Generate before the site calendar has loaded', () => {
  it('waits for the calendar, then asks for the period from the site day start', async () => {
    const asked: string[] = [];
    let release: () => void = () => {};
    const calendar = new Promise<void>((r) => (release = r));
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input), 'http://x');
        if (url.pathname.endsWith('/sites')) return json([{ id: 'showcase', name: 'Plant' }]);
        if (url.pathname.endsWith('/production-calendar')) {
          await calendar;
          return json({
            siteId: 'showcase',
            timeZone: 'Asia/Karachi',
            rules: [
              {
                ...DEFAULT_CALENDAR_RULE,
                dayStart: '07:00',
                shifts: [{ name: 'A', start: '07:00', lengthMinutes: 1440 }],
              },
            ],
          });
        }
        if (url.pathname.endsWith('/energy/nodes')) {
          asked.push(url.searchParams.get('from') ?? '');
          return new Promise<Response>(() => undefined);
        }
        return json({}, 500);
      }),
    );
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/reports/energy-usage']}>
          <ReportsEntry />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    fireEvent.change(await screen.findByRole('combobox', { name: 'Period preset' }), {
      target: { value: 'this_week' },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Generate report' }));
    await act(() => new Promise((r) => setTimeout(r, 50)));
    // nothing has started: the parameter card is still there and no energy was asked for
    expect(screen.getByRole('button', { name: 'Generate report' })).toBeTruthy();
    expect(asked).toEqual([]);
    await act(async () => release());
    expect(await screen.findByText('Generating report…')).toBeTruthy();
    await waitFor(() => expect(asked.length).toBeGreaterThan(0));
    // a day start of 07:00, which only the loaded calendar can give (the default is 06:00)
    expect(asked[0]).toContain('T07:00');
  });
});

describe('Reports tab template switch', () => {
  it('a run started under Energy Usage is never shown, or sent to the server, under another template', async () => {
    let previews = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const p = new URL(String(input), 'http://x').pathname;
        if (p.endsWith('/reports/preview') && init?.method === 'POST') previews++;
        if (p.endsWith('/sites')) return json([{ id: 'showcase', name: 'Plant' }]);
        // the site calendar the period is cut on (F-1c); the energy answer never comes, so the report stays "Generating"
        if (p.endsWith('/production-calendar'))
          return json({
            siteId: 'showcase',
            timeZone: 'Asia/Karachi',
            rules: [DEFAULT_CALENDAR_RULE],
          });
        if (p.endsWith('/energy/nodes')) return new Promise<Response>(() => undefined);
        return json({}, 500);
      }),
    );
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/reports/energy-usage']}>
          <Nav />
          <ReportsEntry />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Generate report' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Generating report');
    act(() => go('/reports/demand-mdi'));
    expect(await screen.findByRole('button', { name: 'Generate report' })).toBeTruthy();
    await new Promise((r) => setTimeout(r, 50));
    expect(previews).toBe(0);
  });
});

describe('a day start that is not a whole hour', () => {
  it('the Energy Usage report says why, instead of generating for ever', async () => {
    const asked: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const p = new URL(String(input), 'http://x').pathname;
        if (p.endsWith('/sites')) return json([{ id: 'showcase', name: 'Plant' }]);
        if (p.endsWith('/production-calendar'))
          return json({
            siteId: 'showcase',
            timeZone: 'Asia/Karachi',
            rules: [
              {
                ...DEFAULT_CALENDAR_RULE,
                dayStart: '06:30',
                shifts: [{ name: 'A', start: '06:30', lengthMinutes: 1440 }],
              },
            ],
          });
        if (p.endsWith('/energy/nodes')) asked.push(p);
        return json({}, 500);
      }),
    );
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/reports/energy-usage']}>
          <ReportsEntry />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    fireEvent.change(await screen.findByRole('combobox', { name: 'Period preset' }), {
      target: { value: 'this_week' },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Generate report' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(SUB_HOUR_DAY_START_MESSAGE);
    expect(screen.queryByText('Generating report…')).toBeNull();
    expect(asked).toEqual([]);
  });
});
