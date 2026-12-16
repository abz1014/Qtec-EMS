import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { GADGET_META, type DashboardDoc } from '@qtech-ems/contracts';
import { getGadgetDefinition } from '../gadgets/registry';
import { listV2GadgetTypes } from '../v2/gadgets/registry';
import { GadgetList } from './GadgetList';
import { gadgetTypeChoices, v2DefaultCellW } from './gadgetTypes';
import { newGadget } from './docOps';

// This file never imports gadgets/builtin: the v1 registry is empty here.
const HELD = ['pf_gauge', 'co2_trend', 'normalised_kpi'];
const doc: DashboardDoc = { id: 'd', name: 'D', schemaVersion: 1, gadgets: [] };

describe('v2 Add gadget list comes from the v2 registry', () => {
  it('has an empty v1 registry in this file', () => {
    expect(getGadgetDefinition('kpi')).toBeUndefined();
  });

  it('lists exactly the v2 types, and none of the held ones', () => {
    const v2 = listV2GadgetTypes();
    expect(v2).toHaveLength(20);
    expect(gadgetTypeChoices('v2').map((c) => c.type)).toEqual(v2);
    for (const t of HELD) expect(v2).not.toContain(t);
  });

  it('names every type from the contract', () => {
    for (const c of gadgetTypeChoices('v2')) expect(c.label).toBe(GADGET_META[c.type].label);
    const by = Object.fromEntries(gadgetTypeChoices('v2').map((c) => [c.type, c.label]));
    expect(by.cost_total).toBe('Total energy cost');
    expect(by.sankey).toBe('Plant energy flow');
  });

  it('keeps an unregistered current type selectable, and only that one', () => {
    const base = listV2GadgetTypes();
    const withKeep = gadgetTypeChoices('v2', 'recent_events').map((c) => c.type);
    expect(withKeep).toHaveLength(base.length + 1);
    expect(withKeep).toContain('recent_events');
    expect(gadgetTypeChoices('v2', 'kpi')).toHaveLength(base.length);
  });

  it('the v2 Add gadget select offers the v2 types', () => {
    render(<GadgetList ui="v2" doc={doc} onChange={() => {}} onEdit={() => {}} onAdd={() => {}} />);
    const options = within(screen.getByLabelText('New gadget')).getAllByRole('option');
    expect(options.map((o) => (o as HTMLOptionElement).value)).toEqual(listV2GadgetTypes());
  });

  it('a new v2 gadget gets the contract title, periods and the seeded width', () => {
    const g = newGadget(doc, 'cost_total', 'v2');
    expect(g.title).toBe('Total energy cost');
    expect(g.period).toBe(GADGET_META.cost_total.periods[0]);
    expect(g.periods).toEqual([...GADGET_META.cost_total.periods]);
    // doc has no layout: 3 columns. cost_total is half a row (seeded: 1 of 2), KPI a full row
    expect(g.cell).toEqual({ w: 2, h: 1 });
    expect(newGadget(doc, 'kpi', 'v2').cell).toEqual({ w: 3, h: 1 });
    expect(newGadget(doc, 'weather', 'v2').cell).toEqual({ w: 1, h: 1 });
    expect(v2DefaultCellW('kpi', 6)).toBe(6);
    expect(v2DefaultCellW('fleet_health', 5)).toBe(2);
    expect(v2DefaultCellW('itic_scatter', 1)).toBe(1);
    const wide = { ...doc, layout: { cols: 4, rows: 1 } };
    expect(newGadget(wide, 'heatmap', 'v2').cell).toEqual({ w: 2, h: 1 });
  });

  it('a new weather gadget stores no period list and no comparison', () => {
    const g = newGadget(doc, 'weather', 'v2');
    expect(g.periods).toBeUndefined();
    expect(g.compare).toBe('none');
  });

  it('the v2 edit list shows the cell width of the layout columns, v1 the 12-column span', () => {
    const d: DashboardDoc = {
      ...doc,
      layout: { cols: 3, rows: 2 },
      gadgets: [{ ...newGadget(doc, 'kpi', 'v2'), cell: { w: 1, h: 1 } }],
    };
    const { unmount } = render(
      <GadgetList ui="v2" doc={d} onChange={() => {}} onEdit={() => {}} onAdd={() => {}} />,
    );
    expect(screen.getByText(/1 of 3 columns/)).toBeTruthy();
    expect(screen.queryByText(/of 12 columns/)).toBeNull();
    unmount();
    render(<GadgetList ui="v1" doc={d} onChange={() => {}} onEdit={() => {}} onAdd={() => {}} />);
    expect(screen.getByText(/6 of 12 columns/)).toBeTruthy();
  });
});
