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
  vi.stubGlobal('EventSource', NoopEventSource);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const p = new URL(String(input), 'http://localhost').pathname;
      if (p.endsWith('/auth/me')) return json(ME);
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
        if ((init?.method ?? 'GET') !== 'PUT') return json(item);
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

/** Click B in the library panel, then Edit in its row menu. */
async function openBAndEdit() {
  const panel = screen.getByRole('complementary', { name: 'Library' });
  fireEvent.click(await within(panel).findByRole('link', { name: /Dashboard B/ }));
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
  });
});
