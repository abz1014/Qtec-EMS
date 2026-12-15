import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GadgetDoc } from '@qtech-ems/contracts';
import { listV2GadgetTypes } from '../v2/gadgets/registry';
import { GadgetEditForm } from './GadgetEditForm';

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

function open(type: GadgetDoc['type']) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <GadgetEditForm open gadget={gadget(type)} onCancel={() => {}} onSave={() => {}} />
    </QueryClientProvider>,
  );
  const select = screen.getByLabelText('Gadget type');
  return within(select)
    .getAllByRole('option')
    .map((o) => (o as HTMLOptionElement).value);
}

describe('GadgetEditForm type list', () => {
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
    expect(open('kpi')).toEqual(listV2GadgetTypes());
  });

  it('keeps an unregistered type selectable', () => {
    const values = open('recent_events');
    expect(values).toContain('recent_events');
    expect(values).toHaveLength(listV2GadgetTypes().length + 1);
  });
});
