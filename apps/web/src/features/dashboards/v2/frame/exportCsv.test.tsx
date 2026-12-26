import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { safeParseDashboardDoc, siteMidnight } from '@qtech-ems/contracts';
import { DashboardGrid } from './DashboardFrame';
import { resetMockEnergyGuard } from '@/shared/api/mock/handlers/energyGuard';
import { backend, wrap } from '@/features/setup/testBackend';
import { registerV2Gadget, resetV2GadgetsForTest } from '../gadgets/registry';

const qc = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

vi.mock('@/shared/hierarchy/useHierarchy', () => ({
  useHierarchy: () => ({ data: undefined, isPending: false, isError: false }),
}));
const downloads = vi.hoisted(() => ({ calls: [] as unknown[][] }));
vi.mock('@/features/dashboards/gadgets/csv', async (orig) => ({
  ...(await orig<typeof import('@/features/dashboards/gadgets/csv')>()),
  downloadCsv: (...a: unknown[]) => downloads.calls.push(a),
}));

const NOW = siteMidnight(2026, 11, 3) + (21 * 60 + 16) * 60_000;

// TODO(D1-D4): once a v2 gadget body with toCsv is registered, add a Playwright download test in
// e2e/v2-dashboards.spec.ts (placeholders have no CSV, so Export CSV is disabled in the browser today).
describe('Export CSV', () => {
  afterEach(() => resetV2GadgetsForTest()); // the stub below must not leak into other tests
  it('passes the selected period (not the default) to toCsv', () => {
    const toCsv = vi.fn(() => ({ headers: ['a'], rows: [[1]], filename: 'x' }));
    registerV2Gadget({ type: 'heatmap', Body: () => <div>body</div>, toCsv });
    const doc = safeParseDashboardDoc({
      id: 'd',
      name: 'D',
      schemaVersion: 1,
      gadgets: [
        {
          id: 'g1',
          type: 'heatmap',
          title: 'Heat',
          span: 6,
          period: 'today',
          periods: ['today', 'yesterday'],
        },
      ],
    }).data!;
    render(
      <QueryClientProvider client={qc()}>
        <MemoryRouter>
          <DashboardGrid doc={doc} now={NOW} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    fireEvent.change(screen.getByRole('combobox', { name: 'Period' }), {
      target: { value: 'yesterday' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Gadget menu' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Export CSV' }));
    expect(toCsv).toHaveBeenLastCalledWith(expect.objectContaining({ period: 'yesterday' }));
    expect(downloads.calls).toHaveLength(1);
  });

  it('keeps the held note in the CSV after the card was maximised and closed', async () => {
    resetMockEnergyGuard();
    downloads.calls.length = 0;
    registerV2Gadget({
      type: 'ranking',
      Body: () => <div>body</div>,
      toCsv: () => ({ headers: ['a', 'b'], rows: [[1, 2]], filename: 'x' }),
    });
    const doc = safeParseDashboardDoc({
      id: 'd',
      name: 'D',
      schemaVersion: 1,
      gadgets: [{ id: 'g1', type: 'ranking', title: 'Rank', span: 6, period: 'last_7d' }],
    }).data!;
    const { qc } = backend('engineer');
    wrap(qc, <DashboardGrid doc={doc} />);
    await screen.findByTestId('held-note');
    fireEvent.click(screen.getByRole('button', { name: 'Maximize' }));
    await waitFor(() => expect(screen.getAllByTestId('held-note')).toHaveLength(2));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.getAllByTestId('held-note')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Gadget menu' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Export CSV' }));
    expect(JSON.stringify(downloads.calls)).toContain(
      'Energy held for review when this file was made',
    );
    vi.unstubAllGlobals();
  });
});
