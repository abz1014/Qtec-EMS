import { fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import {
  GADGET_META,
  safeParseDashboardDoc,
  siteMidnight,
  type DashboardDoc,
} from '@qtech-ems/contracts';
import { GADGET_PERIOD_LABELS } from '@/design/gadget/periodText';
import { DashboardGrid, dashboardDocId, fillSubtitle } from './DashboardFrame';
import { getV2Gadget, registerV2Gadget } from '../gadgets/registry';

const qc = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

const hier = vi.hoisted(() => ({
  state: { data: undefined as unknown, isPending: false, isError: false },
}));
vi.mock('@/shared/hierarchy/useHierarchy', () => ({ useHierarchy: () => hier.state }));
// The group registrations are stubbed: real bodies (D1-D4) need a query client and would also overwrite the
// stub body registered by the "registered v2 body" test through the lazy registration.
vi.mock('../gadgets/summary', () => ({ register: () => {} }));
vi.mock('../gadgets/plant', () => ({ register: () => {} }));
vi.mock('../gadgets/operations', () => ({ register: () => {} }));
vi.mock('../gadgets/energy', () => ({ register: () => {} }));
vi.mock('../gadgets/cost', () => ({ register: () => {} }));

const FILES = import.meta.glob('../../../../shared/api/mock/fixtures/system-dashboards/*.json', {
  eager: true,
  import: 'default',
}) as Record<string, unknown>;
const DOCS: DashboardDoc[] = Object.entries(FILES)
  .filter(([f]) => !f.endsWith('/index.json'))
  .map(([, d]) => safeParseDashboardDoc(d).data!)
  .filter(Boolean);

// Pakistan Thursday 03 Dec 2026, 21:16.
const NOW = siteMidnight(2026, 11, 3) + (21 * 60 + 16) * 60_000;

describe('system dashboard documents', () => {
  it('are the 12 mockup dashboards and parse', () => {
    expect(Object.keys(FILES).length).toBe(13); // 12 + index.json
    expect(DOCS).toHaveLength(12);
  });

  it('only list periods their gadget type allows (GADGET_META)', () => {
    const bad = DOCS.flatMap((d) =>
      d.gadgets.flatMap((g) =>
        (g.periods ?? [])
          .filter((p) => !GADGET_META[g.type].periods.includes(p))
          .map((p) => `${d.id} ${g.type} "${g.title}": ${p}`),
      ),
    );
    expect(bad).toEqual([]);
  });
});

describe('DashboardGrid', () => {
  it.each(DOCS.map((d) => [d.id, d] as const))(
    '%s renders every gadget card with its title and periods, bodies as placeholders',
    (_id, doc) => {
      const { container } = render(
        <QueryClientProvider client={qc()}>
          <MemoryRouter>
            <DashboardGrid doc={doc} now={NOW} />
          </MemoryRouter>
        </QueryClientProvider>,
      );
      const cards = [...container.querySelectorAll('.gadget')];
      expect(cards).toHaveLength(doc.gadgets.length);
      doc.gadgets.forEach((g, i) => {
        const card = within(cards[i] as HTMLElement);
        expect(card.getByRole('heading', { name: g.title })).toBeTruthy();
        if (g.badge) expect(card.getByText(g.badge)).toBeTruthy();
        if (g.periods?.length) {
          const sel = card.getByRole('combobox', { name: 'Period' }) as HTMLSelectElement;
          expect([...sel.options].map((o) => o.text)).toEqual(
            g.periods.map((p) => GADGET_PERIOD_LABELS[p]),
          );
          expect(sel.value).toBe(g.period);
        }
        expect(cards[i]!.querySelector('[data-fidelity="chart"]')).not.toBeNull();
      });
    },
  );

  it('substitutes the subtitle tokens', () => {
    const live = DOCS.find((d) => d.id === 'sys-operations-live')!;
    const status = DOCS.find((d) => d.id === 'sys-plant-energy-status')!;
    render(
      <QueryClientProvider client={qc()}>
        <MemoryRouter>
          <DashboardGrid doc={live} now={NOW} />
          <DashboardGrid doc={status} now={NOW} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(
      screen.getByText(/Live, refreshed every 5 s - 03 Dec 2026 \(Pakistan Time\)/),
    ).toBeTruthy();
    expect(screen.getByText(/kWh today since 00:00 \(Pakistan Time\)/)).toBeTruthy();
    expect(screen.queryByText(/\{(range|start|end)\}/)).toBeNull();
  });

  it('subtitle and CSV follow the selected period, not the default', () => {
    const toCsv = vi.fn(() => ({ headers: ['a'], rows: [[1]], filename: 'x' }));
    registerV2Gadget({ type: 'ranking', Body: () => <div>rank</div>, toCsv });
    const doc = safeParseDashboardDoc({
      id: 'd',
      name: 'D',
      schemaVersion: 1,
      gadgets: [
        {
          id: 'g1',
          type: 'ranking',
          title: 'Ranked',
          span: 6,
          period: 'today',
          periods: ['today', 'yesterday'],
          subtitle: 'until {end}',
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
    expect(screen.getByText('until 21:16')).toBeTruthy();
    fireEvent.change(screen.getByRole('combobox', { name: 'Period' }), {
      target: { value: 'yesterday' },
    });
    expect(screen.getByText('until 00:00')).toBeTruthy();
    expect(screen.queryByText('until 21:16')).toBeNull();
  });

  it('a gadget with a period but no period list and no subtitle shows the range and no picker', () => {
    const doc = safeParseDashboardDoc({
      id: 'd',
      name: 'D',
      schemaVersion: 1,
      gadgets: [
        { id: 'g1', type: 'quantity_trend', title: 'THD', span: 6, period: 'last_7d' },
        { id: 'g2', type: 'weather', title: 'Wx', span: 6 },
      ],
    }).data!;
    const { container } = render(
      <QueryClientProvider client={qc()}>
        <MemoryRouter>
          <DashboardGrid doc={doc} now={NOW} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const [thd, wx] = [...container.querySelectorAll('.gadget')] as HTMLElement[];
    expect(within(thd!).queryByRole('combobox', { name: 'Period' })).toBeNull();
    expect(thd!.querySelector('.g-sub')?.textContent).toMatch(/\d{4}.*Pakistan Time/);
    expect((thd!.querySelector('.g-sub') as HTMLElement).hidden).toBe(false);
    // weather never shows a range line
    expect((wx!.querySelector('.g-sub') as HTMLElement).hidden).toBe(true);
  });

  it('renders a registered v2 body instead of the placeholder', () => {
    registerV2Gadget({ type: 'carbon', Body: () => <div>carbon body</div> });
    expect(getV2Gadget('carbon')).toBeDefined();
    const summary = DOCS.find((d) => d.id === 'sys-plant-energy-summary')!;
    render(
      <QueryClientProvider client={qc()}>
        <MemoryRouter>
          <DashboardGrid doc={summary} now={NOW} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.getByText('carbon body')).toBeTruthy();
  });
});

describe('hierarchy wait', () => {
  const summary = () => DOCS.find((d) => d.id === 'sys-plant-energy-summary')!;
  it('renders no gadget body while the hierarchy loads (no all-meters double count)', () => {
    registerV2Gadget({ type: 'carbon', Body: () => <div>carbon body</div> });
    hier.state = { data: undefined, isPending: true, isError: false };
    render(
      <QueryClientProvider client={qc()}>
        <MemoryRouter>
          <DashboardGrid doc={summary()} now={NOW} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.queryByText('carbon body')).toBeNull();
    hier.state = { data: undefined, isPending: false, isError: false };
  });
});

describe('helpers', () => {
  it('maps a route to a library id', () => {
    expect(dashboardDocId('plant-energy', 'summary')).toBe('sys-plant-energy-summary');
    expect(dashboardDocId('my', 'abc-123')).toBe('abc-123');
  });
  it('fillSubtitle leaves text without tokens alone', () => {
    expect(fillSubtitle('plain', 'today', '03 Dec 2026', NOW)).toBe('plain');
    expect(fillSubtitle('{range}', null, 'r', NOW)).toBe('r');
  });
});
