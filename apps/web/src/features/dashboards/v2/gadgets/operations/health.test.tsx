import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { gadgetDoc, stubApi } from '@/features/dashboards/gadgets/test-utils';
import { resolveGadgetSources } from '@/features/dashboards/gadgets/registry';
import { FleetHealthBody } from './HealthBodies';

// jsdom has no canvas: the chart says only whether it was asked for value labels
vi.mock('./chart', () => ({
  Fill: ({ data }: { data: { labels?: boolean } }) => (
    <div data-testid="chart">{data.labels === false ? 'no labels' : 'labels'}</div>
  ),
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Data Health by Meter', () => {
  it('words the online count like every other tile (D5) and a long silence by the horizon (B1)', async () => {
    const meter = (id: string, online: boolean) => ({
      id,
      name: id,
      online,
      last_seen: null,
      values: {},
      today_kwh: null,
      today_complete: false,
    });
    const noData = {
      since: '2026-01-01T00:00:00Z',
      cause: 'no_meter_replies',
      message: 'Collector running, no meter replies (RS-485/gateway/setup)',
      overLookback: true,
    };
    stubApi({
      '/sites': () => [{ id: 's1', name: 'S' }],
      // 'c' has no analog tags, so data health does not list it; it still counts, as on the other tiles
      '/devices': () => ['a', 'b', 'c'].map((id) => ({ id, name: id, enabled: true })),
      '/overview': () => ({
        generated_at: '',
        devices: [meter('a', true), meter('b', false), meter('c', false)],
      }),
      '/data-health': () => ({
        pct: 50,
        goodSlots: 1,
        expectedSlots: 2,
        devices: [
          {
            id: 'a',
            pct: 100,
            lastGood: null,
            note: 'Meter replaced on 10 Mar 05:30: old by a.',
          },
          { id: 'b', pct: 0, lastGood: null, noData },
        ],
      }),
    });
    const doc = gadgetDoc({ type: 'fleet_health', title: 'Meters online' });
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <MemoryRouter>
          <FleetHealthBody
            doc={doc}
            period={doc.period ?? null}
            maximized={false}
            sources={resolveGadgetSources(doc.sources, undefined, { allMeters: true })}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText('Meters online 1/3')).toBeInTheDocument();
    expect(screen.getByText('No data received in the last 30 days')).toBeInTheDocument();
    // a replaced meter's place says so (F-11)
    const note = screen.getByText('Meter replaced on 10 Mar 05:30: old by a.');
    // the lists under the chart scroll in one region that the keyboard reaches, so that they never push the chart away
    const region = screen.getByRole('group', { name: 'Notes on meters' });
    expect(region).toHaveClass('op-hl-notes');
    expect(region).toHaveAttribute('tabindex', '0');
    expect(region).toContainElement(note);
    expect(region).toContainElement(screen.getByText('No data received in the last 30 days'));
  });
});

function renderCard(meters: number) {
  const ids = Array.from({ length: meters }, (_, i) => `m${i}`);
  stubApi({
    '/sites': () => [{ id: 's1', name: 'S' }],
    '/devices': () => ids.map((id) => ({ id, name: id, enabled: true })),
    '/overview': () => ({ generated_at: '', devices: [] }),
    '/data-health': () => ({
      pct: 90,
      goodSlots: 9,
      expectedSlots: 10,
      devices: ids.map((id) => ({ id, pct: 90, lastGood: null })),
    }),
  });
  const doc = gadgetDoc({ type: 'fleet_health', title: 'Data Health by Meter' });
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter>
        <FleetHealthBody
          doc={doc}
          period={doc.period ?? null}
          maximized={false}
          sources={resolveGadgetSources(doc.sources, undefined, { allMeters: true })}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('Data Health by Meter, value labels over the bars', () => {
  it.each([
    ['a tall card shows them', 400, 20, 'labels'],
    ['a low card with many meters hides them', 160, 20, 'no labels'],
    ['a low card with few meters shows them', 160, 5, 'labels'],
    ['bars 12 px apart keep them', 44 + 20 * 12, 20, 'labels'],
    ['bars just under 12 px apart lose them', 44 + 20 * 12 - 1, 20, 'no labels'],
  ])('%s', async (_what, height, meters, shown) => {
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(height);
    renderCard(meters);
    await waitFor(() => expect(screen.getByTestId('chart').textContent).toBe(shown));
  });

  it('follows the card as it is resized, and stops when the card goes', async () => {
    let height = 400;
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => height);
    // says a new size only for what it was asked to watch, as the browser does
    const watched = new Map<Element, () => void>();
    const disconnect = vi.fn(() => watched.clear());
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private readonly changed: () => void) {}
        observe(el: Element) {
          watched.set(el, this.changed);
        }
        disconnect = disconnect;
      },
    );
    const view = renderCard(20);
    await waitFor(() => expect(screen.getByTestId('chart').textContent).toBe('labels'));
    height = 160;
    act(() => watched.forEach((changed) => changed()));
    expect(screen.getByTestId('chart').textContent).toBe('no labels');
    expect(disconnect).not.toHaveBeenCalled();
    view.unmount();
    expect(disconnect).toHaveBeenCalled();
  });
});
