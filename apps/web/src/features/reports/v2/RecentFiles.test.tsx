import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RecentFiles } from './RecentFiles';

const json = (b: unknown) =>
  new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } });
const base = {
  siteId: 's',
  template: 'demand_mdi',
  params: {},
  format: 'pdf',
  error: null,
  requestedBy: 'u1',
  requestedByName: 'Ayesha Khan',
  requestedAt: '2026-12-08T13:48:00.000Z',
  startedAt: null,
  finishedAt: null,
  fileName: null,
  fileSize: null,
};

function show(runs: unknown[]) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const p = new URL(String(input), 'http://x').pathname;
      if (p.endsWith('/reports/runs')) return json(runs);
      if (p.endsWith('/reports/templates'))
        return json([{ id: 'demand_mdi', formats: ['csv'], retentionDays: 30 }]);
      return json({});
    }),
  );
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <RecentFiles />
    </QueryClientProvider>,
  );
}

afterEach(() => vi.unstubAllGlobals());

describe('Recent files', () => {
  it('is not rendered when the user has no run', async () => {
    const { container } = show([]);
    await new Promise((r) => setTimeout(r, 50));
    expect(container.innerHTML).toBe('');
  });

  it('lists the runs with the columns, the error of a failed one and the retention note', async () => {
    show([
      {
        ...base,
        id: 'a',
        status: 'done',
        fileName: 'demand-mdi-2026-11-04.pdf',
        fileSize: 18_432,
      },
      { ...base, id: 'b', status: 'failed', format: 'xlsx', error: 'No data for this period.' },
    ]);
    const table = await screen.findByRole('table', { name: 'Recent files' });
    expect(Array.from(table.querySelectorAll('th')).map((h) => h.textContent)).toEqual([
      'Name',
      'Format',
      'Status',
      'Requested by',
      'Requested at (PKT)',
      'Size',
      'Download',
    ]);
    expect(table.textContent).toContain('demand-mdi-2026-11-04.pdf');
    expect(table.textContent).toContain('18.0 KB');
    expect(table.textContent).toContain('Failed: No data for this period.');
    expect(screen.getByRole('button', { name: 'Download demand-mdi-2026-11-04.pdf' })).toBeTruthy();
    expect(await screen.findByText('Files are kept for 30 days.')).toBeTruthy();
  });
});
