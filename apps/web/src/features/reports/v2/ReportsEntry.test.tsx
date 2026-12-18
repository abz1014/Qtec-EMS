import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { DEFAULT_CALENDAR_RULE } from '@qtech-ems/contracts';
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
