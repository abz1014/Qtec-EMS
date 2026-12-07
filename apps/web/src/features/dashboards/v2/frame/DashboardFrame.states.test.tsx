import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { safeParseDashboardDoc, siteMidnight, type DashboardDoc } from '@qtech-ems/contracts';
import { DashboardGrid } from './DashboardFrame';
import { registerV2Gadget } from '../gadgets/registry';

const qc = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

const hier = vi.hoisted(() => ({
  state: { data: undefined as unknown, isPending: false, isError: false },
}));
vi.mock('@/shared/hierarchy/useHierarchy', () => ({ useHierarchy: () => hier.state }));
vi.mock('../gadgets/summary', () => ({ register: () => {} }));
vi.mock('../gadgets/plant', () => ({ register: () => {} }));
vi.mock('../gadgets/operations', () => ({ register: () => {} }));
vi.mock('../gadgets/energy', () => ({ register: () => {} }));
vi.mock('../gadgets/cost', () => ({ register: () => {} }));

const FILES = import.meta.glob('../../../../shared/api/mock/fixtures/system-dashboards/*.json', {
  eager: true,
  import: 'default',
}) as Record<string, unknown>;
const doc = (id: string): DashboardDoc =>
  Object.values(FILES)
    .map((d) => safeParseDashboardDoc(d).data)
    .find((d) => d?.id === id)!;
const NOW = siteMidnight(2026, 11, 3) + (21 * 60 + 16) * 60_000;
const wrap = (d: DashboardDoc) =>
  render(
    <QueryClientProvider client={qc()}>
      <MemoryRouter>
        <DashboardGrid doc={d} now={NOW} />
      </MemoryRouter>
    </QueryClientProvider>,
  );

describe('hierarchy failure', () => {
  it('shows the error for every gadget, including those with no sources (no all-meters read)', () => {
    registerV2Gadget({ type: 'carbon', Body: () => <div>carbon body</div> });
    hier.state = { data: undefined, isPending: false, isError: true };
    const d = doc('sys-plant-energy-summary');
    wrap(d);
    expect(screen.queryByText('carbon body')).toBeNull();
    expect(screen.getAllByRole('alert')).toHaveLength(d.gadgets.length);
    hier.state = { data: undefined, isPending: false, isError: false };
  });
  it('lets fleet gadgets (allMeters) render without a hierarchy', () => {
    registerV2Gadget({ type: 'carbon', allMeters: true, Body: () => <div>fleet body</div> });
    hier.state = { data: undefined, isPending: false, isError: true };
    wrap(doc('sys-plant-energy-summary'));
    expect(screen.getByText('fleet body')).toBeTruthy();
    hier.state = { data: undefined, isPending: false, isError: false };
  });
});

describe('subtitle time zone', () => {
  it('names the zone once when the doc subtitle already carries it', () => {
    const d: DashboardDoc = {
      id: 'x',
      name: 'X',
      schemaVersion: 1,
      layout: { cols: 1, rows: 1 },
      gadgets: [
        {
          id: 'g1',
          type: 'kpi',
          title: 'Site Now',
          span: 12,
          sources: [],
          options: {},
          compare: 'none',
          period: 'today',
          periods: ['today', 'yesterday'],
          subtitle: 'Live, refreshed every 5 s - {range} (Pakistan Time)',
        },
      ],
    };
    wrap(d);
    const sub = document.querySelector('.g-sub')!.textContent!;
    expect(sub.match(/Pakistan Time/g)).toHaveLength(1);
    expect(sub).toContain('03 Dec 2026');
  });
});
