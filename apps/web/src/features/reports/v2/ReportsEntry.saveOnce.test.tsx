import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '@/app/auth';
import { backend } from '@/features/setup/testBackend';
import { ReportsEntry } from './ReportsEntry';

// jsdom has no canvas: a real chart throws when it is taken down
vi.mock('@/design/charts', async (orig) => ({
  ...(await orig<typeof import('@/design/charts')>()),
  EChart: () => <div data-testid="chart" />,
}));

afterEach(() => vi.unstubAllGlobals());

describe('saving a report', () => {
  // built here (energy) and built by the server: two different Save paths
  it.each(['energy-usage', 'demand-mdi'])('%s: a double click stores one report', async (slug) => {
    const { qc, calls } = backend('engineer');
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={[`/reports/${slug}`]}>
          <AuthProvider>
            <ReportsEntry />
          </AuthProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Generate report' }));
    await screen.findByRole('button', { name: 'Print' });
    // the energy report's cost has answered: Save then goes straight out
    await act(() => new Promise((r) => setTimeout(r, 300)));
    const save = screen.getByRole('button', { name: 'Save' });
    await act(async () => {
      fireEvent.click(save);
      fireEvent.click(save);
    });
    await screen.findByText('Saved to Saved Reports.');
    expect(calls.filter((c) => c.method === 'POST' && c.path === '/library/items')).toHaveLength(1);
  });
});
