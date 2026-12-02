import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
      <EventsPage />
    </QueryClientProvider>,
  );
}
afterEach(() => vi.unstubAllGlobals());
const eventCalls = () => calls.filter((u) => u.pathname.endsWith('/events'));

describe('EventsPage', () => {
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
    expect(within(screen.getByRole('list')).getAllByText('Communication lost')).toHaveLength(2);
    expect(eventCalls().at(-1)!.searchParams.get('cursor')).toBe('c1');
    expect(screen.queryByRole('button', { name: 'Load older events' })).not.toBeInTheDocument();
  });

  it('sends meter and kind filters to the API and restarts paging', async () => {
    setup(() => ({ items: [mk(0, 'comm_fail')], nextCursor: null }));
    await screen.findByRole('list');
    await screen.findByRole('option', { name: 'HVAC Plant' });
    fireEvent.change(screen.getByLabelText('Meter'), { target: { value: 'b' } });
    fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'comm_fail' } });
    await waitFor(() => {
      const last = eventCalls().at(-1)!;
      expect(last.searchParams.get('deviceId')).toBe('b');
      expect(last.searchParams.get('kind')).toBe('comm_fail');
      expect(last.searchParams.get('cursor')).toBeNull();
    });
  });

  it('expands an event to pretty-printed JSON detail', async () => {
    setup(() => ({ items: [mk(0, 'comm_fail')], nextCursor: null }));
    const row = await screen.findByRole('button', { name: /Communication lost/ });
    expect(row).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(row);
    expect(row).toHaveAttribute('aria-expanded', 'true');
    const pre = screen.getByLabelText('Event detail');
    expect(pre.textContent).toBe(JSON.stringify({ reason: 'timeout', n: 0 }, null, 2));
  });

  it('renders unknown kinds without crashing', async () => {
    setup(() => ({ items: [mk(0, 'fan_stalled')], nextCursor: null }));
    const row = await screen.findByRole('button', { name: /Fan stalled/ });
    expect(within(row).getByText('Other')).toBeInTheDocument();
  });

  it('shows an empty state with a way out when filters match nothing', async () => {
    setup(() => ({ items: [], nextCursor: null }));
    expect(await screen.findByText('No events recorded yet')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'comm_fail' } });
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
        <EventsPage />
      </QueryClientProvider>,
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('db down');
  });
});
