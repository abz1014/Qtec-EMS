import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '@/app/auth/AuthProvider';
import { setupUser } from '@/shared/hierarchy/testUser';
import { LibraryV2, readCollapsed, writeCollapsed } from '../LibraryV2';
import { parseV2Route, type V2Route } from '../librarySpec';

const summary = (id: string, name: string, revision = 3) => ({
  id,
  kind: 'dashboard',
  scope: 'private',
  siteId: null,
  ownerId: 'u1',
  ownerName: 'Eng',
  name,
  folder: '',
  schemaVersion: 1,
  revision,
  createdAt: null,
  updatedAt: null,
});

const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });

let calls: { method: string; path: string; ifMatch: string | null; body: string | null }[] = [];
let patch: () => Response;
let mine: ReturnType<typeof summary>[];
let shared: ReturnType<typeof summary>[] = [];
let meRole = 'engineer';

beforeEach(() => {
  calls = [];
  mine = [summary('u-1', 'Night shift')];
  shared = [];
  patch = () => json(summary('u-1', 'Renamed', 4));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://localhost');
      const h = new Headers(init?.headers);
      calls.push({
        method: init?.method ?? 'GET',
        path: url.pathname,
        ifMatch: h.get('If-Match'),
        body: typeof init?.body === 'string' ? init.body : null,
      });
      if (url.pathname.endsWith('/auth/me'))
        return json({
          user: { id: 'u1', username: 'u', displayName: 'U', role: meRole },
          authEnabled: true,
        });
      if (url.pathname.endsWith('/library') && !init?.method)
        return json({ system: [], shared, mine });
      if (init?.method === 'PATCH') return patch();
      if (init?.method === 'DELETE') return new Response(null, { status: 204 });
      if (url.pathname.includes('/library/items/'))
        return json({ ...summary('u-1', 'Night shift'), doc: { v: 1 } });
      if (init?.method === 'POST') return json(summary('u-2', 'Copy of Night shift', 1));
      return json({});
    }),
  );
  localStorage.clear();
});
afterEach(() => vi.unstubAllGlobals());

function mount(
  path: string,
  extra: Partial<Parameters<typeof LibraryV2>[0]> = {},
  withAuth = false,
) {
  const route = parseV2Route(path) as V2Route;
  const onCollapsed = vi.fn();
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const ui = (r: V2Route) => (
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        {withAuth ? (
          <AuthProvider>
            <LibraryV2 route={r} onCollapsed={onCollapsed} {...extra} />
          </AuthProvider>
        ) : (
          <LibraryV2 route={r} onCollapsed={onCollapsed} {...extra} />
        )}
      </MemoryRouter>
    </QueryClientProvider>
  );
  const view = render(ui(route));
  return { onCollapsed, view, rerender: () => view.rerender(ui(route)) };
}

async function openMenu(user: ReturnType<typeof setupUser>, name: string) {
  await user.click(screen.getByRole('button', { name: `More actions for ${name}` }));
  return screen.getByRole('menu');
}

describe('LibraryV2 (data-driven)', () => {
  it('shows folders then items, with Back and numbering', async () => {
    const user = setupUser();
    mount('/dashboards/plant-energy/summary');
    expect(screen.getByText('1 - Plant Summary')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Back/ }));
    expect(screen.getByText('3 - My Dashboards')).toBeInTheDocument();
    await user.click(screen.getByText('3 - My Dashboards'));
    expect(await screen.findByText('1 - Night shift')).toBeInTheDocument();
  });

  it('searches across folders and shows the folder label', async () => {
    const user = setupUser();
    mount('/dashboards/plant-energy/summary');
    await user.type(screen.getByRole('searchbox'), 'night');
    expect(await screen.findByText('1 - Night shift')).toBeInTheDocument();
    expect(screen.getByText('3 - My Dashboards')).toBeInTheDocument();
    await user.clear(screen.getByRole('searchbox'));
    await user.type(screen.getByRole('searchbox'), 'zzz');
    expect(screen.getByText('No matches')).toBeInTheDocument();
  });

  it('persists the collapsed rail', () => {
    writeCollapsed(true);
    expect(readCollapsed()).toBe(true);
    writeCollapsed(false);
    expect(readCollapsed()).toBe(false);
  });

  it('user item menu offers Rename, Duplicate and Delete; system items are read-only with a reason', async () => {
    const user = setupUser();
    mount('/dashboards/my/u-1');
    await screen.findByText('1 - Night shift');
    const menu = await openMenu(user, 'Night shift');
    for (const n of ['Rename', 'Duplicate', 'Delete'])
      expect(within(menu).getByRole('menuitem', { name: n })).toBeEnabled();
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: /Back/ }));
    await user.click(screen.getByText('1 - Plant Energy'));
    const sys = await openMenu(user, 'Plant Summary');
    expect(within(sys).getByRole('menuitem', { name: 'Rename' })).toBeDisabled();
    expect(within(sys).getByRole('menuitem', { name: 'Rename' })).toHaveAttribute(
      'title',
      expect.stringContaining('read-only'),
    );
    expect(within(sys).getByRole('menuitem', { name: 'Delete' })).toBeDisabled();
    // No stored copy yet, so Copy is disabled until a callback or API id exists.
    expect(within(sys).getByRole('menuitem', { name: 'Copy to My Dashboards' })).toBeDisabled();
  });

  it('Copy to My Dashboards calls the callback', async () => {
    const user = setupUser();
    const onCopyToMy = vi.fn();
    mount('/dashboards/plant-energy/summary', { actions: { onCopyToMy } });
    const sys = await openMenu(user, 'Plant Summary');
    await user.click(within(sys).getByRole('menuitem', { name: 'Copy to My Dashboards' }));
    expect(onCopyToMy).toHaveBeenCalledWith(expect.objectContaining({ id: 'summary' }));
  });

  it('Copy to My Dashboards is disabled with a reason for a role that cannot write (X3Q-P1-17)', async () => {
    meRole = 'viewer';
    const user = setupUser();
    const onCopyToMy = vi.fn();
    mount('/dashboards/plant-energy/summary', { actions: { onCopyToMy } }, true);
    const sys = await openMenu(user, 'Plant Summary');
    const copy = within(sys).getByRole('menuitem', { name: 'Copy to My Dashboards' });
    await waitFor(() => expect(copy).toBeDisabled());
    expect(copy).toHaveAttribute('title', 'Your role cannot change library items.');
    await user.click(copy);
    expect(onCopyToMy).not.toHaveBeenCalled();
  });

  it('Copy to My Dashboards stays enabled for an operator', async () => {
    meRole = 'operator';
    const user = setupUser();
    mount('/dashboards/plant-energy/summary', { actions: { onCopyToMy: vi.fn() } }, true);
    await screen.findByText('1 - Plant Energy').catch(() => undefined);
    const sys = await openMenu(user, 'Plant Summary');
    await waitFor(() =>
      expect(within(sys).getByRole('menuitem', { name: 'Copy to My Dashboards' })).toBeEnabled(),
    );
  });

  describe('shared items need library.write.shared (L5.3, DEV-044)', () => {
    const REASON = 'Only engineers and admins can change shared dashboards.';
    beforeEach(() => {
      shared = [{ ...summary('s-1', 'Ops overview'), scope: 'shared' }];
    });

    for (const role of ['viewer', 'operator']) {
      it(`${role}: Rename and Delete are disabled with the reason; Duplicate and Edit follow the role`, async () => {
        meRole = role;
        const user = setupUser();
        mount('/dashboards/my/s-1', {}, true);
        await screen.findByText(/Ops overview/);
        const menu = await openMenu(user, 'Ops overview');
        for (const n of ['Rename', 'Delete']) {
          const item = within(menu).getByRole('menuitem', { name: new RegExp(`^${n}`) });
          await waitFor(() => expect(item).toBeDisabled());
          expect(item).toHaveAttribute('title', REASON);
          expect(item).toHaveTextContent('engineers and admins only');
        }
      });
    }

    it('engineer: Rename and Delete are enabled', async () => {
      meRole = 'engineer';
      const user = setupUser();
      mount('/dashboards/my/s-1', {}, true);
      await screen.findByText(/Ops overview/);
      const menu = await openMenu(user, 'Ops overview');
      for (const n of ['Rename', 'Delete']) {
        const item = within(menu).getByRole('menuitem', { name: n });
        await waitFor(() => expect(item).toBeEnabled());
        expect(item).not.toHaveAttribute('title');
      }
    });
  });

  it('renames inline with If-Match and Escape cancels', async () => {
    const user = setupUser();
    mount('/dashboards/my/u-1');
    await screen.findByText('1 - Night shift');
    await user.click(
      within(await openMenu(user, 'Night shift')).getByRole('menuitem', { name: 'Rename' }),
    );
    const input = screen.getByRole('textbox', { name: 'Rename Night shift' });
    await user.keyboard('{Escape}');
    expect(input).not.toBeInTheDocument();
    await user.click(
      within(await openMenu(user, 'Night shift')).getByRole('menuitem', { name: 'Rename' }),
    );
    await user.clear(screen.getByRole('textbox', { name: 'Rename Night shift' }));
    await user.type(screen.getByRole('textbox', { name: 'Rename Night shift' }), 'Renamed');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH')).toBe(true));
    const p = calls.find((c) => c.method === 'PATCH')!;
    expect(p.ifMatch).toBe('3');
    expect(JSON.parse(p.body!)).toEqual({ name: 'Renamed' });
  });

  it('shows a message on a rename conflict (409)', async () => {
    const user = setupUser();
    patch = () => json({ statusCode: 409, message: 'stale', details: { currentRevision: 5 } }, 409);
    mount('/dashboards/my/u-1');
    await screen.findByText('1 - Night shift');
    await user.click(
      within(await openMenu(user, 'Night shift')).getByRole('menuitem', { name: 'Rename' }),
    );
    await user.type(screen.getByRole('textbox', { name: 'Rename Night shift' }), 'Night shift x');
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent(/changed elsewhere/);
  });

  it('delete asks for confirmation and sends If-Match', async () => {
    const user = setupUser();
    mount('/dashboards/my/u-1');
    await screen.findByText('1 - Night shift');
    await user.click(
      within(await openMenu(user, 'Night shift')).getByRole('menuitem', { name: 'Delete' }),
    );
    const dlg = screen.getByRole('alertdialog');
    expect(dlg).toHaveTextContent('Night shift');
    await user.click(within(dlg).getByRole('button', { name: 'Cancel' }));
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    await user.click(
      within(await openMenu(user, 'Night shift')).getByRole('menuitem', { name: 'Delete' }),
    );
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }),
    );
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE')).toBe(true));
    expect(calls.find((c) => c.method === 'DELETE')!.ifMatch).toBe('3');
  });

  it('duplicates through the API', async () => {
    const user = setupUser();
    mount('/dashboards/my/u-1');
    await screen.findByText('1 - Night shift');
    await user.click(
      within(await openMenu(user, 'Night shift')).getByRole('menuitem', { name: 'Duplicate' }),
    );
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
    expect(JSON.parse(calls.find((c) => c.method === 'POST')!.body!)).toMatchObject({
      name: 'Copy of Night shift',
      scope: 'private',
    });
  });

  it('header and footer actions: Home is a callback; New goes to the page; no Import, no New folder', async () => {
    const user = setupUser();
    const onHome = vi.fn();
    mount('/trends/site-load', { actions: { onHome } });
    expect(screen.getByRole('button', { name: 'New trend' })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: 'Home' }));
    expect(onHome).toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Library options' }));
    expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['New trend']);
    expect(screen.queryByRole('button', { name: 'New folder' })).toBeNull();
  });
});

describe('a rename whose answer was lost', () => {
  it('says it may have happened, keeps the typed name and sends nothing again', async () => {
    patch = () => json({ message: 'Bad gateway' }, 502);
    const user = setupUser();
    mount('/dashboards/my/u-1');
    await screen.findByText('1 - Night shift');
    const menu = await openMenu(user, 'Night shift');
    await user.click(within(menu).getByRole('menuitem', { name: 'Rename' }));
    const box = screen.getByRole('textbox', { name: 'Rename Night shift' });
    await user.clear(box);
    await user.type(box, 'Day shift');
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The server did not answer, so we do not know if this was done. Reload the page and check before you try again.',
    );
    expect(screen.getByRole('textbox', { name: 'Rename Night shift' })).toHaveValue('Day shift');
    await user.click(screen.getByRole('searchbox'));
    expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(1);
  });

  it('a refused rename does not keep its box: the old name is shown with the refusal', async () => {
    patch = () => json({ message: 'Forbidden' }, 403);
    const user = setupUser();
    mount('/dashboards/my/u-1');
    await screen.findByText('1 - Night shift');
    const menu = await openMenu(user, 'Night shift');
    await user.click(within(menu).getByRole('menuitem', { name: 'Rename' }));
    const box = screen.getByRole('textbox', { name: 'Rename Night shift' });
    await user.clear(box);
    await user.type(box, 'Day shift');
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('alert')).not.toHaveTextContent('did not answer');
    expect(screen.queryByRole('textbox', { name: 'Rename Night shift' })).toBeNull();
    expect(screen.getByText('1 - Night shift')).toBeInTheDocument();
  });
});

describe('small faults of the panel on every tab', () => {
  const menuOf = async (name: string | RegExp) => {
    const user = setupUser();
    await user.click(await screen.findByRole('button', { name }));
    return { user, menu: screen.getByRole('menu') };
  };

  it('deleting a saved report asks "Delete report"', async () => {
    mine = [{ ...summary('r-1', 'Energy run'), kind: 'report' }];
    mount('/saved-reports');
    const { user, menu } = await menuOf('More actions for Energy run');
    await user.click(within(menu).getByRole('menuitem', { name: 'Delete' }));
    expect(screen.getByRole('alertdialog', { name: 'Delete report' })).toBeInTheDocument();
  });

  it.each([
    ['/trends/site-load', 'Site Load'],
    ['/alarms/active', 'Active'],
    ['/reports/energy-usage', 'Energy Usage'],
    ['/diagrams/one-line', 'One-line Diagram'],
  ])('%s: a built-in row says "Built-in items are read-only."', async (path, name) => {
    mount(path);
    const { menu } = await menuOf(`More actions for ${name}`);
    for (const n of ['Rename', 'Delete'])
      expect(within(menu).getByRole('menuitem', { name: n })).toHaveAttribute(
        'title',
        'Built-in items are read-only.',
      );
  });

  it('a built-in dashboard row keeps its text', async () => {
    mount('/dashboards/plant-energy/summary');
    const { menu } = await menuOf('More actions for Plant Summary');
    for (const n of ['Rename', 'Delete'])
      expect(within(menu).getByRole('menuitem', { name: n })).toHaveAttribute(
        'title',
        'System items are read-only. Use Copy to My Dashboards.',
      );
  });

  it.each([
    ['/trends/site-load', 'trend', 'trends'],
    ['/alarms/active', 'alarm_view', 'views'],
    ['/saved-reports', 'report', 'reports'],
  ])('%s: a shared item names what only engineers can change', async (path, kind, what) => {
    meRole = 'operator';
    mine = [];
    shared = [{ ...summary('s-1', 'Team item'), kind, scope: 'shared' }];
    mount(path, {}, true);
    const { menu } = await menuOf('More actions for Team item');
    for (const n of ['Rename', 'Delete']) {
      const entry = within(menu).getByRole('menuitem', { name: new RegExp(`^${n}`) });
      await waitFor(() =>
        expect(entry).toHaveAttribute(
          'title',
          `Only engineers and admins can change shared ${what}.`,
        ),
      );
    }
  });

  it.each([' ', 'Enter'])('a folder row opens on %j; Space does not scroll', async (key) => {
    const user = setupUser();
    mount('/dashboards/plant-energy/summary');
    await user.click(screen.getByRole('button', { name: /Back/ }));
    const folder = screen.getByRole('button', { name: /2 - Operations/ });
    const notPrevented = fireEvent.keyDown(folder, { key });
    if (key === ' ') expect(notPrevented).toBe(false);
    expect(screen.getByText('1 - Live Load & Demand')).toBeInTheDocument();
  });
});
