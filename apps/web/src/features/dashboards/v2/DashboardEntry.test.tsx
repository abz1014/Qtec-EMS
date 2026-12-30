import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ME_KEY } from '@/app/auth';
import { appRoutes } from '@/app/routes';
import { ThemeProvider } from '@/app/theme';

// Loaded up front so lazy() finds them in the module cache (as in shellV2.test.tsx).
import '@/app/shell/LibraryV2';
import '@/features/dashboards/v2/DashboardEntry';
import '@/features/dashboards/edit/GadgetEditForm';

// An edit draft belongs to one stored dashboard. Moving to another one through the real routes must never
// show that draft there, or send it to the other dashboard's id.

const ME = {
  user: { id: 'u1', username: 'eng', displayName: 'Demo User', role: 'engineer' },
  permissions: [],
  authEnabled: true,
};

const gadget = (id: string, title: string) => ({
  id,
  type: 'recent_events',
  title,
  span: 3,
  sources: [],
  options: {},
  compare: 'none',
  period: 'today',
});
const stored = (id: string, name: string, word: string) => ({
  id,
  kind: 'dashboard',
  scope: 'private',
  siteId: 's1',
  ownerId: 'u1',
  ownerName: 'Demo User',
  name,
  folder: '',
  schemaVersion: 1,
  revision: 1,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  doc: {
    id,
    name,
    schemaVersion: 1,
    gadgets: [1, 2, 3].map((n) => gadget(`${word}${n}`, `${word} ${n}`)),
  },
});

const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'bbbbbbbb-0000-4000-8000-000000000002';
let items: Record<string, ReturnType<typeof stored>>;
interface Put {
  id: string;
  ifMatch: string | null;
  docId: string;
  gadgets: string[];
}
let puts: Put[];
let putStatus: number | null;
const asked = vi.fn((_text?: string) => true);
const QUESTION = 'Discard your unsaved changes?';
let client: QueryClient;

const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });

class NoopEventSource {
  onopen = null;
  onerror = null;
  addEventListener() {}
  close() {}
}

beforeEach(() => {
  items = { [A]: stored(A, 'Dashboard A', 'Alpha'), [B]: stored(B, 'Dashboard B', 'Beta') };
  puts = [];
  putStatus = null;
  asked.mockReset().mockReturnValue(true);
  vi.stubGlobal('confirm', asked);
  vi.stubGlobal('EventSource', NoopEventSource);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const p = new URL(String(input), 'http://localhost').pathname;
      if (p.endsWith('/auth/me')) return json(ME);
      if (p.endsWith('/library/items') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { name: string };
        const id = 'cccccccc-0000-4000-8000-000000000003';
        items[id] = { ...stored(id, body.name, 'Gamma'), scope: 'shared' };
        return json(items[id], 201);
      }
      if (p.endsWith('/sites')) return json([{ id: 's1', name: 'Demo Plant' }]);
      if (p.endsWith('/hierarchy'))
        return json({ siteId: 's1', revision: 0, nodes: [], unassigned: [], retired: [] });
      if (p.endsWith('/data-health'))
        return json({ pct: 91.2, goodSlots: 1, expectedSlots: 1, devices: [] });
      if (p.endsWith('/alarms/counts'))
        return json({ high: 0, medium: 0, low: 0, info: 0, unacked: 0, shelved: 0 });
      if (p.endsWith('/alarms/active'))
        return json({ counts: { high: 0, medium: 0, low: 0 }, items: [] });
      const m = /\/library\/items\/([^/]+)$/.exec(p);
      if (m) {
        const item = items[m[1]!];
        if (!item) return json({ statusCode: 404 }, 404);
        if (init?.method === 'DELETE') {
          delete items[m[1]!];
          return new Response(null, { status: 204 });
        }
        if (init?.method === 'PATCH') {
          // as the API: name and folder only, the document stays
          if (Number(new Headers(init.headers).get('If-Match')) !== item.revision)
            return json({ statusCode: 409, details: { currentRevision: item.revision } }, 409);
          const change = JSON.parse(String(init.body)) as { name?: string; folder?: string };
          items[m[1]!] = { ...item, ...change, revision: item.revision + 1 };
          return json(items[m[1]!]);
        }
        if ((init?.method ?? 'GET') !== 'PUT') return json(item);
        if (putStatus) return json({ statusCode: putStatus }, putStatus);
        const ifMatch = new Headers(init?.headers).get('If-Match');
        const { doc } = JSON.parse(String(init?.body)) as { doc: (typeof item)['doc'] };
        const gadgets = doc.gadgets.map((g) => g.title);
        puts.push({ id: m[1]!, ifMatch, docId: doc.id, gadgets });
        // as the API: only the revision is checked
        if (Number(ifMatch) !== item.revision)
          return json({ statusCode: 409, details: { currentRevision: item.revision } }, 409);
        items[m[1]!] = { ...item, doc, revision: item.revision + 1 };
        return json(items[m[1]!]);
      }
      if (p.endsWith('/library'))
        return json({
          system: [],
          shared: [],
          mine: Object.values(items).map(({ doc: _doc, ...rest }) => rest),
        });
      return json({});
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
  localStorage.clear();
});

function renderAt(path: string) {
  const router = createMemoryRouter(appRoutes, { initialEntries: [path] });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(ME_KEY, ME);
  client = qc;
  render(
    <ThemeProvider>
      <QueryClientProvider client={qc}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </ThemeProvider>,
  );
  return router;
}

/** Gadget names in the edit list. */
const editList = () =>
  within(screen.getByRole('list', { name: 'Gadgets' }))
    .getAllByRole('button', { name: /^Remove / })
    .map((b) => b.getAttribute('aria-label')!.replace('Remove ', ''));
const saveButton = () => screen.getByRole('button', { name: 'Save' });
const removeGadget = (title: string) =>
  fireEvent.click(screen.getByRole('button', { name: `Remove ${title}` }));

const library = () => screen.getByRole('complementary', { name: 'Library' });
const openRow = async (name: string) =>
  fireEvent.click(await within(library()).findByRole('link', { name: new RegExp(name) }));
const rowMenu = async (name: string, entry: RegExp | string) => {
  fireEvent.click(within(library()).getByRole('button', { name: `More actions for ${name}` }));
  fireEvent.click(await screen.findByRole('menuitem', { name: entry }));
};
const toolbar = () => screen.queryByRole('toolbar', { name: 'Dashboard actions' });
const here = (router: ReturnType<typeof renderAt>) =>
  `${router.state.location.pathname}${router.state.location.search}`;
const askedOnce = () => {
  expect(asked).toHaveBeenCalledTimes(1);
  expect(asked).toHaveBeenCalledWith(QUESTION);
};
const unloadStopped = () => {
  const e = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(e);
  return e.defaultPrevented;
};

/** Click B in the library panel, then Edit in its row menu. */
async function openBAndEdit() {
  const panel = library();
  await openRow('Dashboard B');
  await screen.findByText('Beta 1');
  expect(screen.queryByRole('toolbar', { name: 'Dashboard actions' })).toBeNull();
  fireEvent.click(within(panel).getByRole('button', { name: 'More actions for Dashboard B' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Edit' }));
  await screen.findByRole('toolbar', { name: 'Dashboard actions' });
}

async function editAWithoutSaving() {
  const router = renderAt(`/dashboards/my/${A}?ui=v2&edit=1`);
  await screen.findByRole('toolbar', { name: 'Dashboard actions' });
  removeGadget('Alpha 3');
  expect(editList()).toEqual(['Alpha 1', 'Alpha 2']);
  return router;
}

describe('an unsaved edit does not follow to another dashboard', () => {
  it('same revision: B edits and saves its own document, never A', async () => {
    const router = await editAWithoutSaving();
    await openBAndEdit();
    askedOnce();
    expect(router.state.location.pathname).toBe(`/dashboards/my/${B}`);
    expect
      .soft(editList(), 'gadgets offered for editing on B')
      .toEqual(['Beta 1', 'Beta 2', 'Beta 3']);

    // one change on B: remove its second gadget, then Save
    fireEvent.click(screen.getAllByRole('button', { name: /^Remove / })[1]!);
    await act(async () => {
      fireEvent.click(saveButton());
    });
    await waitFor(() => expect(puts).toHaveLength(1));
    expect.soft(puts[0], 'the request Save sent').toEqual({
      id: B,
      ifMatch: '1',
      docId: B,
      gadgets: ['Beta 1', 'Beta 3'],
    });
    expect
      .soft(
        items[B]!.doc.gadgets.map((g) => g.title),
        'what B holds afterwards',
      )
      .toEqual(['Beta 1', 'Beta 3']);
  });

  it('different revisions: B still edits and saves its own document', async () => {
    items[B]!.revision = 4;
    await editAWithoutSaving();
    await openBAndEdit();
    askedOnce();
    expect
      .soft(editList(), 'gadgets offered for editing on B')
      .toEqual(['Beta 1', 'Beta 2', 'Beta 3']);
    fireEvent.click(screen.getAllByRole('button', { name: /^Remove / })[1]!);
    await act(async () => {
      fireEvent.click(saveButton());
    });
    await waitFor(() => expect(puts).toHaveLength(1));
    expect.soft(puts[0], 'the request Save sent').toEqual({
      id: B,
      ifMatch: '4',
      docId: B,
      gadgets: ['Beta 1', 'Beta 3'],
    });
    expect.soft(screen.queryByRole('alert')?.textContent ?? null, 'error shown').toBeNull();
  });

  it('A opened for editing but not changed: B still edits its own document', async () => {
    renderAt(`/dashboards/my/${A}?ui=v2&edit=1`);
    await screen.findByRole('toolbar', { name: 'Dashboard actions' });
    await openBAndEdit();
    expect(editList()).toEqual(['Beta 1', 'Beta 2', 'Beta 3']);
    expect(asked).not.toHaveBeenCalled();
  });
});

// Straight from one editor into the other: the URL never leaves edit mode, so only the page per
// dashboard keeps the two apart.
describe("Edit on B's row menu while A's editor is open", () => {
  it.each([
    ['with an unsaved change', true],
    ['with no change', false],
  ])('%s: B edits and saves its own document', async (_what, change) => {
    const router = renderAt(`/dashboards/my/${A}?ui=v2&edit=1`);
    await screen.findByRole('toolbar', { name: 'Dashboard actions' });
    if (change) removeGadget('Alpha 3');
    await within(library()).findByRole('link', { name: /Dashboard B/ });
    await rowMenu('Dashboard B', 'Edit');
    await screen.findByRole('button', { name: 'Remove Beta 2' });
    expect(here(router)).toBe(`/dashboards/my/${B}?edit=1`);
    expect(editList()).toEqual(['Beta 1', 'Beta 2', 'Beta 3']);
    expect(asked).toHaveBeenCalledTimes(change ? 1 : 0);
    removeGadget('Beta 2');
    await act(async () => {
      fireEvent.click(saveButton());
    });
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).toEqual({ id: B, ifMatch: '1', docId: B, gadgets: ['Beta 1', 'Beta 3'] });
  });
});

describe('leaving an unsaved edit asks first', () => {
  const A_EDIT = `/dashboards/my/${A}?ui=v2&edit=1`;
  const keptDraft = (router: ReturnType<typeof renderAt>) => {
    askedOnce();
    expect(here(router)).toBe(A_EDIT);
    expect(editList()).toEqual(['Alpha 1', 'Alpha 2']);
    expect(saveButton()).toBeEnabled();
  };

  it.each([
    ['another library row', () => openRow('Dashboard B')],
    ['the same library row (same path, no edit=1)', () => openRow('Dashboard A')],
    ['a top tab', async () => fireEvent.click(screen.getByRole('link', { name: 'TRENDS' }))],
    ['Home', async () => fireEvent.click(screen.getByRole('button', { name: 'Home' }))],
  ])('Cancel on %s keeps the draft and the URL', async (_what, move) => {
    const router = await editAWithoutSaving();
    asked.mockReturnValue(false);
    await act(async () => {
      await move();
    });
    keptDraft(router);
  });

  it('Cancel after "Copy to Shared Dashboards" stays on the draft', async () => {
    const router = await editAWithoutSaving();
    asked.mockReturnValue(false);
    await rowMenu('Dashboard B', 'Copy to Shared Dashboards');
    await waitFor(() => expect(asked).toHaveBeenCalled());
    keptDraft(router);
  });

  it('OK drops the draft: A then shows its stored version', async () => {
    const router = await editAWithoutSaving();
    await openRow('Dashboard B');
    await screen.findByText('Beta 1');
    await openRow('Dashboard A');
    await screen.findByText('Alpha 3');
    expect(toolbar()).toBeNull();
    await rowMenu('Dashboard A', 'Edit');
    await screen.findByRole('toolbar', { name: 'Dashboard actions' });
    expect(editList()).toEqual(['Alpha 1', 'Alpha 2', 'Alpha 3']);
    expect(here(router)).toBe(`/dashboards/my/${A}?edit=1`);
    askedOnce();
  });

  it('OK on the same row drops the draft, also without a new page', async () => {
    await editAWithoutSaving();
    await openRow('Dashboard A');
    await screen.findByText('Alpha 3');
    expect(toolbar()).toBeNull();
    await rowMenu('Dashboard A', 'Edit');
    await screen.findByRole('toolbar', { name: 'Dashboard actions' });
    expect(editList()).toEqual(['Alpha 1', 'Alpha 2', 'Alpha 3']);
    askedOnce();
  });

  it('browser Back asks: Cancel keeps the draft, OK leaves it', async () => {
    const router = renderAt(`/dashboards/my/${A}?ui=v2`);
    await screen.findByText('Alpha 3');
    await rowMenu('Dashboard A', 'Edit');
    await screen.findByRole('toolbar', { name: 'Dashboard actions' });
    removeGadget('Alpha 3');

    asked.mockReturnValue(false);
    await act(async () => {
      await router.navigate(-1);
    });
    askedOnce();
    expect(here(router)).toBe(`/dashboards/my/${A}?edit=1`);
    expect(editList()).toEqual(['Alpha 1', 'Alpha 2']);

    asked.mockReset().mockReturnValue(true);
    await act(async () => {
      await router.navigate(-1);
    });
    await screen.findByText('Alpha 3');
    expect(here(router)).toBe(`/dashboards/my/${A}?ui=v2`);
    expect(toolbar()).toBeNull();
    askedOnce();
  });

  it('Back with an open, not applied gadget form and no change closes the form', async () => {
    const router = renderAt(`/dashboards/my/${A}?ui=v2`);
    await screen.findByText('Alpha 3');
    await rowMenu('Dashboard A', 'Edit');
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Alpha 1' }));
    await screen.findByRole('dialog', { name: 'Edit gadget' });
    await act(async () => {
      await router.navigate(-1);
    });
    expect(screen.queryByRole('dialog')).toBeNull();
    // the dashboard itself is still there, not an error screen
    expect(screen.getByText('Alpha 3')).toBeInTheDocument();
    expect(asked).not.toHaveBeenCalled();
  });

  it('a failed save message is gone after leaving the edit by the library row', async () => {
    await editAWithoutSaving();
    items[A]!.revision = 2; // changed elsewhere
    await act(async () => {
      fireEvent.click(saveButton());
    });
    await screen.findByRole('alert');
    await openRow('Dashboard A');
    await waitFor(() => expect(toolbar()).toBeNull());
    await rowMenu('Dashboard A', 'Edit');
    await screen.findByRole('toolbar', { name: 'Dashboard actions' });
    expect(screen.queryByRole('alert')).toBeNull();
    askedOnce();
  });

  it('after Save, leaving asks nothing', async () => {
    const router = await editAWithoutSaving();
    await act(async () => {
      fireEvent.click(saveButton());
    });
    await waitFor(() => expect(toolbar()).toBeNull());
    expect(unloadStopped()).toBe(false);
    await openRow('Dashboard B');
    await screen.findByText('Beta 1');
    expect(here(router)).toBe(`/dashboards/my/${B}`);
    expect(asked).not.toHaveBeenCalled();
  });

  it('Cancel editing asks once', async () => {
    const router = await editAWithoutSaving();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cancel editing' }));
    });
    expect(toolbar()).toBeNull();
    expect(here(router)).toBe(`/dashboards/my/${A}?ui=v2`);
    askedOnce();
  });

  it('a session that ended goes to /login without a question', async () => {
    const router = await editAWithoutSaving();
    putStatus = 401;
    await act(async () => {
      fireEvent.click(saveButton());
    });
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(toolbar()).toBeNull();
    expect(asked).not.toHaveBeenCalled();
  });

  it('a navigation to /login is never held back', async () => {
    const router = await editAWithoutSaving();
    asked.mockReturnValue(false);
    await act(async () => {
      await router.navigate('/login');
    });
    expect(asked).not.toHaveBeenCalled();
    expect(toolbar()).toBeNull();
  });

  it('reload or tab close is warned only while there are unsaved changes', async () => {
    renderAt(A_EDIT);
    await screen.findByRole('toolbar', { name: 'Dashboard actions' });
    expect(unloadStopped()).toBe(false);
    removeGadget('Alpha 3');
    expect(unloadStopped()).toBe(true);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cancel editing' }));
    });
    expect(unloadStopped()).toBe(false);
  });

  it('deleting the open dashboard goes to the next one without a second question', async () => {
    const router = await editAWithoutSaving();
    asked.mockReturnValue(false);
    await rowMenu('Dashboard A', 'Delete');
    await act(async () => {
      fireEvent.click(
        within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }),
      );
    });
    await screen.findByText('Beta 1');
    expect(here(router)).toBe(`/dashboards/my/${B}`);
    expect(asked).not.toHaveBeenCalled();
    expect(unloadStopped()).toBe(false);
  });

  // the history entry the delete led to still carries the deleted id
  it('after a delete, Back out of an unsaved edit of the next dashboard still asks', async () => {
    const router = renderAt(`/dashboards/my/${A}?ui=v2`);
    await screen.findByText('Alpha 3');
    await rowMenu('Dashboard A', 'Delete');
    await act(async () => {
      fireEvent.click(
        within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }),
      );
    });
    await screen.findByText('Beta 1');
    await rowMenu('Dashboard B', 'Edit');
    await screen.findByRole('toolbar', { name: 'Dashboard actions' });
    removeGadget('Beta 3');
    asked.mockReturnValue(false);
    await act(async () => {
      await router.navigate(-1);
    });
    askedOnce();
    expect(here(router)).toBe(`/dashboards/my/${B}?edit=1`);
    expect(editList()).toEqual(['Beta 1', 'Beta 2']);
  });
});

// Rename and "move to folder" raise the stored revision without touching the document.
describe('renaming a dashboard while its edit is unsaved', () => {
  const rename = async (from: string, to: string) => {
    await rowMenu(from, 'Rename');
    const box = screen.getByRole('textbox', { name: `Rename ${from}` });
    fireEvent.change(box, { target: { value: to } });
    await act(async () => {
      fireEvent.keyDown(box, { key: 'Enter' });
    });
    await within(library()).findByRole('link', { name: new RegExp(to) });
  };
  const save = async () => {
    await act(async () => {
      fireEvent.click(saveButton());
    });
  };
  const titles = () => items[A]!.doc.gadgets.map((g) => g.title);
  const savedDraft = async (ifMatch: string, name: string) => {
    await waitFor(() => expect(toolbar()).toBeNull());
    expect(puts).toEqual([{ id: A, ifMatch, docId: A, gadgets: ['Alpha 1', 'Alpha 2'] }]);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(titles()).toEqual(['Alpha 1', 'Alpha 2']);
    expect(items[A]!.name).toBe(name);
    expect(asked).not.toHaveBeenCalled();
  };

  it('renamed in the panel: Save goes through with the new revision', async () => {
    await editAWithoutSaving();
    await rename('Dashboard A', 'Renamed A');
    expect(editList()).toEqual(['Alpha 1', 'Alpha 2']);
    await save();
    await savedDraft('2', 'Renamed A');
  });

  it('moved to a folder in the panel: the draft stays and Save goes through', async () => {
    await editAWithoutSaving();
    await rowMenu('Dashboard A', 'Move to folder');
    const d = await screen.findByRole('dialog', { name: 'Move to folder' });
    fireEvent.change(within(d).getByRole('textbox', { name: 'New folder name' }), {
      target: { value: 'Pumps' },
    });
    await act(async () => {
      fireEvent.click(within(d).getByRole('button', { name: 'Move' }));
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await within(library()).findByText('Pumps');
    expect(editList()).toEqual(['Alpha 1', 'Alpha 2']);
    await save();
    await savedDraft('2', 'Dashboard A');
    expect(asked).not.toHaveBeenCalled();
  });

  it('renamed twice: Save still goes through', async () => {
    await editAWithoutSaving();
    await rename('Dashboard A', 'Once');
    await rename('Once', 'Twice');
    await save();
    await savedDraft('3', 'Twice');
  });

  it.each([
    [
      'only the list was refreshed',
      () => client.invalidateQueries({ queryKey: ['library', 'dashboard'] }),
    ],
    ['everything was refetched', () => client.invalidateQueries()],
  ])('content changed by someone else, then renamed (%s): not overwritten', async (_w, refresh) => {
    await editAWithoutSaving();
    items[A] = { ...items[A]!, doc: stored(A, 'Dashboard A', 'Other').doc, revision: 2 };
    await act(async () => {
      await refresh();
    });
    await rename('Dashboard A', 'Renamed A');
    await save();
    await screen.findByRole('alert');
    expect(puts.map((p) => p.ifMatch)).toEqual(['1']);
    expect(titles()).toEqual(['Other 1', 'Other 2', 'Other 3']);
  });

  it('renamed by someone else: Save is refused once, Reload keeps the draft', async () => {
    await editAWithoutSaving();
    items[A] = { ...items[A]!, name: 'Their name', revision: 2 };
    await save();
    expect((await screen.findByRole('alert')).textContent).toMatch(/changed elsewhere/);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    });
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(editList()).toEqual(['Alpha 1', 'Alpha 2']);
    puts = [];
    await save();
    await savedDraft('2', 'Their name');
  });
});
