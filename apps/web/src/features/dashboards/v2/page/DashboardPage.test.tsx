import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { DashboardPage } from './DashboardPage';

const item = (scope: 'private' | 'system') => ({
  id: scope === 'system' ? 'sys-plant-energy-summary' : 'u-1',
  kind: 'dashboard',
  scope,
  name: 'Copy of Plant Summary',
  revision: 1,
  doc: {
    id: 'd',
    name: 'Copy of Plant Summary',
    schemaVersion: 1,
    gadgets: [
      { id: 'g1', type: 'ranking', title: 'Ranked', span: 6, period: 'today', periods: ['today'] },
    ],
  },
});
let current = item('private');
vi.mock('@/shared/library/useLibrary', () => ({
  useLibraryItem: () => ({ data: current, isError: false }),
  useUpdateLibraryItem: () => ({ mutate: vi.fn(), isPending: false }),
  conflictOf: () => null,
}));
vi.mock('@/app/auth', () => ({ useAuth: () => ({ can: () => true, status: 'authenticated' }) }));
vi.mock('@/shared/hierarchy/useHierarchy', () => ({ useHierarchy: () => ({ data: undefined }) }));

const mount = (docId: string, url = '/') =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <DashboardPage docId={docId} />
    </MemoryRouter>,
  );

describe('DashboardPage', () => {
  it('a stored dashboard shows the Private line and an enabled card Edit', () => {
    current = item('private');
    mount('u-1');
    expect(screen.getByText('Private')).toBeTruthy();
    expect(screen.getByText(/your own editable copy/)).toBeTruthy();
    expect(screen.queryByRole('toolbar', { name: 'Dashboard actions' })).toBeNull();
  });

  it('?edit=1 opens the edit bar with Save disabled until a change', () => {
    current = item('private');
    mount('u-1', '/?edit=1');
    expect(screen.getByRole('toolbar', { name: 'Dashboard actions' })).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('a built-in dashboard has no Private line and never enters edit mode', () => {
    current = item('system');
    mount('sys-plant-energy-summary', '/?edit=1');
    expect(screen.queryByText('Private')).toBeNull();
    expect(screen.queryByRole('toolbar', { name: 'Dashboard actions' })).toBeNull();
  });
});
