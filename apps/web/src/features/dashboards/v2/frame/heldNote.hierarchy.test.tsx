import { screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DashboardDoc } from '@qtech-ems/contracts';
import { backend, wrap } from '@/features/setup/testBackend';
import { resetMockEnergyGuard } from '@/shared/api/mock/handlers/energyGuard';
import { DashboardGrid } from './DashboardFrame';

vi.mock('@/shared/hierarchy/useHierarchy', () => ({
  useHierarchy: () => ({ data: undefined, isPending: false, isError: true }),
}));
vi.mock('../gadgets/summary', () => ({ register: () => {} }));
vi.mock('../gadgets/plant', () => ({ register: () => {} }));
vi.mock('../gadgets/operations', () => ({ register: () => {} }));
vi.mock('../gadgets/energy', () => ({ register: () => {} }));
vi.mock('../gadgets/cost', () => ({ register: () => {} }));
afterEach(() => vi.unstubAllGlobals());

describe('the note when the hierarchy cannot be loaded', () => {
  it('is still on an energy card, for the whole site', async () => {
    resetMockEnergyGuard();
    const doc = {
      id: 'd',
      layout: {},
      gadgets: [{ id: 'g1', type: 'ranking', title: 'T', sources: [], periods: ['last_7d'] }],
    } as unknown as DashboardDoc;
    wrap(backend('engineer').qc, <DashboardGrid doc={doc} />);
    expect(await screen.findByTestId('held-note')).toHaveTextContent(
      'held readings are not counted',
    );
  });
});
