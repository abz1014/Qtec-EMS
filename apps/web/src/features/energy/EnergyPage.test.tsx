import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EnergyPage } from './EnergyPage';

vi.mock('@/design/charts/EChart', () => ({
  EChart: () => <div data-testid="chart" />,
}));

const devices = [
  { id: 'a', name: 'Main Incomer', template: 't', unit_id: 1, connection: 'c', enabled: true },
  { id: 'b', name: 'HVAC Plant', template: 't', unit_id: 2, connection: 'c', enabled: true },
];

function energyFor(url: URL) {
  const ids = url.searchParams.getAll('deviceId');
  const now = Date.now();
  const hour = Math.floor(now / 3_600_000) * 3_600_000;
  return {
    grain: url.searchParams.get('grain'),
    from: '',
    to: '',
    tags: ids.map((id, i) => ({
      deviceId: id,
      tagKey: url.searchParams.get('tagKey'),
      unit: 'Wh',
      series: [
        {
          ts: new Date(hour).toISOString(),
          energy: String(2000 * (i + 1)),
          nOk: 30,
          nGap: 0,
          nReset: 0,
          minutes: 30,
          expectedMinutes: 60,
          complete: false,
        },
      ],
    })),
  };
}

let calls: URL[] = [];
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });

function setup(handler?: (u: URL) => Response, search = '') {
  calls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const u = new URL(String(input), 'http://localhost');
      calls.push(u);
      if (handler) return handler(u);
      if (u.pathname.endsWith('/devices')) return json(devices);
      if (u.pathname.endsWith('/energy')) return json(energyFor(u));
      return json({}, 404);
    }),
  );
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[`/trends/energy${search}`]}>
        <EnergyPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => vi.useRealTimers());
afterEach(() => vi.unstubAllGlobals());

describe('EnergyPage', () => {
  it('loads all meters by default and shows totals, breakdown and the partial note', async () => {
    setup();
    await screen.findAllByTestId('chart');
    const energyCall = calls.find((u) => u.pathname.endsWith('/energy'))!;
    expect(energyCall.searchParams.getAll('deviceId').sort()).toEqual(['a', 'b']);
    expect(energyCall.searchParams.get('tagKey')).toBe('e_act_del');
    expect(energyCall.searchParams.get('grain')).toBe('hour');
    expect(energyCall.searchParams.get('from')).toMatch(/T00:00:00\+05:00$/);
    expect(await screen.findByText('Includes 1 partial bucket')).toBeInTheDocument();
    const table = screen.getByRole('table');
    expect(table).toHaveTextContent('Main Incomer');
    expect(table).toHaveTextContent('33.3%');
    expect(table).toHaveTextContent('66.7%');
    expect(table).toHaveTextContent('1 partial');
  });

  it('refetches for the selected meter and metric', async () => {
    setup();
    await screen.findAllByTestId('chart');
    fireEvent.click(screen.getByRole('button', { name: /HVAC Plant/ }));
    fireEvent.change(screen.getByLabelText('Metric'), { target: { value: 'e_react_del' } });
    await waitFor(() => {
      const last = calls.filter((u) => u.pathname.endsWith('/energy')).at(-1)!;
      expect(last.searchParams.getAll('deviceId')).toEqual(['a']);
      expect(last.searchParams.get('tagKey')).toBe('e_react_del');
    });
  });

  it('keeps at least one meter selected', async () => {
    setup();
    await screen.findAllByTestId('chart');
    const a = screen.getByRole('button', { name: /Main Incomer/ });
    const b = screen.getByRole('button', { name: /HVAC Plant/ });
    fireEvent.click(a);
    fireEvent.click(b);
    expect(b).toHaveAttribute('aria-pressed', 'true');
  });

  it('shows an empty state, not zeros, when nothing was recorded', async () => {
    setup((u) =>
      u.pathname.endsWith('/devices')
        ? json(devices)
        : json({ grain: 'hour', from: '', to: '', tags: [] }),
    );
    expect(await screen.findByText('No energy recorded in this range')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Export CSV/ })).toBeDisabled();
  });

  it('shows the API error with a retry', async () => {
    setup((u) =>
      u.pathname.endsWith('/devices')
        ? json(devices)
        : json({ statusCode: 400, error: 'Bad Request', message: 'span too long' }, 400),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('span too long');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('disables hourly grain for ranges over 62 days', async () => {
    setup();
    await screen.findAllByTestId('chart');
    fireEvent.click(screen.getByRole('radio', { name: 'Custom' }));
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-01-01' } });
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-12-01' } });
    expect(screen.getByRole('radio', { name: 'Hour' })).toBeDisabled();
  });

  it('preselects meters, period and metric from the link (a gadget detail opens Trends this way)', async () => {
    setup(undefined, '?preset=7d&meters=b&metric=e_react_del');
    expect(screen.getByRole('radio', { name: 'Last 7 days' })).toBeChecked();
    await waitFor(() => {
      const last = calls.filter((u) => u.pathname.endsWith('/energy')).at(-1)!;
      expect(last.searchParams.getAll('deviceId')).toEqual(['b']);
      expect(last.searchParams.get('tagKey')).toBe('e_react_del');
      expect(last.searchParams.get('grain')).toBe('day');
    });
  });

  it('takes a custom range from the link and ignores bad parameters', async () => {
    setup(undefined, '?preset=custom&from=2026-11-03&to=2026-11-09&metric=nope&meters=zzz');
    await waitFor(() => expect(calls.some((u) => u.pathname.endsWith('/energy'))).toBe(true));
    expect(screen.getByLabelText('From')).toHaveValue('2026-11-03');
    expect(screen.getByLabelText('To')).toHaveValue('2026-11-09');
    const last = calls.filter((u) => u.pathname.endsWith('/energy')).at(-1)!;
    expect(last.searchParams.get('tagKey')).toBe('e_act_del');
    expect(last.searchParams.getAll('deviceId').sort()).toEqual(['a', 'b']);
  });
});
