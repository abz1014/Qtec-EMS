import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventsPage } from './EventsPage';

const devices = [
  { id: 'a', name: 'Main Incomer', template: 't', unit_id: 1, connection: 'c', enabled: true },
  { id: 'b', name: 'HVAC Plant', template: 't', unit_id: 2, connection: 'c', enabled: true },
];

const mk = (n: number, kind: string, deviceId: string | null = 'a') => ({
  id: `id-${n}`,
  time: new Date(Date.UTC(2026, 11, 2, 10, 0, 0) - n * 60_000).toISOString(),
  deviceId,
  kind,
  detail: { reason: 'timeout', n },
});

const json = (b: unknown) =>
  new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } });

let calls: URL[] = [];
function setup(events: (u: URL) => unknown) {
  calls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const u = new URL(String(input), 'http://localhost');
      calls.push(u);
      return u.pathname.endsWith('/devices') ? json(devices) : json(events(u));
    }),
  );
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <EventsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
afterEach(() => vi.unstubAllGlobals());
const eventCalls = () => calls.filter((u) => u.pathname.endsWith('/events'));

describe('EventsPage', () => {
  it('hides the all-clear the collector sends at its own start', async () => {
    setup(() => ({
      items: [
        { ...mk(0, 'partial_read_restored'), detail: { start: true } },
        mk(1, 'comm_fail', 'b'),
      ],
      nextCursor: null,
    }));
    const list = within(await screen.findByRole('list'));
    expect(list.getByText('Communication lost')).toBeInTheDocument();
    expect(list.queryByText('All registers reading')).not.toBeInTheDocument();
  });

  it('lists events with kind labels, meter names and Karachi time', async () => {
    setup(() => ({
      items: [mk(0, 'comm_fail'), mk(1, 'comm_restored', 'b'), mk(2, 'service_start', null)],
      nextCursor: null,
    }));
    const list = within(await screen.findByRole('list'));
    expect(list.getByText('Communication lost')).toBeInTheDocument();
    expect(list.getByText('Back online')).toBeInTheDocument();
    await waitFor(() => expect(list.getByText('HVAC Plant')).toBeInTheDocument());
    expect(list.getByText('Whole site')).toBeInTheDocument();
    expect(screen.getByText('15:00:00')).toBeInTheDocument(); // 10:00Z in PKT
    expect(screen.getByText("That's every event for this selection.")).toBeInTheDocument();
  });

  it('pages with the cursor and appends older events', async () => {
    setup((u) =>
      u.searchParams.get('cursor') === 'c1'
        ? { items: [mk(2, 'counter_reset')], nextCursor: null }
        : { items: [mk(0, 'comm_fail'), mk(1, 'comm_fail')], nextCursor: 'c1' },
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Load older events' }));
    expect(await screen.findByText('Counter reset')).toBeInTheDocument();
    expect(
      await screen.findByRole('button', { name: /Communication lost ×2/ }),
    ).toBeInTheDocument();
    expect(eventCalls().at(-1)!.searchParams.get('cursor')).toBe('c1');
    expect(screen.queryByRole('button', { name: 'Load older events' })).not.toBeInTheDocument();
  });

  it('sends meter and type filters to the API and restarts paging', async () => {
    setup(() => ({ items: [mk(0, 'comm_fail')], nextCursor: null }));
    await screen.findByRole('list');
    fireEvent.click(await screen.findByRole('button', { name: 'HVAC Plant' }));
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Type' })).getByRole('button', {
        name: 'Communication lost',
      }),
    );
    await waitFor(() => {
      const last = eventCalls().at(-1)!;
      expect(last.searchParams.get('deviceId')).toBe('b');
      expect(last.searchParams.get('kind')).toBe('comm_fail');
      expect(last.searchParams.get('cursor')).toBeNull();
    });
  });

  it('shows plain-language cause and action, never raw detail or file paths', async () => {
    setup(() => ({
      items: [
        { ...mk(0, 'comm_fail'), detail: { reason: 'timeout', path: 'C:\\ProgramData\\x.json' } },
      ],
      nextCursor: null,
    }));
    const row = within(await screen.findByRole('list')).getByRole('button', {
      name: /Communication lost/,
    });
    expect(row).toHaveTextContent('Link timeouts — check the gateway cable.');
    fireEvent.click(row);
    expect(row).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText(/What to do: Check the gateway cable/)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/ProgramData|\.json|"reason"/);
  });

  it('links an expanded event to the trend, centred on its time', async () => {
    setup(() => ({ items: [mk(0, 'comm_fail')], nextCursor: null }));
    const row = within(await screen.findByRole('list')).getByRole('button', {
      name: /Communication lost/,
    });
    fireEvent.click(row);
    const link = screen.getByRole('link', { name: /View trend/ });
    const u = new URL(link.getAttribute('href')!, 'http://x');
    expect(u.pathname).toBe('/trends/power');
    expect(u.searchParams.get('at')).toBeTruthy();
    expect(u.searchParams.get('meters')).toBeTruthy();
  });

  it('groups repeats of the same event on one meter into one expandable row', async () => {
    setup(() => ({
      items: [mk(0, 'comm_fail'), mk(5, 'comm_fail'), mk(10, 'comm_fail'), mk(20, 'comm_restored')],
      nextCursor: null,
    }));
    const row = within(await screen.findByRole('list')).getByRole('button', {
      name: /Communication lost ×3/,
    });
    expect(row).toHaveTextContent('14:50–15:00');
    expect(screen.queryByRole('list', { name: 'Occurrences' })).not.toBeInTheDocument();
    fireEvent.click(row);
    expect(
      within(screen.getByRole('list', { name: 'Occurrences' })).getAllByRole('listitem'),
    ).toHaveLength(3);
    expect(screen.getAllByRole('button', { name: /Back online/ })).toHaveLength(2); // chip + row
  });

  it('filters by period on the loaded events', async () => {
    setup(() => ({ items: [mk(0, 'comm_fail')], nextCursor: null }));
    await screen.findByRole('list');
    fireEvent.click(screen.getByRole('button', { name: 'Last hour' })); // events are from 2026-12-02: older than an hour
    expect(await screen.findByText('No events match these filters')).toBeInTheDocument();
  });

  it('shows when the list was last refreshed', async () => {
    setup(() => ({ items: [mk(0, 'comm_fail')], nextCursor: null }));
    expect(await screen.findByText(/Updated /)).toBeInTheDocument();
  });

  it('renders unknown kinds without crashing', async () => {
    setup(() => ({ items: [mk(0, 'fan_stalled')], nextCursor: null }));
    const row = within(await screen.findByRole('list')).getByRole('button', {
      name: /Fan stalled/,
    });
    expect(within(row).getByText('Other')).toBeInTheDocument();
  });

  it('shows an empty state with a way out when filters match nothing', async () => {
    setup(() => ({ items: [], nextCursor: null }));
    expect(await screen.findByText('No events recorded yet')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Last hour' }));
    expect(await screen.findByText('No events match these filters')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Clear filters' })).toBeInTheDocument();
  });

  it('shows an error state', async () => {
    calls = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) =>
        String(input).includes('/devices')
          ? json(devices)
          : new Response(JSON.stringify({ statusCode: 500, error: 'x', message: 'db down' }), {
              status: 500,
            }),
      ),
    );
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <MemoryRouter>
          <EventsPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('db down');
  });
});
