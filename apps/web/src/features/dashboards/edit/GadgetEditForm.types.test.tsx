import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GADGET_META, PERIOD_PRESETS, type GadgetDoc } from '@qtech-ems/contracts';
import { listV2GadgetTypes } from '../v2/gadgets/registry';
import { GadgetEditForm } from './GadgetEditForm';
import { newGadget } from './docOps';
import { v2OptionsSchema, v2SettingsFor } from './v2Settings';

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

function open(
  g: GadgetDoc,
  ui: 'v1' | 'v2' = 'v2',
  onSave = vi.fn(),
  cols?: number,
  siblings?: GadgetDoc[],
) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <GadgetEditForm
        open
        gadget={g}
        ui={ui}
        {...(cols ? { cols } : {})}
        {...(siblings ? { siblings } : {})}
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

  it('Apply on Energy usage keeps the stored comparison until Period or Compare is changed (B-5, G24)', () => {
    const g = { ...gadget('period_compare'), period: 'this_week_over_last' as const };
    const untouched = open(g);
    // the locked control shows the rule, but nothing is rewritten by opening and applying
    expect((screen.getByLabelText('Compare') as HTMLSelectElement).value).toBe('previous');
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect((untouched.mock.calls[0]![0] as GadgetDoc).compare).toBe('none');
    cleanup();
    // a Period the user picks applies the rule on Apply, as before
    const changed = open(g);
    fireEvent.change(screen.getByLabelText('Period'), { target: { value: 'last_12m_over_prev' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect((changed.mock.calls[0]![0] as GadgetDoc).compare).toBe('previous');
  });

  it('a Compare chosen in the form takes effect on Apply only', () => {
    const onSave = open({ ...gadget('kpi'), period: 'last_7d' });
    fireEvent.change(screen.getByLabelText('Compare'), { target: { value: 'previous' } });
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect((onSave.mock.calls[0]![0] as GadgetDoc).compare).toBe('previous');
  });

  it('the v2 Width edits the cell, up to the dashboard columns', () => {
    const onSave = open(gadget('kpi'), 'v2', undefined, 5);
    expect(values('Width')).toEqual(['1', '2', '3', '4', '5']);
    fireEvent.change(screen.getByLabelText('Width'), { target: { value: '4' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect((onSave.mock.calls[0]![0] as GadgetDoc).cell?.w).toBe(4);
  });

  it('Width offers only what fits from an explicit start column', () => {
    open({ ...gadget('kpi'), cell: { w: 1, h: 1, c: 3, r: 1 } }, 'v2', undefined, 4);
    expect(values('Width')).toEqual(['1', '2']);
  });

  it('a width that covers a card placed in the same row turns Apply off, with the reason', () => {
    const other: GadgetDoc = {
      ...gadget('weather'),
      id: 'g2',
      title: 'Weather',
      cell: { w: 1, h: 1, c: 2, r: 1 },
    };
    const onSave = open(
      { ...gadget('kpi'), cell: { w: 1, h: 1, c: 1, r: 1 } },
      'v2',
      undefined,
      3,
      [other],
    );
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.change(screen.getByLabelText('Width'), { target: { value: '2' } });
    expect(screen.getByRole('alert').textContent).toMatch(/covers "Weather"/);
    const apply = screen.getByRole('button', { name: 'Apply' });
    fireEvent.click(apply);
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Width'), { target: { value: '1' } });
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it('changing the type keeps the card position', () => {
    const onSave = open(
      { ...gadget('cost_total'), cell: { w: 1, h: 2, c: 2, r: 3 } },
      'v2',
      undefined,
      3,
    );
    fireEvent.change(screen.getByLabelText('Gadget type'), { target: { value: 'kpi' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    // KPI wants a full row (3), but from column 2 only 2 fit
    expect((onSave.mock.calls[0]![0] as GadgetDoc).cell).toEqual({ w: 2, h: 2, c: 2, r: 3 });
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

  it('shows the type description under the type select, from the contract', () => {
    open(gadget('heatmap'));
    expect(screen.getByLabelText('Gadget type').getAttribute('aria-describedby')).toBe(
      screen.getByText(GADGET_META.heatmap.description).id,
    );
    fireEvent.change(screen.getByLabelText('Gadget type'), { target: { value: 'weather' } });
    expect(screen.getByText(GADGET_META.weather.description)).toBeTruthy();
  });

  it('v2 never shows Measurement, and keeps a stored one', () => {
    const onSave = open({ ...gadget('kpi'), measurement: 'p_total' });
    expect(screen.queryByLabelText('Measurement')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect((onSave.mock.calls[0]![0] as GadgetDoc).measurement).toBe('p_total');
  });

  it('v1 keeps its Measurement field', () => {
    open(gadget('line_profile'), 'v1');
    // the v1 registry is empty in this file, so only check the form still builds it from the contract table
    expect(screen.queryByLabelText('Measurement')).not.toBeNull();
  });

  it.each([
    ['weather', false],
    ['alarm_summary', false],
    ['fleet_health', false],
    ['kpi', true],
    ['cost_total', true],
    ['heatmap', true],
  ] as const)('%s: Sources picker shown = %s', (type, shown) => {
    open(gadget(type));
    expect(screen.queryByText('Sources') !== null).toBe(shown);
  });

  it.each([
    ['period_compare', ['Energy']],
    ['heatmap', ['View']],
    ['cost_total', ['View']],
    ['alarm_summary', ['Group by', 'Show']],
    ['quantity_trend', ['Quantity', 'Limit line']],
    ['kpi', []],
    ['weather', []],
    ['sankey', []],
  ] as const)('%s shows its own options: %j', (type, labels) => {
    open(gadget(type));
    const all = ['Energy', 'View', 'Group by', 'Show', 'Quantity', 'Limit line'];
    for (const l of all)
      expect(screen.queryByLabelText(l) !== null, `${type} ${l}`).toBe(
        (labels as readonly string[]).includes(l),
      );
  });

  it('every listed option key is in that type options schema, and every choice parses', () => {
    for (const t of listV2GadgetTypes()) {
      const { fields } = v2SettingsFor(t);
      const schema = v2OptionsSchema(t);
      for (const f of fields) {
        expect(schema, t).toBeDefined();
        const values = f.kind === 'select' ? f.choices.map((c) => c.value) : [12.5];
        for (const v of values)
          expect(schema!.safeParse({ [f.key]: v }).success, `${t}.${f.key}=${v}`).toBe(true);
      }
    }
  });

  it('a type-specific option is saved', () => {
    const onSave = open({ ...gadget('quantity_trend'), options: { quantity: 'pf', limit: 0.8 } });
    expect((screen.getByLabelText('Quantity') as HTMLSelectElement).value).toBe('pf');
    expect((screen.getByLabelText('Limit line') as HTMLInputElement).value).toBe('0.8');
    fireEvent.change(screen.getByLabelText('Limit line'), { target: { value: '0.85' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect((onSave.mock.calls[0]![0] as GadgetDoc).options).toEqual({
      quantity: 'pf',
      limit: 0.85,
    });
  });

  it('changing Quantity clears the limit, which belongs to the old quantity', () => {
    const onSave = open({ ...gadget('quantity_trend'), options: { quantity: 'pf', limit: 0.8 } });
    fireEvent.change(screen.getByLabelText('Quantity'), { target: { value: 'freq' } });
    expect((screen.getByLabelText('Limit line') as HTMLInputElement).value).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect((onSave.mock.calls[0]![0] as GadgetDoc).options).toEqual({ quantity: 'freq' });
  });

  it.each([
    ['v_unbalance', /Voltage unbalance limit, in % \(default 2\)/, '2'],
    ['i_unbalance', /Current unbalance limit, in % \(default 10\)/, '10'],
    ['pf', /Lowest allowed power factor, 0 to 1 \(default 0.9\)/, '0.9'],
    ['freq', /Allowed change from nominal, in Hz \(default 0.5\)/, '0.5'],
    ['thd', /THD limit, in % \(default 8\)/, '8'],
  ])('Limit line hint and placeholder for %s', (quantity, hint, placeholder) => {
    open({ ...gadget('quantity_trend'), options: { quantity } });
    const input = screen.getByLabelText('Limit line') as HTMLInputElement;
    expect(input.placeholder).toBe(placeholder);
    expect(screen.getByText(hint).id).toBe(input.getAttribute('aria-describedby'));
  });

  it('a bad limit is explained on its field, in plain words, and clears when edited', () => {
    const onSave = open({ ...gadget('quantity_trend'), options: { limit: 5 } });
    const input = screen.getByLabelText('Limit line');
    fireEvent.change(input, { target: { value: '-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe('Limit line must be more than 0');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.getAttribute('aria-describedby')).toContain(screen.getByRole('alert').id);
    fireEvent.change(input, { target: { value: '' } });
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect((onSave.mock.calls[0]![0] as GadgetDoc).options).toEqual({});
  });

  it('the power factor limit cannot be above 1', () => {
    const onSave = open({ ...gadget('quantity_trend'), options: { quantity: 'pf' } });
    fireEvent.change(screen.getByLabelText('Limit line'), { target: { value: '1.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe('Limit line must be 1 or less');
  });

  it('Group by is disabled with the reason while Show is communication events only', () => {
    open({ ...gadget('alarm_summary'), options: { groupBy: 'kind', scope: 'comm' } });
    const g = screen.getByLabelText('Group by') as HTMLSelectElement;
    expect(g.disabled).toBe(true);
    expect(screen.getByText('Not used when only communication events are shown.').id).toBe(
      g.getAttribute('aria-describedby'),
    );
    fireEvent.change(screen.getByLabelText('Show'), { target: { value: 'all' } });
    expect((screen.getByLabelText('Group by') as HTMLSelectElement).disabled).toBe(false);
  });

  it('a saved value of a hidden field is kept when the doc is applied unchanged', () => {
    // weather has no Sources picker: the sources it had are saved as they were
    const stored = {
      ...gadget('weather'),
      sources: [{ kind: 'device' as const, id: 'd1' }],
    };
    const onSave = open(stored);
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    const saved = onSave.mock.calls[0]![0] as GadgetDoc;
    expect(saved.sources).toEqual(stored.sources);
  });

  it('an unknown stored option value is shown as no longer offered and never blocks Apply', () => {
    const onSave = open({ ...gadget('heatmap'), title: 'Old', options: { view: 'legacy' } });
    const view = screen.getByLabelText('View') as HTMLSelectElement;
    expect(view.value).toBe('legacy');
    expect(view.selectedOptions[0]!.textContent).toBe('legacy (no longer offered)');
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Renamed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    const saved = onSave.mock.calls[0]![0] as GadgetDoc;
    expect(saved.title).toBe('Renamed');
    expect(saved.options).toEqual({ view: 'legacy' });
  });

  it('an extra stored option key never blocks Apply and is kept', () => {
    const onSave = open({ ...gadget('alarm_summary'), options: { old: 1, groupBy: 'kind' } });
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Renamed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect((onSave.mock.calls[0]![0] as GadgetDoc).options).toEqual({ old: 1, groupBy: 'kind' });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('changing the type swaps the option fields', () => {
    open(gadget('heatmap'));
    expect(screen.queryByLabelText('View')).not.toBeNull();
    fireEvent.change(screen.getByLabelText('Gadget type'), { target: { value: 'alarm_summary' } });
    expect(screen.queryByLabelText('View')).toBeNull();
    expect(screen.queryByLabelText('Group by')).not.toBeNull();
  });
});
