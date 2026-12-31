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
import { saveNoticeStore } from '@/shared/lib/saveNotice';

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
/** When set, the answer to a PUT (or, with holdGet, a GET of an item) waits until the test releases it. */
let holdPut: boolean;
let holdGet: boolean;
/** How a held request ends: as usual, an HTTP status, "gone" (409, deleted), no answer, or a changed document. */
type Outcome = number | 'gone' | 'network' | 'renamed-by-server' | undefined;
let held: ((o: Outcome) => void)[];
const wait = () => new Promise<Outcome>((resolve) => held.push(resolve));
/** The API reads the item again after a PUT: what somebody else did in between is in the answer. */
let beforeReread: ((id: string) => void) | null;
/** The document in the answer to the next PUT cannot be read (the stored one is fine). */
let unreadableAnswer: boolean;
/** Runs after the API has read its answer and before the browser gets it. */
let beforeAnswer: ((id: string) => Promise<void>) | null;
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
  holdPut = false;
  holdGet = false;
  held = [];
  beforeReread = null;
  unreadableAnswer = false;
  beforeAnswer = null;
  saveNoticeStore.setState({ notice: null });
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
        if ((init?.method ?? 'GET') !== 'PUT') {
          if (holdGet) await wait();
          return json(items[m[1]!] ?? item);
        }
        if (putStatus) return json({ statusCode: putStatus }, putStatus);
        const ifMatch = new Headers(init?.headers).get('If-Match');
        const { doc } = JSON.parse(String(init?.body)) as { doc: (typeof item)['doc'] };
        const gadgets = doc.gadgets.map((g) => g.title);
        puts.push({ id: m[1]!, ifMatch, docId: doc.id, gadgets });
        const outcome = holdPut ? await wait() : undefined;
        if (outcome === 'network') throw new TypeError('Failed to fetch');
        if (outcome === 'gone')
          return json({ statusCode: 409, details: { currentRevision: null } }, 409);
        if (typeof outcome === 'number') return json({ statusCode: outcome }, outcome);
        // as the API: only the revision is checked, when the request is carried out
        const now = items[m[1]!]!;
        if (Number(ifMatch) !== now.revision)
          return json({ statusCode: 409, details: { currentRevision: now.revision } }, 409);
        const kept = outcome === 'renamed-by-server' ? { ...doc, name: 'Server name' } : doc;
        items[m[1]!] = { ...now, doc: kept, revision: now.revision + 1 };
        beforeReread?.(m[1]!);
        beforeReread = null;
        const answer = json(items[m[1]!]);
        await beforeAnswer?.(m[1]!);
        beforeAnswer = null;
        if (!unreadableAnswer) return answer;
        unreadableAnswer = false;
        return json({ ...items[m[1]!], doc: { nonsense: true } });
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

// Save is a request that takes time. These run with the answer held back until the test releases it.
const SAVING = 'Saving is still running. Leave anyway? The change may still be saved.';
const A_PAGE = `/dashboards/my/${A}`;
const release = async (outcome?: Outcome) => {
  await waitFor(() => expect(held.length).toBeGreaterThan(0));
  await act(async () => {
    held.shift()!(outcome);
    await new Promise((r) => setTimeout(r, 30));
  });
};
const press = async (name: string) => {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }));
  });
};
const saveHeld = async () => {
  holdPut = true;
  await press('Save');
  await waitFor(() => expect(held).toHaveLength(1));
};
/** A: one gadget removed, Save pressed and not answered yet. */
async function savingA() {
  const router = await editAWithoutSaving();
  await saveHeld();
  return router;
}
const stored3 = () => items[A]!.doc.gadgets.map((g) => g.title);
const alerts = () => screen.queryAllByRole('alert').map((a) => a.textContent);
const closeButton = () => screen.queryByRole('button', { name: 'Close message' });
const globalMessage = () => closeButton()?.closest('[role="alert"]')?.textContent ?? null;
const editA = async () => {
  await rowMenu('Dashboard A', 'Edit');
  await screen.findByRole('toolbar', { name: 'Dashboard actions' });
};
const editGadgetTitle = async (from: string, to: string) => {
  await press(`Edit ${from}`);
  const box = await screen.findByRole('textbox', { name: 'Title' });
  fireEvent.change(box, { target: { value: to } });
};

describe('a change made while Save runs', () => {
  it('stays in the editor, and the next Save sends the revision the first one returned', async () => {
    await savingA();
    removeGadget('Alpha 2');
    await release();
    expect(toolbar()).not.toBeNull();
    expect(editList()).toEqual(['Alpha 1']);
    expect(screen.getByText('You have unsaved changes.')).toBeInTheDocument();
    expect(saveButton()).toBeEnabled();
    expect(alerts()).toEqual([]);
    expect(stored3()).toEqual(['Alpha 1', 'Alpha 2']);

    await saveHeld();
    expect(puts[1]).toMatchObject({ ifMatch: '2', gadgets: ['Alpha 1'] });
    await release();
    expect(toolbar()).toBeNull();
    expect(stored3()).toEqual(['Alpha 1']);
    expect(asked).not.toHaveBeenCalled();
  });

  it('two quick Saves in a row with changes between each store their own state', async () => {
    await savingA();
    removeGadget('Alpha 2');
    await release();
    await saveHeld();
    removeGadget('Alpha 1');
    await release();
    expect(toolbar()).not.toBeNull();
    await saveHeld();
    await release();
    expect(puts.map((p) => [p.ifMatch, p.gadgets.length])).toEqual([
      ['1', 2],
      ['2', 1],
      ['3', 0],
    ]);
    expect(stored3()).toEqual([]);
    expect(toolbar()).toBeNull();
  });

  it('an open gadget window stays, with what was typed, and Apply then saves on top', async () => {
    await savingA();
    await editGadgetTitle('Alpha 1', 'Typed');
    await release();
    expect(screen.getByRole('dialog', { name: 'Edit gadget' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue('Typed');
    await press('Apply');
    expect(editList()).toEqual(['Typed', 'Alpha 2']);
    holdPut = false;
    await press('Save');
    await waitFor(() => expect(toolbar()).toBeNull());
    expect(puts[1]).toMatchObject({ ifMatch: '2', gadgets: ['Typed', 'Alpha 2'] });
  });

  it('compares with what the server stored, not with what was sent', async () => {
    await savingA();
    await press('Edit Alpha 1');
    await screen.findByRole('dialog', { name: 'Edit gadget' });
    await release('renamed-by-server');
    await press('Cancel');
    expect(screen.getByText('Editing. Change gadgets below, then Save.')).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
    // a rename afterwards keeps the stored document, so its revision is taken
    items[A] = { ...items[A]!, name: 'Their name', revision: 3 };
    await act(async () => {
      await client.invalidateQueries();
    });
    removeGadget('Alpha 2');
    holdPut = false;
    await press('Save');
    await waitFor(() => expect(toolbar()).toBeNull());
    expect(puts[1]).toMatchObject({ ifMatch: '3' });
  });
});

const LEAVE: [string, (r: ReturnType<typeof renderAt>) => unknown][] = [
  ['another library row', () => openRow('Dashboard B')],
  ['the same library row', () => openRow('Dashboard A')],
  ['a top tab', () => fireEvent.click(screen.getByRole('link', { name: 'TRENDS' }))],
  ['Home', () => fireEvent.click(screen.getByRole('button', { name: 'Home' }))],
  ['kiosk', (r) => r.navigate(`${A_PAGE}?kiosk=1`)],
  ['Cancel editing', () => fireEvent.click(screen.getByRole('button', { name: 'Cancel editing' }))],
];
const askedSaving = () => {
  expect(asked).toHaveBeenCalledTimes(1);
  expect(asked).toHaveBeenCalledWith(SAVING);
};

describe('leaving while Save runs', () => {
  it.each(LEAVE)('Cancel on %s: all as before, and Save ends as usual', async (_w, move) => {
    const router = await savingA();
    const before = here(router);
    asked.mockReturnValue(false);
    await act(async () => {
      await move(router);
    });
    askedSaving();
    expect(here(router)).toBe(before);
    expect(editList()).toEqual(['Alpha 1', 'Alpha 2']);
    await release();
    expect(toolbar()).toBeNull();
    expect(stored3()).toEqual(['Alpha 1', 'Alpha 2']);
    expect(closeButton()).toBeNull();
    askedSaving();
  });

  it.each(LEAVE)('OK on %s: left, and a late success shows nothing', async (_w, move) => {
    const router = await savingA();
    await act(async () => {
      await move(router);
    });
    askedSaving();
    await waitFor(() => expect(toolbar()).toBeNull());
    const after = here(router);
    await release();
    expect(here(router)).toBe(after);
    expect(toolbar()).toBeNull();
    // (Home opens a built-in dashboard this file does not serve, which has its own load error)
    expect(alerts().join()).not.toMatch(/saved/);
    expect(closeButton()).toBeNull();
    askedSaving();
  });

  it.each(LEAVE)('OK on %s: a late failure is told', async (_w, move) => {
    const router = await savingA();
    await act(async () => {
      await move(router);
    });
    await waitFor(() => expect(toolbar()).toBeNull());
    const after = here(router);
    await release(500);
    expect(here(router)).toBe(after);
    expect(globalMessage()).toContain('"Dashboard A"');
  });

  it('browser Back asks: Cancel stays, OK leaves', async () => {
    const router = renderAt(`${A_PAGE}?ui=v2`);
    await screen.findByText('Alpha 3');
    await editA();
    removeGadget('Alpha 3');
    await saveHeld();
    asked.mockReturnValue(false);
    await act(async () => {
      await router.navigate(-1);
    });
    askedSaving();
    expect(editList()).toEqual(['Alpha 1', 'Alpha 2']);
    asked.mockReset().mockReturnValue(true);
    await act(async () => {
      await router.navigate(-1);
    });
    askedSaving();
    expect(toolbar()).toBeNull();
    await release();
    expect(here(router)).toBe(`${A_PAGE}?ui=v2`);
    expect(alerts()).toEqual([]);
  });

  it('a row menu action that moves away asks the same question', async () => {
    const router = await savingA();
    asked.mockReturnValue(false);
    await rowMenu('Dashboard B', 'Copy to Shared Dashboards');
    await waitFor(() => expect(asked).toHaveBeenCalled());
    askedSaving();
    expect(here(router)).toBe(`${A_PAGE}?ui=v2&edit=1`);
  });

  it('with a newer change too, there is still one question', async () => {
    await savingA();
    removeGadget('Alpha 2');
    await openRow('Dashboard B');
    await screen.findByText('Beta 1');
    askedSaving();
  });

  it('asks and warns on reload also when the draft is back at its start', async () => {
    renderAt(`${A_PAGE}?ui=v2&edit=1`);
    await screen.findByRole('toolbar', { name: 'Dashboard actions' });
    await press('Move Alpha 2 up');
    await saveHeld();
    await press('Move Alpha 2 down');
    expect(saveButton()).toBeDisabled();
    expect(unloadStopped()).toBe(true);
    asked.mockReturnValue(false);
    await press('Cancel editing');
    askedSaving();
    expect(toolbar()).not.toBeNull();
    await release();
    // what was there when Save was pressed is stored; the later change stays
    expect(editList()).toEqual(['Alpha 1', 'Alpha 2', 'Alpha 3']);
    expect(screen.getByText('You have unsaved changes.')).toBeInTheDocument();
  });

  it('beforeunload warns while Save runs and no longer after it', async () => {
    await savingA();
    expect(unloadStopped()).toBe(true);
    await release();
    expect(unloadStopped()).toBe(false);
  });

  it('a navigation to /login is not held back', async () => {
    const router = await savingA();
    await act(async () => {
      await router.navigate('/login');
    });
    expect(asked).not.toHaveBeenCalled();
    expect(toolbar()).toBeNull();
  });

  it('deleting the open dashboard asks nothing about the Save', async () => {
    const router = await savingA();
    await rowMenu('Dashboard A', 'Delete');
    await act(async () => {
      fireEvent.click(
        within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }),
      );
    });
    await screen.findByText('Beta 1');
    expect(here(router)).toBe(`/dashboards/my/${B}`);
    expect(asked).not.toHaveBeenCalled();
  });
});

describe('a Save that fails after its edit was left', () => {
  const lost =
    'The server did not answer, so we do not know if this was done. Reload the page and check before you try again.';
  const leaveToB = async () => {
    await openRow('Dashboard B');
    await screen.findByText('Beta 1');
  };

  it.each<[string, Outcome, string]>([
    ['409 changed', 409, '"Dashboard A" could not be saved. It was changed elsewhere.'],
    [
      '404: deleted before the Save',
      404,
      '"Dashboard A" could not be saved. It was deleted elsewhere.',
    ],
    [
      '409 with no revision: deleted while the Save ran',
      'gone',
      '"Dashboard A" could not be saved. It was deleted elsewhere.',
    ],
    ['403', 403, '"Dashboard A" could not be saved.'],
    ['500', 500, `"Dashboard A": ${lost}`],
    ['no answer', 'network', `"Dashboard A": ${lost}`],
  ])('%s', async (_w, outcome, text) => {
    await savingA();
    await leaveToB();
    // a real 409 "changed": someone else saved first
    if (outcome === 409) items[A] = { ...items[A]!, revision: 2 };
    await release(outcome === 409 ? undefined : outcome);
    expect(alerts()).toEqual([`${text}Close message`]);
    expect(closeButton()!.closest('.q-noprint')).not.toBeNull();
  });

  it('stays on every page until it is closed', async () => {
    const router = await savingA();
    await leaveToB();
    await release(403);
    await act(async () => {
      await router.navigate('/trends');
    });
    expect(globalMessage()).toContain('"Dashboard A" could not be saved.');
    await press('Close message');
    expect(closeButton()).toBeNull();
    expect(alerts()).toEqual([]);
  });

  it('is replaced by a newer one', async () => {
    await savingA();
    await leaveToB();
    await release(403);
    await rowMenu('Dashboard B', 'Edit');
    await screen.findByRole('toolbar', { name: 'Dashboard actions' });
    removeGadget('Beta 3');
    await saveHeld();
    await openRow('Dashboard A');
    await screen.findByText('Alpha 3');
    await release(403);
    expect(alerts()).toEqual(['"Dashboard B" could not be saved.Close message']);
  });

  it('after leaving edit mode on the same page, it is not shown at the next edit', async () => {
    await savingA();
    await openRow('Dashboard A');
    await waitFor(() => expect(toolbar()).toBeNull());
    await release(403);
    await editA();
    expect(alerts()).toEqual(['"Dashboard A" could not be saved.Close message']);
  });

  it.each<[string, Outcome]>([
    ['404: deleted before the Save', 404],
    ['409 with no revision: deleted while the Save ran', 'gone'],
  ])('%s, in the open editor: says so and offers no Reload', async (_w, outcome) => {
    await savingA();
    await release(outcome);
    expect(alerts()).toEqual(['This dashboard was deleted elsewhere. ']);
    expect(screen.queryByRole('button', { name: 'Reload' })).toBeNull();
    expect(editList()).toEqual(['Alpha 1', 'Alpha 2']);
  });

  it('while its editor is still open, the message is only inside the editor', async () => {
    await savingA();
    await release(403);
    expect(alerts()).toEqual(['Could not save this dashboard. ']);
    expect(closeButton()).toBeNull();
  });

  it('is shown only to the user who pressed Save', async () => {
    await savingA();
    await leaveToB();
    await release(403);
    const signIn = (id: string) =>
      act(async () => {
        client.setQueryData(ME_KEY, { ...ME, user: { ...ME.user, id } });
        await new Promise((r) => setTimeout(r, 30)); // react-query tells its readers later
      });
    await signIn('u2');
    expect(closeButton()).toBeNull();
    await signIn('u1');
    expect(closeButton()).not.toBeNull();
  });

  it('a session that ended: no question, and the message once the same user is back', async () => {
    const router = await savingA();
    await release(401);
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(asked).not.toHaveBeenCalled();
    expect(closeButton()).toBeNull();
    await act(async () => {
      client.setQueryData(ME_KEY, ME);
      await router.navigate(`/dashboards/my/${B}?ui=v2`);
    });
    await screen.findByText('Beta 1');
    expect(globalMessage()).toContain('"Dashboard A" could not be saved.');
  });
});

describe('a late answer and a newer edit', () => {
  it.each([
    ['on the same page', () => openRow('Dashboard A')],
    [
      'on a new page',
      async () => {
        await openRow('Dashboard B');
        await screen.findByText('Beta 1');
        await openRow('Dashboard A');
      },
    ],
  ])('an unchanged one %s takes over what was saved', async (_w, away) => {
    await savingA();
    await away();
    await waitFor(() => expect(toolbar()).toBeNull());
    await editA();
    expect(editList()).toEqual(['Alpha 1', 'Alpha 2', 'Alpha 3']);
    await release();
    expect(toolbar()).not.toBeNull();
    expect(editList()).toEqual(['Alpha 1', 'Alpha 2']);
    expect(saveButton()).toBeDisabled();
    expect(alerts()).toEqual([]);
    removeGadget('Alpha 2');
    holdPut = false;
    await press('Save');
    await waitFor(() => expect(toolbar()).toBeNull());
    expect(puts[1]).toMatchObject({ ifMatch: '2', gadgets: ['Alpha 1'] });
  });

  const newEdit = async () => {
    await savingA();
    await press('Cancel editing');
    await waitFor(() => expect(toolbar()).toBeNull());
    await editA();
  };

  it('one with changes is left alone, and its Save is refused', async () => {
    await newEdit();
    removeGadget('Alpha 1');
    await release();
    expect(editList()).toEqual(['Alpha 2', 'Alpha 3']);
    expect(alerts()).toEqual([]);
    holdPut = false;
    await press('Save');
    expect((await screen.findByRole('alert')).textContent).toMatch(/changed elsewhere/);
    expect(stored3()).toEqual(['Alpha 1', 'Alpha 2']);
  });

  it('one with an open gadget window is left alone', async () => {
    await newEdit();
    await editGadgetTitle('Alpha 1', 'Typed');
    await release();
    expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue('Typed');
    await press('Cancel');
    expect(editList()).toEqual(['Alpha 1', 'Alpha 2', 'Alpha 3']);
  });

  it('a late failure puts nothing into it', async () => {
    await newEdit();
    removeGadget('Alpha 1');
    items[A] = { ...items[A]!, revision: 2 }; // someone else saved first
    await release();
    expect(editList()).toEqual(['Alpha 2', 'Alpha 3']);
    expect(screen.queryByRole('button', { name: 'Reload' })).toBeNull();
    expect(alerts()).toEqual([
      '"Dashboard A" could not be saved. It was changed elsewhere.Close message',
    ]);
  });

  it('a late Reload does not touch it', async () => {
    await editAWithoutSaving();
    items[A] = { ...items[A]!, doc: stored(A, 'Dashboard A', 'Other').doc, revision: 2 };
    await press('Save');
    await screen.findByRole('button', { name: 'Reload' });
    holdGet = true;
    await press('Reload');
    await waitFor(() => expect(held).toHaveLength(1));
    holdGet = false;
    await openRow('Dashboard A');
    await waitFor(() => expect(toolbar()).toBeNull());
    await editA();
    removeGadget('Alpha 1');
    await release();
    expect(editList()).toEqual(['Alpha 2', 'Alpha 3']);
    expect(alerts()).toEqual([]);
  });
});

// The answer to a PUT is a second read: a colleague's write can already be in it.
describe('a colleague writes between our Save and its answer', () => {
  const next = (change: Partial<ReturnType<typeof stored>>) => (id: string) => {
    items[id] = { ...items[id]!, ...change, revision: items[id]!.revision + 1 };
  };
  const theirSave = () => next({ doc: stored(A, 'Dashboard A', 'Other').doc });
  const all = ['Alpha 1', 'Alpha 2', 'Alpha 3'];
  const theirs = ['Other 1', 'Other 2', 'Other 3'];
  /** Save is refused with the revision the edit started from; nothing changes on the server. */
  const refused = async (draft: string[], server: string[]) => {
    holdPut = false;
    expect(saveButton()).toBeEnabled();
    await press('Save');
    expect((await screen.findByRole('alert')).textContent).toMatch(/changed elsewhere/);
    expect(puts[1]).toMatchObject({ ifMatch: '1' });
    expect(stored3()).toEqual(server);
    expect(editList()).toEqual(draft);
  };
  const newerChange = async (between: (id: string) => void) => {
    await savingA();
    removeGadget('Alpha 2');
    beforeReread = between;
    await release();
    expect(alerts()).toEqual([]);
    expect(screen.getByText('You have unsaved changes.')).toBeInTheDocument();
  };

  it('their content: the next Save is refused and does not write over it', async () => {
    await newerChange(theirSave());
    await refused(['Alpha 1'], theirs);
  });

  it('their rename: the next Save is refused too', async () => {
    await newerChange(next({ name: 'Their name' }));
    await refused(['Alpha 1'], ['Alpha 1', 'Alpha 2']);
  });

  it('the old document put back: the next Save is refused; Reload then allows it', async () => {
    await newerChange(next({ doc: items[A]!.doc }));
    await refused(['Alpha 1'], all);
    await press('Reload');
    await waitFor(() => expect(alerts()).toEqual([]));
    expect(editList()).toEqual(['Alpha 1']);
    await press('Save');
    await waitFor(() => expect(toolbar()).toBeNull());
    expect(puts[2]).toMatchObject({ ifMatch: '3' });
    expect(stored3()).toEqual(['Alpha 1']);
  });

  it('the old document put back and read while Save ran: that revision is not kept', async () => {
    const old = items[A]!.doc;
    await savingA();
    removeGadget('Alpha 2');
    // our own write is in the answer; the page reads their write before the answer arrives
    beforeAnswer = async (id) => {
      next({ doc: old })(id);
      await client.invalidateQueries();
      await new Promise((r) => setTimeout(r, 30));
    };
    await release();
    await waitFor(() => expect(saveButton()).toBeEnabled());
    holdPut = false;
    await press('Save');
    expect((await screen.findByRole('alert')).textContent).toMatch(/changed elsewhere/);
    expect(puts[1]).toMatchObject({ ifMatch: '2' });
    expect(stored3()).toEqual(all);
  });

  it('a draft back at its old start still counts as unsaved', async () => {
    renderAt(`${A_PAGE}?ui=v2&edit=1`);
    await screen.findByRole('toolbar', { name: 'Dashboard actions' });
    await press('Move Alpha 2 up');
    await saveHeld();
    await press('Move Alpha 2 down');
    beforeReread = theirSave();
    await release();
    expect(screen.getByText('You have unsaved changes.')).toBeInTheDocument();
    expect(unloadStopped()).toBe(true);
    await refused(all, theirs);
  });

  it('after that Reload the edit is a normal one again', async () => {
    renderAt(`${A_PAGE}?ui=v2&edit=1`);
    await screen.findByRole('toolbar', { name: 'Dashboard actions' });
    const old = items[A]!.doc;
    await press('Move Alpha 2 up');
    await saveHeld();
    await press('Move Alpha 2 down');
    beforeReread = next({ doc: old });
    await release();
    await refused(all, all);
    await press('Reload');
    await waitFor(() => expect(alerts()).toEqual([]));
    // the draft equals what is stored: nothing is unsaved
    expect(screen.getByText('Editing. Change gadgets below, then Save.')).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
    expect(unloadStopped()).toBe(false);
    // and a colleague's rename read now is taken over
    next({ name: 'Their name' })(A);
    await act(async () => {
      await client.invalidateQueries();
      await new Promise((r) => setTimeout(r, 30));
    });
    removeGadget('Alpha 2');
    await press('Save');
    await waitFor(() => expect(toolbar()).toBeNull());
    expect(puts[2]).toMatchObject({ ifMatch: '4' });
    expect(stored3()).toEqual(['Alpha 1', 'Alpha 3']);
  });

  it('an unreadable answer with their content in the store: nothing is written over it', async () => {
    await savingA();
    removeGadget('Alpha 2');
    beforeReread = theirSave();
    unreadableAnswer = true;
    await release();
    await act(async () => {
      await client.invalidateQueries();
    });
    await screen.findByRole('toolbar', { name: 'Dashboard actions' });
    await refused(['Alpha 1'], theirs);
  });

  const newerEdit = async () => {
    await savingA();
    await press('Cancel editing');
    await waitFor(() => expect(toolbar()).toBeNull());
    await editA();
  };

  it('a newer unchanged edit takes a readable answer with its own revision', async () => {
    await newerEdit();
    beforeReread = theirSave();
    await release();
    expect(editList()).toEqual(theirs);
    expect(saveButton()).toBeDisabled();
  });

  it('a newer unchanged edit takes nothing from an unreadable answer', async () => {
    await newerEdit();
    beforeReread = theirSave();
    unreadableAnswer = true;
    await release();
    await act(async () => {
      await client.invalidateQueries();
    });
    await screen.findByRole('toolbar', { name: 'Dashboard actions' });
    expect(editList()).toEqual(all);
    removeGadget('Alpha 2');
    await refused(['Alpha 1', 'Alpha 3'], theirs);
  });
});
