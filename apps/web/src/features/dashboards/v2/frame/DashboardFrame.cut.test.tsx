import { render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_CALENDAR_RULE,
  parseDashboardDoc,
  siteMidnight,
  type GadgetDoc,
} from '@qtech-ems/contracts';
import { PeriodCutContext } from '@/design/gadget';
import { DashboardGrid } from './DashboardFrame';
import { registerV2Gadget } from '../gadgets/registry';

vi.mock('@/shared/hierarchy/useHierarchy', () => ({
  useHierarchy: () => ({ data: undefined, isPending: false, isError: false }),
}));
vi.mock('../gadgets/summary', () => ({ register: () => {} }));
vi.mock('../gadgets/plant', () => ({ register: () => {} }));
vi.mock('../gadgets/operations', () => ({ register: () => {} }));
vi.mock('../gadgets/energy', () => ({ register: () => {} }));
vi.mock('../gadgets/cost', () => ({ register: () => {} }));

// F-1b and owner answer C5: the range line and the "Today" tooltip show production-day dates on every card that reads
// production days, cost included. The demand gadget, and a cost card's billing-month periods, stay on midnight dates.
const cut = { rules: [DEFAULT_CALENDAR_RULE], timeZone: 'Asia/Karachi' };
// 03:00 on Fri 4 Dec 2026: the production day is still the one that began on Thu 3 Dec at 06:00.
const NOW = siteMidnight(2026, 11, 4) + 3 * 3_600_000;

const gadget = (type: string, id: string, period: string): GadgetDoc =>
  ({
    id,
    type,
    title: `G ${id}`,
    span: 6,
    sources: [],
    period,
    periods: [period, 'yesterday'],
  }) as unknown as GadgetDoc;

function show(gadgets: GadgetDoc[]) {
  const doc = parseDashboardDoc({ id: 'd', name: 'T', schemaVersion: 1, gadgets });
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <PeriodCutContext.Provider value={cut}>
          <DashboardGrid doc={doc} now={NOW} />
        </PeriodCutContext.Provider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('range line and tooltip follow the card (F-1b)', () => {
  registerV2Gadget({ type: 'energy_kpi', Body: () => null });
  registerV2Gadget({ type: 'cost_total', Body: () => null, costPeriods: true });
  registerV2Gadget({ type: 'demand_mdi', Body: () => null, midnightPeriods: true });

  it('an energy card shows the production day it is in, one date at 03:00, and the day start in the tooltip', () => {
    const { container } = show([gadget('energy_kpi', 'e', 'today')]);
    const card = within(container.querySelector('.gadget') as HTMLElement);
    expect(card.getByText(/^03 Dec 2026 \(Pakistan Time\)$/)).toBeTruthy();
    expect(card.getByRole('combobox', { name: 'Period' })).toHaveAttribute(
      'title',
      'Today (since 06:00)',
    );
  });

  it('yesterday is one production day labelled by the date it starts', () => {
    const { container } = show([gadget('energy_kpi', 'e', 'yesterday')]);
    expect(
      within(container as HTMLElement).getByText(/^02 Dec 2026 \(Pakistan Time\)$/),
    ).toBeTruthy();
  });

  it('a cost card shows the same Today as an energy card (C5)', () => {
    const { container } = show([gadget('cost_total', 'c', 'today')]);
    const card = within(container.querySelector('.gadget') as HTMLElement);
    expect(card.getByText(/^03 Dec 2026 \(Pakistan Time\)$/)).toBeTruthy();
    expect(card.getByRole('combobox', { name: 'Period' })).toHaveAttribute(
      'title',
      'Today (since 06:00)',
    );
  });

  it('a cost card keeps calendar-month dates for the billing month (C5)', () => {
    const { container } = show([gadget('cost_total', 'c', 'this_month')]);
    const card = within(container.querySelector('.gadget') as HTMLElement);
    // calendar dates, the 4th included: the production month view would end at 03 Dec
    expect(card.getByText(/^01 Dec 2026 – 04 Dec 2026 \(Pakistan Time\)$/)).toBeTruthy();
  });

  it('the demand card keeps midnight dates and the plain Today tooltip', () => {
    const { container } = show([gadget('demand_mdi', 'm', 'today')]);
    const card = within(container.querySelector('.gadget') as HTMLElement);
    expect(card.getByText(/^04 Dec 2026 \(Pakistan Time\)$/)).toBeTruthy();
    expect(card.getByRole('combobox', { name: 'Period' }).getAttribute('title')).not.toMatch(
      /since/,
    );
  });

  it('a balance card keeps midnight dates for the periods its service cuts at midnight', () => {
    registerV2Gadget({ type: 'energy_balance', Body: () => null, midnightFor: ['last_7d'] });
    const { container } = show([gadget('energy_balance', 'b', 'last_7d')]);
    expect(
      within(container as HTMLElement).getByText(/^28 Nov 2026 – 04 Dec 2026 \(Pakistan Time\)$/),
    ).toBeTruthy();
  });

  it('without the calendar nothing changes', () => {
    const doc = parseDashboardDoc({
      id: 'd',
      name: 'T',
      schemaVersion: 1,
      gadgets: [gadget('energy_kpi', 'e', 'today')],
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <DashboardGrid doc={doc} now={NOW} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.getByText(/^04 Dec 2026 \(Pakistan Time\)$/)).toBeTruthy();
  });
});
