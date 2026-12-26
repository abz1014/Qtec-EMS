import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HierarchyResponse } from '@qtech-ems/contracts';

const batchCalls: string[] = [];
vi.mock('./batch', async (orig) => ({
  ...(await orig<typeof import('./batch')>()),
  useLiveTrendBatch: (series: string, from: number, to: number) => {
    batchCalls.push(`${series}|${from}|${to}`);
    return { data: undefined, isLoading: false, isError: false };
  },
}));
vi.mock('@/app/auth', () => ({ useAuth: () => ({ can: () => true }) }));
vi.mock('@/design/charts', async (orig) => ({
  ...(await orig<typeof import('@/design/charts')>()),
  EChart: () => <div data-testid="chart" />,
}));
let hier: HierarchyResponse;
vi.mock('@/shared/hierarchy/useHierarchy', async (orig) => ({
  ...(await orig<typeof import('@/shared/hierarchy/useHierarchy')>()),
  useHierarchy: () => ({ data: hier, isLoading: false }),
}));
const { create, update } = vi.hoisted(() => ({
  create: vi.fn(() => new Promise(() => {})),
  update: vi.fn(() => new Promise(() => {})),
}));
vi.mock('@/shared/api/client', async (orig) => ({
  ...(await orig<typeof import('@/shared/api/client')>()),
  api: {
    nodeEnergy: async () => ({ devices: [] }),
    createLibraryItem: () => create(),
    libraryItem: async () => ({
      id: 't1',
      kind: 'trend',
      scope: 'private',
      name: 'Night load',
      revision: 1,
      doc: {
        schemaVersion: 1,
        period: 'last_24h',
        series: [{ source: { kind: 'device', id: 'm1' }, tagKey: 'p_total' }],
      },
    }),
    updateLibraryItem: () => update(),
  },
}));

import { EnergyByMeter } from './EnergyByMeter';
import { TrendBuilder } from './TrendBuilder';

const node = (
  id: string,
  parentId: string | null,
  kind: string,
  name: string,
  deviceId: string | null = null,
  isTotal = false,
) => ({
  id,
  parentId,
  kind,
  name,
  deviceId,
  isTotal,
  sortOrder: 0,
  path: `/${id}/`,
  depth: 0,
});

beforeEach(() => {
  batchCalls.length = 0;
  hier = {
    siteId: 's',
    revision: 1,
    nodes: [
      node('site', null, 'site', 'Site'),
      node('area-a', 'site', 'area', 'Area A'),
      node('ta', 'area-a', 'meter', 'Area A Total', 'ta', true),
      node('m1', 'area-a', 'meter', 'Press 1', 'm1'),
      node('m2', 'site', 'meter', 'Fan', 'm2'),
      node('mr', 'site', 'meter', 'Old', 'mr'),
    ],
    unassigned: [],
    retired: [{ id: 'mr', name: 'Old', nodeId: 'mr', enabled: false }],
  } as unknown as HierarchyResponse;
});

const wrap = (ui: React.ReactElement, search: string) => (
  <QueryClientProvider client={new QueryClient()}>
    <MemoryRouter initialEntries={[`/trends/new${search}`]}>{ui}</MemoryRouter>
  </QueryClientProvider>
);

describe('TrendBuilder with a legacy link', () => {
  it('drops a retired and an unknown meter with one note', () => {
    render(wrap(<TrendBuilder />, '?meters=m1,mr,zzz&qty=v'));
    expect(
      screen.getByText('2 meters from the link are no longer available and were left out.'),
    ).toBeTruthy();
    expect(screen.getByText('1 selected')).toBeTruthy();
    expect(batchCalls.at(-1)).toMatch(/^dev:m1:v_ln_avg\|/);
  });

  it('a dropdown change does not re-plot until Plot is pressed', () => {
    render(wrap(<TrendBuilder />, '?meters=m1,m2&qty=v'));
    const first = batchCalls.at(-1)!;
    expect(first).toMatch(/^dev:m1:v_ln_avg,dev:m2:v_ln_avg\|/);
    fireEvent.change(screen.getByRole('combobox', { name: 'Quantity' }), {
      target: { value: 'hz' },
    });
    fireEvent.change(screen.getByRole('combobox', { name: 'Period' }), {
      target: { value: 'last_7d' },
    });
    expect(batchCalls.at(-1)).toBe(first);
    fireEvent.click(screen.getByRole('button', { name: 'Plot' }));
    expect(batchCalls.at(-1)).toMatch(/^dev:m1:freq,dev:m2:freq\|/);
  });

  it('without a link the first plot is kW over 24 h whatever the dropdowns say later', () => {
    render(wrap(<TrendBuilder />, ''));
    const first = batchCalls.at(-1)!;
    fireEvent.change(screen.getByRole('combobox', { name: 'Quantity' }), {
      target: { value: 'pf' },
    });
    expect(batchCalls.at(-1)).toBe(first);
  });
});

describe('EnergyByMeter with a legacy link', () => {
  it('a child of an area with its own Total meter is shown inside that area, not dropped', () => {
    render(wrap(<EnergyByMeter />, '?meters=m1'));
    expect(screen.getByText('Press 1 is shown inside Area A.')).toBeTruthy();
    expect(screen.queryByText(/left out/)).toBeNull();
  });

  it('retired and unknown meters are dropped with a note', () => {
    render(wrap(<EnergyByMeter />, '?meters=m2,mr,zzz'));
    expect(
      screen.getByText('2 meters from the link are no longer available and were left out.'),
    ).toBeTruthy();
  });

  it('no usable meter: its own note, all meters shown, no narrowing action', () => {
    render(wrap(<EnergyByMeter />, '?meters=mr,zzz'));
    expect(
      screen.getByText('None of the linked meters are shown here; showing all meters.'),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Show all meters' })).toBeNull();
  });

  it('Show all meters clears the narrowing and its notes', () => {
    render(wrap(<EnergyByMeter />, '?meters=m2'));
    fireEvent.click(screen.getByRole('button', { name: 'Show all meters' }));
    expect(screen.queryByRole('button', { name: 'Show all meters' })).toBeNull();
    expect(screen.queryByText(/left out/)).toBeNull();
  });
});

describe('TrendBuilder "Save as"', () => {
  it('stores one trend for a double click or a double Enter', async () => {
    render(wrap(<TrendBuilder />, '?meters=m1,m2&qty=v'));
    fireEvent.click(screen.getByRole('button', { name: 'Save as' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Trend name' }), {
      target: { value: 'Night load' },
    });
    const form = screen.getByRole('textbox', { name: 'Trend name' }).closest('form')!;
    await act(async () => {
      fireEvent.submit(form);
      fireEvent.submit(form);
    });
    expect(create).toHaveBeenCalledTimes(1);
  });
});

describe('TrendBuilder "Save" of a saved trend', () => {
  it('replaces it once for a double click', async () => {
    render(wrap(<TrendBuilder />, '?doc=t1'));
    const save = await screen.findByRole('button', { name: 'Save' });
    await waitFor(() => expect(save).toHaveAttribute('title', 'Save changes to Night load'));
    await act(async () => {
      fireEvent.click(save);
      fireEvent.click(save);
    });
    expect(update).toHaveBeenCalledTimes(1);
  });
});
