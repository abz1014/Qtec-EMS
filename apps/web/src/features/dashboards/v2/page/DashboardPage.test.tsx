import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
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
let current: ReturnType<typeof item> = item('private');
const lib = vi.hoisted(() => ({
  mutate: vi.fn(),
  conflict: null as { currentRevision: number | null } | null,
  refetch: vi.fn(),
}));
vi.mock('@/shared/library/useLibrary', () => ({
  useLibraryItem: () => ({ data: current, isError: false, refetch: lib.refetch }),
  useUpdateLibraryItem: () => ({ mutate: lib.mutate, isPending: false }),
  conflictOf: () => lib.conflict,
}));
vi.mock('@/app/auth', () => ({ useAuth: () => ({ can: () => true, status: 'authenticated' }) }));
vi.mock('@/shared/hierarchy/useHierarchy', () => ({ useHierarchy: () => ({ data: undefined }) }));

let client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
// the ranking gadget body (registered for real) reads energy through TanStack Query
const wrap = (ui: ReactNode, url = '/') => (
  <QueryClientProvider client={client}>
    <MemoryRouter initialEntries={[url]}>{ui}</MemoryRouter>
  </QueryClientProvider>
);
// a fresh client per mount; a rerender within one test keeps its client
const mount = (docId: string, url = '/') => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(wrap(<DashboardPage docId={docId} />, url));
};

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

describe('save conflicts and revision', () => {
  const makeDirty = () => {
    current = item('private');
    const view = mount('u-1', '/?edit=1');
    fireEvent.click(screen.getByRole('button', { name: 'Remove Ranked' }));
    return view;
  };
  const failWith = (c: { currentRevision: number | null }) => {
    lib.conflict = c;
    lib.mutate.mockImplementation((_v, o: { onError: (e: unknown) => void }) =>
      o.onError(new Error('409')),
    );
  };

  it('sends the revision the draft started from, not a later one', () => {
    const view = makeDirty();
    current = { ...item('private'), revision: 5 };
    view.rerender(wrap(<DashboardPage docId="u-1" />, '/?edit=1'));
    lib.mutate.mockReset();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(lib.mutate.mock.calls[0]![0]).toMatchObject({ id: 'u-1', revision: 1 });
  });

  it('409 with a current revision offers Reload, which refetches and stays in edit mode', async () => {
    makeDirty();
    failWith({ currentRevision: 7 });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/changed elsewhere/);
    lib.refetch.mockResolvedValue({ data: { ...item('private'), revision: 7 } });
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(await screen.findByRole('toolbar', { name: 'Dashboard actions' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(lib.refetch).toHaveBeenCalled();
    lib.mutate.mockReset();
    fireEvent.click(screen.getByRole('button', { name: 'Remove Ranked' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(lib.mutate.mock.calls[0]![0]).toMatchObject({ revision: 7 });
  });

  it('409 with a null revision says it was deleted and offers no Reload', async () => {
    makeDirty();
    failWith({ currentRevision: null });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/deleted elsewhere/);
    expect(screen.queryByRole('button', { name: 'Reload' })).toBeNull();
  });
});
