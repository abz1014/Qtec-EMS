import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { NOW, energyResponse, stubApi } from '@/features/dashboards/gadgets/test-utils';
import { testHierarchy } from '@/shared/hierarchy/fixtures';
import { EnergyByMeter } from './EnergyByMeter';
import { stackSources } from './stack';

vi.mock('@/design/charts', async (orig) => ({
  ...(await orig<typeof import('@/design/charts')>()),
  EChart: () => <div data-testid="chart" />,
}));

describe('Energy by Meter with a meter that has no reading (F-10)', () => {
  it('shows a dash for it, never 0 kWh, and the note that names it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    const h = testHierarchy();
    const sources = stackSources(h);
    const dead = sources[0]!;
    const meter = h.nodes.find((n) => n.deviceId === dead.deviceIds[0])!;
    stubApi({
      '/sites': () => [{ id: 's', name: 'Site' }],
      '/hierarchy': () => h,
      '/energy/nodes': (u) =>
        energyResponse(u, (_t, id) => (dead.deviceIds.includes(id) ? null : 1000)),
    });
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <MemoryRouter>
          <EnergyByMeter />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const note = await screen.findByTestId('coverage-note');
    expect(note.textContent).toContain(meter.name);
    const entry = screen
      .getAllByText(dead.label)
      .map((e) => e.parentElement!.textContent)
      .join(' ');
    expect(entry).toMatch(/-(\s|$)/);
    expect(entry).not.toContain('0 kWh');
  });
});
