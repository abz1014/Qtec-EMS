import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GADGET_META, PERIOD_PRESETS, type GadgetDoc } from '@qtech-ems/contracts';
import { listV2GadgetTypes } from '../v2/gadgets/registry';
import { GadgetEditForm } from './GadgetEditForm';
import { newGadget } from './docOps';

// This file never imports gadgets/builtin: the v1 registry is empty here.
const gadget = (type: GadgetDoc['type']): GadgetDoc => ({
  id: 'g1',
  type,
  title: 'T',
  span: 6,
  sources: [],
  period: 'last_7d',
  compare: 'none',
  options: {},
});

function open(g: GadgetDoc, ui: 'v1' | 'v2' = 'v2', onSave = vi.fn(), cols?: number) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <GadgetEditForm
        open
        gadget={g}
        ui={ui}
        {...(cols ? { cols } : {})}
        onCancel={() => {}}
        onSave={onSave}
      />
    </QueryClientProvider>,
  );
  return onSave;
}
const values = (label: string) =>
  within(screen.getByLabelText(label))
    .getAllByRole('option')
    .map((o) => (o as HTMLOptionElement).value);

describe('GadgetEditForm in v2', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 404 })),
    );
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('offers the v2 types with the v1 registry not loaded', () => {
    open(gadget('kpi'));
    expect(values('Gadget type')).toEqual(listV2GadgetTypes());
  });

  it('keeps an unregistered type selectable', () => {
    open(gadget('recent_events'));
    expect(values('Gadget type')).toContain('recent_events');
    expect(values('Gadget type')).toHaveLength(listV2GadgetTypes().length + 1);
  });

  it('the Period list is the type own list, not every preset', () => {
    open(newGadget({ id: 'd', name: 'D', schemaVersion: 1, gadgets: [] }, 'cost_total', 'v2'));
    expect(values('Period')).toEqual([...GADGET_META.cost_total.periods]);
    expect(values('Period').length).toBeLessThan(PERIOD_PRESETS.length);
  });

  it('weather has no Period or Compare control', () => {
    open(newGadget({ id: 'd', name: 'D', schemaVersion: 1, gadgets: [] }, 'weather', 'v2'));
    expect(screen.queryByLabelText('Period')).toBeNull();
    expect(screen.queryByLabelText('Compare')).toBeNull();
  });

  it('changing the type resets a period the new type does not offer', () => {
    const onSave = open({
      ...gadget('cost_total'),
      title: 'Total energy cost',
      period: 'last_month',
      periods: [...GADGET_META.cost_total.periods],
    });
    fireEvent.change(screen.getByLabelText('Gadget type'), { target: { value: 'kpi' } });
    expect(values('Period')).toEqual(['today']);
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    const saved = onSave.mock.calls[0]![0] as GadgetDoc;
    expect(saved.type).toBe('kpi');
    expect(saved.period).toBe('today');
    expect(saved.cell?.w).toBe(3);
    expect(saved.title).toBe('KPI tile');
  });

  it('Apply on Weather saves the comparison it had, not one forced by the period rule', () => {
    const w = newGadget({ id: 'd', name: 'D', schemaVersion: 1, gadgets: [] }, 'weather', 'v2');
    const onSave = open({ ...w, period: 'today_over_yesterday', compare: 'none' });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    const saved = onSave.mock.calls[0]![0] as GadgetDoc;
    expect(saved.compare).toBe('none');
    expect(saved.periods).toBeUndefined();
  });

  it('the v2 Width edits the cell, up to the dashboard columns', () => {
    const onSave = open(gadget('kpi'), 'v2', undefined, 5);
    expect(values('Width')).toEqual(['1', '2', '3', '4', '5']);
    fireEvent.change(screen.getByLabelText('Width'), { target: { value: '4' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect((onSave.mock.calls[0]![0] as GadgetDoc).cell?.w).toBe(4);
  });

  it('changing the type keeps a period the new type also offers', () => {
    open({ ...gadget('cost_total'), period: 'last_30d' });
    fireEvent.change(screen.getByLabelText('Gadget type'), { target: { value: 'sankey' } });
    expect((screen.getByLabelText('Period') as HTMLSelectElement).value).toBe('last_30d');
  });

  it('v1 still offers every preset and no v2-only type', () => {
    open(gadget('kpi'), 'v1');
    expect(values('Period')).toEqual([...PERIOD_PRESETS]);
    expect(values('Gadget type')).toEqual(['kpi']); // empty v1 registry here: only the current type
  });
});
