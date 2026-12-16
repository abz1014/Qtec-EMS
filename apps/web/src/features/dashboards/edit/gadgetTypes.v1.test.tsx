import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import type { DashboardDoc } from '@qtech-ems/contracts';
import '../gadgets/builtin';
import { listGadgetDefinitions } from '../gadgets/registry';
import { GadgetList } from './GadgetList';
import { gadgetTypeChoices } from './gadgetTypes';
import { newGadget } from './docOps';

const doc: DashboardDoc = { id: 'd', name: 'D', schemaVersion: 1, gadgets: [] };

describe('v1 Add gadget list is unchanged', () => {
  it('lists the v1 registry, including the three old types, and no v2-only type', () => {
    const v1 = listGadgetDefinitions().map((d) => d.type);
    const list = gadgetTypeChoices('v1').map((c) => c.type);
    expect(list).toEqual(v1);
    for (const t of ['recent_events', 'energy_kpi', 'power_factor']) expect(list).toContain(t);
    for (const t of ['cost_total', 'weather', 'sankey']) expect(list).not.toContain(t);
  });

  it('the default GadgetList is the v1 list', () => {
    render(<GadgetList doc={doc} onChange={() => {}} onEdit={() => {}} onAdd={() => {}} />);
    const options = within(screen.getByLabelText('New gadget')).getAllByRole('option');
    expect(options.map((o) => (o as HTMLOptionElement).value)).toEqual(
      listGadgetDefinitions().map((d) => d.type),
    );
  });

  it('a new v1 gadget uses the v1 definition, with no period list', () => {
    const g = newGadget(doc, 'ranking');
    expect(g.periods).toBeUndefined();
    expect(g.title).toBe(listGadgetDefinitions().find((d) => d.type === 'ranking')!.label);
  });
});
