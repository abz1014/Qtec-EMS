import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render as rtlRender, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { hierarchyKey } from '@/shared/hierarchy/useHierarchy';
import { testHierarchy } from '@/shared/hierarchy/fixtures';
import { describe, expect, it } from 'vitest';
import { parseDashboardDoc } from '@qtech-ems/contracts';
import { DashboardRenderer } from './DashboardRenderer';
import { registerGadget } from './gadgets/registry';
import { defineGadget } from './gadgets/types';
import { z } from 'zod';

/** The hierarchy is preloaded, so node sources resolve synchronously. */
function render(ui: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(hierarchyKey(), testHierarchy());
  return rtlRender(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

const NOW = Date.parse('2026-12-02T11:25:00Z');

function fake(state: 'ready' | 'empty' = 'ready') {
  registerGadget(
    defineGadget<{ n: number }, { k: string }>({
      type: 'kpi',
      label: 'Fake',
      description: '',
      defaultSpan: 3,
      defaultPeriod: 'last_24h',
      defaultMeasurement: 'p_total',
      defaultOptions: { k: 'default' },
      optionsSchema: z.object({ k: z.string() }),
      editFields: [],
      useData: (ctx) =>
        state === 'ready'
          ? { state: 'ready', data: { n: ctx.deviceIds?.length ?? -1 }, updatedAt: null }
          : { state: 'empty', reason: 'nothing here' },
      View: ({ data, ctx }) => (
        <div data-testid={`fake-${ctx.gadget.id}`}>
          {data.n}|{ctx.options.k}|{ctx.measurement}|{ctx.period.label}
        </div>
      ),
      unit: () => 'kW',
      toCsv: () => ({ header: [], rows: [] }),
    }),
  );
}

const doc = parseDashboardDoc({
  id: 'd',
  name: 'Plant',
  schemaVersion: 1,
  gadgets: [
    {
      id: 'a',
      type: 'kpi',
      title: 'First',
      span: 4,
      sources: [
        { kind: 'device', id: 'x' },
        { kind: 'node', id: 'm1' },
        { kind: 'device', id: 'y' },
      ],
      period: 'last_7d',
      options: { k: 'custom' },
    },
    { id: 'b', type: 'kpi', title: 'Second', span: 12, measurement: 'q_total' },
    { id: 'c', type: 'kpi', title: 'Third', span: 6 },
  ],
});
// a type this build does not know (a newer doc): bypasses the schema on purpose
doc.gadgets[2]!.type = 'not_a_gadget' as never;

describe('DashboardRenderer', () => {
  it('lays gadgets out in list order with span classes on a 12 column grid', () => {
    fake();
    const { container } = render(<DashboardRenderer doc={doc} now={NOW} />);
    const cells = [...container.querySelectorAll('.gx-cell')];
    expect(cells.map((c) => c.className.match(/gx-span-\d+/)?.[0])).toEqual([
      'gx-span-4',
      'gx-span-12',
      'gx-span-6',
    ]);
    expect(screen.getAllByRole('article').map((a) => a.getAttribute('aria-label'))).toEqual([
      'First',
      'Second',
      'Third',
    ]);
  });

  it('resolves context: device and node sources, options merged, measurement default, period', () => {
    fake();
    render(<DashboardRenderer doc={doc} now={NOW} />);
    expect(screen.getByTestId('fake-a')).toHaveTextContent('3|custom|p_total|Last 7 d');
    // no sources = the site total meter (one device); default options; explicit measurement
    expect(screen.getByTestId('fake-b')).toHaveTextContent(
      '1|default|q_total|Today over yesterday',
    );
  });

  it('shows the unit, the PKT subtitle and a pill from the resolved period', () => {
    fake();
    render(<DashboardRenderer doc={doc} now={NOW} />);
    const first = screen.getByRole('article', { name: 'First' });
    expect(first).toHaveTextContent('kW');
    expect(first).toHaveTextContent('PKT');
    expect(first).toHaveTextContent('Last 7 d');
  });

  it('renders the no-data path from the gadget result', () => {
    fake('empty');
    render(<DashboardRenderer doc={doc} now={NOW} />);
    expect(screen.getAllByText('nothing here')).toHaveLength(2);
  });

  it('an unregistered type renders an unavailable frame instead of crashing the dashboard', () => {
    fake();
    render(<DashboardRenderer doc={doc} now={NOW} />);
    expect(screen.getByRole('article', { name: 'Third' })).toHaveTextContent(
      'Shown in the new interface',
    );
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('rollback: redesign gadget types (sankey, cost_total) render a neutral placeholder, no alert, no throw', () => {
    fake();
    const redesign = parseDashboardDoc({
      id: 'r',
      name: 'Copied from a system dashboard',
      schemaVersion: 1,
      gadgets: [
        { id: 's', type: 'sankey', title: 'Energy flow', span: 6 },
        { id: 'c', type: 'cost_total', title: 'Cost', span: 6 },
      ],
    });
    expect(() => render(<DashboardRenderer doc={redesign} now={NOW} />)).not.toThrow();
    for (const name of ['Energy flow', 'Cost'])
      expect(screen.getByRole('article', { name })).toHaveTextContent('Shown in the new interface');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText('Could not load this gadget')).toBeNull();
  });
});
