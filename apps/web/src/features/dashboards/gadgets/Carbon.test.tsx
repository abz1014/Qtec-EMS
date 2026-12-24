import { screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fmtCarbon, toCarbon } from './Carbon';
import { device, energyResponse, gadgetDoc, renderGadget, stubApi } from './test-utils';

vi.mock('@/design/charts/EChart', () => ({ EChart: () => <div data-testid="chart" /> }));
afterEach(() => vi.unstubAllGlobals());

const doc = () => gadgetDoc({ type: 'carbon', title: 'Carbon', period: 'this_month', span: 3 });
const routes = (factor: number | null) => ({
  '/devices': () => [device('a', 'Feeder A')],
  '/sites': () => [{ id: 'site1', name: 'Plant' }],
  '/settings/site/site1': () => ({
    siteId: 'site1',
    contractMdiKw: null,
    emissionFactorKgPerKwh: factor,
  }),
  // 100 kWh per day: Dec 1 and Dec 2 (NOW) exist
  '/energy/nodes': (u: URL) => energyResponse(u, () => 100_000),
});

describe('carbon maths', () => {
  it('is kWh times the factor, never 0 for a missing value', () => {
    expect(toCarbon(200, 0.45)).toBeCloseTo(90);
    expect(toCarbon(null, 0.45)).toBeNull();
    expect(fmtCarbon(56.34)).toBe('56.3');
    expect(fmtCarbon(1234.5)).toBe('1,235');
  });
});

describe('Carbon gadget', () => {
  it('shows today and this month as energy from the shared service times the factor', async () => {
    const calls = stubApi(routes(0.45));
    renderGadget(doc());
    expect(await screen.findByText('Today')).toBeInTheDocument();
    // today 100 kWh x 0.45, month 200 kWh x 0.45
    expect(await screen.findByText('45.0')).toBeInTheDocument();
    expect(screen.getByText('90.0')).toBeInTheDocument();
    expect(screen.getByText('0.45 kgCO₂e/kWh')).toBeInTheDocument();
    expect(screen.getByText('Today / this month')).toBeInTheDocument();
    // the energy comes from GET /energy/nodes, nothing else
    expect(calls.some((c) => c.pathname.endsWith('/energy/nodes'))).toBe(true);
    expect(calls.some((c) => c.pathname.endsWith('/energy'))).toBe(false);
  });

  it('without a factor it says so and links to Limits and targets, never showing 0', async () => {
    stubApi(routes(null));
    renderGadget(doc());
    expect(await screen.findByText('Emission factor not set')).toBeInTheDocument();
    expect(screen.getByText('Set emission factor in Limits and targets')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open Limits and targets' })).toHaveAttribute(
      'href',
      '/setup/settings',
    );
    await waitFor(() => expect(screen.queryByText('0.0')).toBeNull());
  });
});
