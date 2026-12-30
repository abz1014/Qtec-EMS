import { act, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { DashboardPage } from './DashboardPage';

const qc = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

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
/** The item after someone else changed its content, not only its name or folder. */
const changed = (revision: number) => {
  const i = item('private');
  return { ...i, revision, doc: { ...i.doc, name: 'Changed elsewhere' } };
};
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
const session = vi.hoisted(() => ({ canEdit: true }));
vi.mock('@/app/auth', () => ({
  useAuth: () => ({ can: () => session.canEdit, status: 'authenticated' }),
}));
vi.mock('@/shared/hierarchy/useHierarchy', () => ({ useHierarchy: () => ({ data: undefined }) }));

// a data router: the page's leave guard (useBlocker) needs one
const mount = (docId: string, url = '/') => {
  const router = createMemoryRouter([{ path: '/', element: <DashboardPage docId={docId} /> }], {
    initialEntries: [url],
  });
  const view = render(
    <QueryClientProvider client={qc()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return Object.assign(view, { router });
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
    current = changed(5);
    // a navigation that stays on the edit page renders it again, with the newer item
    act(() => void view.router.navigate('/?edit=1&again=1'));
    lib.mutate.mockReset();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(lib.mutate.mock.calls[0]![0]).toMatchObject({ id: 'u-1', revision: 1 });
  });

  it('takes the newer revision when the document is the same (renamed or moved)', () => {
    const view = makeDirty();
    current = { ...item('private'), name: 'Renamed', revision: 5 };
    act(() => void view.router.navigate('/?edit=1&again=1'));
    lib.mutate.mockReset();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(lib.mutate.mock.calls[0]![0]).toMatchObject({ id: 'u-1', revision: 5 });
  });

  it('never takes a lower revision, also with the same document', () => {
    current = { ...item('private'), revision: 3 };
    const view = mount('u-1', '/?edit=1');
    fireEvent.click(screen.getByRole('button', { name: 'Remove Ranked' }));
    current = { ...item('private'), revision: 2 };
    act(() => void view.router.navigate('/?edit=1&again=1'));
    lib.mutate.mockReset();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(lib.mutate.mock.calls[0]![0]).toMatchObject({ id: 'u-1', revision: 3 });
  });

  it('409 with a current revision offers Reload, which refetches and stays in edit mode', async () => {
    makeDirty();
    failWith({ currentRevision: 7 });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/changed elsewhere/);
    lib.refetch.mockResolvedValue({ data: changed(7) });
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

  it('Reload with an unreadable current document shows an error and does not adopt its revision', async () => {
    makeDirty();
    failWith({ currentRevision: 9 });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByRole('alert');
    lib.refetch.mockImplementation(async () => {
      current = { ...item('private'), revision: 9, doc: { nonsense: true } as never };
      return { data: current };
    });
    lib.mutate.mockReset();
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(await screen.findByText('Dashboard not found')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(lib.mutate).not.toHaveBeenCalled();
  });
});

describe('a save whose answer was lost', () => {
  it('says it may have been saved and keeps the draft', () => {
    current = item('private');
    lib.conflict = null;
    lib.mutate.mockReset().mockImplementation((_v, o: { onError: (e: unknown) => void }) => {
      o.onError(new TypeError('Failed to fetch'));
    });
    mount('u-1', '/?edit=1');
    fireEvent.click(screen.getByRole('button', { name: 'Remove Ranked' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByRole('alert')).toHaveTextContent('we do not know if this was done');
    expect(screen.queryByText('Ranked')).toBeNull();
  });
});

describe('a double click on Save', () => {
  it('sends one save', () => {
    current = item('private');
    lib.mutate.mockReset();
    mount('u-1', '/?edit=1');
    fireEvent.click(screen.getByRole('button', { name: 'Remove Ranked' }));
    const save = screen.getByRole('button', { name: 'Save' });
    fireEvent.click(save);
    fireEvent.click(save);
    expect(lib.mutate).toHaveBeenCalledTimes(1);
  });
});

describe('a stored dashboard with no gadgets', () => {
  const empty = () => {
    current = item('private');
    current.doc.gadgets = [];
  };
  const title = () => screen.queryAllByRole('heading', { name: 'No gadgets yet' });

  it('says so and offers "Add gadgets", which opens edit mode (where it is said once)', () => {
    empty();
    const view = mount('u-1');
    expect(title()).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Add gadgets' }));
    expect(view.router.state.location.search).toBe('?edit=1');
    expect(screen.getByRole('toolbar', { name: 'Dashboard actions' })).toBeTruthy();
    expect(title()).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Add gadgets' })).toBeNull();
  });

  it('has no button for a user who may not edit it', () => {
    empty();
    session.canEdit = false;
    mount('u-1');
    session.canEdit = true;
    expect(title()).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Add gadgets' })).toBeNull();
  });

  it('shows the text without the button on a wall screen', () => {
    empty();
    mount('u-1', '/?kiosk=1');
    expect(title()).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Add gadgets' })).toBeNull();
  });
});
