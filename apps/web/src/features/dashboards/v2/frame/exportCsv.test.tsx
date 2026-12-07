import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { safeParseDashboardDoc, siteMidnight } from '@qtech-ems/contracts';
import { DashboardGrid } from './DashboardFrame';
import { getV2Gadget, registerV2Gadget } from '../gadgets/registry';

vi.mock('@/shared/hierarchy/useHierarchy', () => ({ useHierarchy: () => ({ data: undefined }) }));
const downloads = vi.hoisted(() => ({ calls: [] as unknown[][] }));
vi.mock('@/features/dashboards/gadgets/csv', async (orig) => ({
  ...(await orig<typeof import('@/features/dashboards/gadgets/csv')>()),
  downloadCsv: (...a: unknown[]) => downloads.calls.push(a),
}));

const NOW = siteMidnight(2026, 11, 3) + (21 * 60 + 16) * 60_000;

// TODO(D1-D4): once a v2 gadget body with toCsv is registered, add a Playwright download test in
// e2e/v2-dashboards.spec.ts (placeholders have no CSV, so Export CSV is disabled in the browser today).
describe('Export CSV', () => {
  it('passes the selected period (not the default) to toCsv', () => {
    const toCsv = vi.fn(() => ({ headers: ['a'], rows: [[1]], filename: 'x' }));
    getV2Gadget('heatmap'); // load the groups first: they register lazily and would replace the stub below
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
      <MemoryRouter>
        <DashboardGrid doc={doc} now={NOW} />
      </MemoryRouter>,
    );
    fireEvent.change(screen.getByRole('combobox', { name: 'Period' }), {
      target: { value: 'yesterday' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Gadget menu' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Export CSV' }));
    expect(toCsv).toHaveBeenLastCalledWith(expect.objectContaining({ period: 'yesterday' }));
    expect(downloads.calls).toHaveLength(1);
  });
});
