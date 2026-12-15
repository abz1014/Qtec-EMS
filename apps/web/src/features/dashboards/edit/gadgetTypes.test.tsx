import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { GADGET_META, type DashboardDoc, type GadgetType } from '@qtech-ems/contracts';
import { getGadgetDefinition } from '../gadgets/registry';
import { listV2GadgetTypes } from '../v2/gadgets/registry';
import { GadgetList } from './GadgetList';
import { gadgetTypeChoices } from './gadgetTypes';
import { newGadget } from './docOps';

// This file never imports gadgets/builtin: the v1 registry is empty here.
const HELD = ['pf_gauge', 'co2_trend', 'normalised_kpi'];
const doc: DashboardDoc = { id: 'd', name: 'D', schemaVersion: 1, gadgets: [] };

describe('Add gadget list comes from the v2 registry', () => {
  it('has an empty v1 registry in this file', () => {
    expect(getGadgetDefinition('kpi')).toBeUndefined();
  });

  it('lists exactly the v2 types, and none of the held ones', () => {
    const v2 = listV2GadgetTypes();
    expect(v2).toHaveLength(20);
    expect(gadgetTypeChoices().map((c) => c.type)).toEqual(v2);
    for (const t of HELD) expect(v2).not.toContain(t);
  });

  it('labels every type, with no raw type id', () => {
    for (const c of gadgetTypeChoices()) {
      expect(c.label).toBe(GADGET_META[c.type].label);
      expect(c.label).not.toBe(c.type);
    }
  });

  it('keeps an unregistered current type selectable, and only that one', () => {
    const base = listV2GadgetTypes();
    const withKeep = gadgetTypeChoices('recent_events').map((c) => c.type);
    expect(withKeep).toHaveLength(base.length + 1);
    expect(withKeep).toContain('recent_events');
    expect(gadgetTypeChoices('kpi')).toHaveLength(base.length);
  });

  it('the Add gadget select offers the v2 types', () => {
    render(<GadgetList doc={doc} onChange={() => {}} onEdit={() => {}} onAdd={() => {}} />);
    const options = within(screen.getByLabelText('New gadget')).getAllByRole('option');
    expect(options.map((o) => (o as HTMLOptionElement).value)).toEqual(listV2GadgetTypes());
  });

  it('a new v2-only gadget gets its label and default period', () => {
    const g = newGadget(doc, 'cost_total' as GadgetType);
    expect(g.title).toBe(GADGET_META.cost_total.label);
    expect(g.period).toBe(GADGET_META.cost_total.periods[0]);
  });
});
