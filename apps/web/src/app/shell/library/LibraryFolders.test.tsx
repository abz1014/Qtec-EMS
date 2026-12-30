import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '@/app/auth/AuthProvider';
import { LibraryV2 } from '../LibraryV2';
import { parseV2Route } from '../librarySpec';
// Loaded up front so lazy() finds them in the module cache.
import './MoveToFolderDialog';
import './NewDashboardDialog';

// Folders of stored dashboards in the library panel. The panel follows the real URL, as in the shell.

interface Item {
  id: string;
  kind: 'dashboard';
  scope: 'private' | 'shared';
  siteId: null;
  ownerId: string;
  ownerName: string;
  name: string;
  folder: string;
  schemaVersion: number;
  revision: number;
  createdAt: string;
  updatedAt: null;
}
const item = (id: string, name: string, folder = '', over: Partial<Item> = {}): Item => ({
  id,
  kind: 'dashboard',
  scope: 'private',
  siteId: null,
  ownerId: 'u1',
  ownerName: 'U',
  name,
  folder,
  schemaVersion: 1,
  revision: 3,
  createdAt: '2026-05-01T00:00:00.000Z',
  updatedAt: null,
  ...over,
});
const sharedBy = (id: string, name: string, folder: string, ownerId = 'other'): Item =>
  item(id, name, folder, { scope: 'shared', ownerId });

const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });

let db: Item[];
let role: string;
let writes: { method: string; path: string; ifMatch: string | null; body: unknown }[];
/** Replaces the answer to the next write. */
let answer: (() => Promise<Response> | Response) | null;
let client: QueryClient;

beforeEach(() => {
  db = [
    item('n-1', 'Night shift'),
    item('p-1', 'Pump one', 'Pumps'),
    item('p-2', 'Pump two', 'Pumps'),
    item('b-1', 'Boiler room', 'Boilers'),
  ];
  role = 'engineer';
  writes = [];
  answer = null;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), 'http://localhost').pathname;
      const method = init?.method ?? 'GET';
      if (path.endsWith('/auth/me'))
        return json({
          user: { id: 'u1', username: 'u', displayName: 'U', role },
          authEnabled: true,
        });
      const id = /\/library\/items\/([^/]+)$/.exec(path)?.[1];
      if (method === 'GET') {
        if (id) return json({ ...db.find((i) => i.id === id), doc: { v: 1 } });
        return json({
          system: [],
          shared: db.filter((i) => i.scope === 'shared'),
          mine: db.filter((i) => i.scope === 'private'),
        });
      }
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as object) : null;
      writes.push({ method, path, ifMatch: new Headers(init?.headers).get('If-Match'), body });
      if (answer) return answer();
      if (method === 'POST') {
        const made = item(`new-${writes.length}`, '', '', { ...body, revision: 1 });
        db.push(made);
        return json(made, 201);
      }
      if (method === 'DELETE') {
        db = db.filter((i) => i.id !== id);
        return new Response(null, { status: 204 });
      }
      db = db.map((i) => (i.id === id ? { ...i, ...body, revision: i.revision + 1 } : i));
      return json(db.find((i) => i.id === id));
    }),
  );
  localStorage.clear();
});
afterEach(() => vi.unstubAllGlobals());

let go: ReturnType<typeof useNavigate>;
function Shell() {
  const l = useLocation();
  go = useNavigate();
  return (
    <>
      <LibraryV2 route={parseV2Route(l.pathname)!} onCollapsed={() => {}} />
      <span data-testid="where">{l.pathname + l.search}</span>
    </>
  );
}
const where = () => screen.getByTestId('where').textContent;
const SUMMARY = '/dashboards/plant-energy/summary';

function mount(path = SUMMARY) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <AuthProvider>
          <Shell />
        </AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
const refetch = () => act(() => client.invalidateQueries({ queryKey: ['library'] }));

const names = () => [...document.querySelectorAll('.lib-list .lib-name')].map((e) => e.textContent);
const shown = () => document.querySelector('.lib-backname')?.textContent ?? null;
const back = () => fireEvent.click(screen.getByRole('button', { name: /Back/ }));
const openFolder = (name: string) =>
  fireEvent.click(within(document.querySelector<HTMLElement>('.lib-list')!).getByText(name));
const newFolderButton = () => screen.getByRole('button', { name: 'New folder' });
const ready = () => waitFor(() => expect(newFolderButton()).toBeEnabled());
/** The stored list has arrived: its folders are in the folder list. */
async function folderList() {
  await ready();
  if (shown() !== null) back();
}
const kebab = (name: string) => screen.getByRole('button', { name: `More actions for ${name}` });
const rowMenu = (name: string) => {
  fireEvent.click(kebab(name));
  return screen.getByRole('menu');
};
const entry = (name: string, label: string | RegExp) =>
  within(rowMenu(name)).getByRole('menuitem', { name: label });
const moveWindow = () => screen.findByRole('dialog', { name: 'Move to folder' });
async function openMove(name: string) {
  kebab(name).focus();
  fireEvent.click(entry(name, /^Move to folder/));
  return moveWindow();
}
const radio = (d: HTMLElement, name: string) => within(d).getByRole('radio', { name });
const box = (d: HTMLElement, name: string) => within(d).getByRole('textbox', { name });
const type = (d: HTMLElement, name: string, value: string) =>
  fireEvent.change(box(d, name), { target: { value } });
const button = (d: HTMLElement, name: string) => within(d).getByRole('button', { name });
const press = async (d: HTMLElement, name: string) => {
  await act(async () => {
    fireEvent.click(button(d, name));
  });
};

describe('the folder list (D1)', () => {
  it('"My Dashboards" then the folders by name; each shows only its own dashboards', async () => {
    mount('/dashboards/my/n-1');
    await screen.findByText('1 - Night shift');
    expect(names()).toEqual(['1 - Night shift']);
    back();
    expect(names()).toEqual([
      '1 - Plant Energy',
      '2 - Operations',
      '3 - My Dashboards',
      'Boilers',
      'Pumps',
    ]);
    openFolder('Pumps');
    expect(shown()).toBe('Pumps');
    expect(names()).toEqual(['1 - Pump one', '2 - Pump two']);
  });

  it('a folder exists only while a listed dashboard is in it', async () => {
    db = [item('n-1', 'Night shift')];
    mount();
    await folderList();
    expect(names()).toEqual(['1 - Plant Energy', '2 - Operations', '3 - My Dashboards']);
  });
});

describe('one folder per name, built-in names (D4)', () => {
  it('case and spaces do not split a folder; the oldest dashboard gives the spelling', async () => {
    db = [
      item('z', 'Newest', 'PUMPS', { createdAt: '2026-03-01T00:00:00.000Z' }),
      sharedBy('a', 'Oldest', '  pumps '),
      item('b', 'Same age, later id', 'Pumps'),
    ];
    db[1]!.createdAt = '2026-01-01T00:00:00.000Z';
    db[2]!.createdAt = '2026-01-01T00:00:00.000Z';
    mount();
    await folderList();
    expect(names().slice(3)).toEqual(['pumps']);
    openFolder('pumps');
    expect(names()).toHaveLength(3);
  });

  it.each(['1 - Plant Energy', '2 - operations', ' my dashboards ', '3 - My Dashboards', '   '])(
    'a stored folder "%s" is shown under "My Dashboards"',
    async (folder) => {
      db = [item('x', 'Old one', folder)];
      mount('/dashboards/my/x');
      await screen.findByText('1 - Old one');
      expect(shown()).toBe('3 - My Dashboards');
      back();
      expect(names()).toHaveLength(3);
    },
  );
});

describe('URLs and the shown folder', () => {
  it('a dashboard in a folder, opened by link, shows its folder; its URL stays /my/<id>', async () => {
    mount('/dashboards/my/p-2');
    const link = await screen.findByRole('link', { name: '2 - Pump two' });
    expect(shown()).toBe('Pumps');
    expect(link).toHaveAttribute('href', '/dashboards/my/p-2');
    expect(link).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: '1 - Pump one' })).not.toHaveAttribute('aria-current');
    fireEvent.click(entry('Pump one', 'Edit'));
    expect(where()).toBe('/dashboards/my/p-1?edit=1');
  });

  it('Rename works on a row in a folder and keeps the folder shown', async () => {
    mount('/dashboards/my/p-1');
    await screen.findByText('1 - Pump one');
    fireEvent.click(entry('Pump one', 'Rename'));
    const input = screen.getByRole('textbox', { name: 'Rename Pump one' });
    fireEvent.change(input, { target: { value: 'Main pump' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await screen.findByText('1 - Main pump');
    expect(shown()).toBe('Pumps');
    expect(writes[0]!.body).toEqual({ name: 'Main pump' });
  });

  it('search results name the folder of each row', async () => {
    mount();
    await ready();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'pump one' } });
    const row = await screen.findByRole('link', { name: /Pump one/ });
    expect(row).toHaveAttribute('href', '/dashboards/my/p-1');
    expect(row.querySelector('.lib-folder')).toHaveTextContent('Pumps');
  });

  it('a refetch does not pull the user back to the open dashboard folder', async () => {
    mount('/dashboards/my/p-1');
    await screen.findByText('1 - Pump one');
    back();
    openFolder('Boilers');
    db = [...db, item('b-2', 'Second boiler', 'Boilers')];
    db[1]!.revision += 1;
    await refetch();
    await screen.findByText('2 - Second boiler');
    expect(shown()).toBe('Boilers');
    back();
    db = [...db, item('c-1', 'Chiller', 'Chillers')];
    await refetch();
    await screen.findByText('Chillers');
    expect(shown()).toBeNull();
  });

  it('opening another dashboard of the same URL folder shows its folder', async () => {
    mount('/dashboards/my/p-1');
    await screen.findByText('1 - Pump one');
    back();
    openFolder('Boilers');
    await act(async () => go('/dashboards/my/p-2'));
    expect(shown()).toBe('Pumps');
  });

  it('a move by someone else of the open dashboard is followed', async () => {
    mount('/dashboards/my/p-1');
    await screen.findByText('1 - Pump one');
    db = db.map((i) => (i.id === 'p-1' ? { ...i, folder: 'Boilers' } : i));
    await refetch();
    await waitFor(() => expect(shown()).toBe('Boilers'));
  });

  it('the shown folder disappears: the open dashboard folder is shown', async () => {
    mount('/dashboards/my/p-1');
    await screen.findByText('1 - Pump one');
    back();
    openFolder('Boilers');
    fireEvent.click(entry('Boiler room', 'Delete'));
    await press(screen.getByRole('alertdialog'), 'Delete');
    await waitFor(() => expect(shown()).toBe('Pumps'));
    expect(names()).toEqual(['1 - Pump one', '2 - Pump two']);
    expect(where()).toBe('/dashboards/my/p-1');
    // it stays there when a folder of that name comes back
    db = [...db, item('b-9', 'New boiler', 'Boilers')];
    await refetch();
    expect(shown()).toBe('Pumps');
  });

  it('the shown folder disappears and no dashboard is open: the folder list', async () => {
    db = [item('b-1', 'Boiler room', 'Boilers')];
    mount('/dashboards/my/gone');
    await folderList();
    openFolder('Boilers');
    db = [];
    await refetch();
    await waitFor(() => expect(shown()).toBeNull());
    expect(names()).toEqual(['1 - Plant Energy', '2 - Operations', '3 - My Dashboards']);
  });

  it('deleting the open dashboard goes to the next one of its folder', async () => {
    mount('/dashboards/my/p-1');
    await screen.findByText('1 - Pump one');
    fireEvent.click(entry('Pump one', 'Delete'));
    await press(screen.getByRole('alertdialog'), 'Delete');
    await waitFor(() => expect(where()).toBe('/dashboards/my/p-2'));
    expect(shown()).toBe('Pumps');
  });
});

describe('New folder (D2)', () => {
  const windowOf = () => screen.findByRole('dialog', { name: 'New folder' });
  async function open() {
    await ready();
    newFolderButton().focus();
    fireEvent.click(newFolderButton());
    return windowOf();
  }
  const fill = (d: HTMLElement, folder: string, name: string) => {
    type(d, 'Folder name', folder);
    type(d, 'Name of its first dashboard', name);
  };

  it('one request creates the folder and its first dashboard, which opens in edit mode', async () => {
    mount();
    const d = await open();
    expect(box(d, 'Folder name')).toHaveFocus();
    expect(box(d, 'Folder name')).toHaveAttribute('maxlength', '200');
    expect(radio(d, 'Only me')).toBeChecked();
    expect(button(d, 'Create')).toBeDisabled();
    fill(d, '  Chillers ', 'First');
    await press(d, 'Create');
    await waitFor(() => expect(where()).toBe('/dashboards/my/new-1?edit=1'));
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({
      method: 'POST',
      body: { kind: 'dashboard', scope: 'private', name: 'First', folder: 'Chillers' },
    });
    await waitFor(() => expect(shown()).toBe('Chillers'));
  });

  it('the Library options entry opens it; Escape returns focus to the opener', async () => {
    mount();
    await ready();
    const menu = screen.getByRole('button', { name: 'Library options' });
    menu.focus();
    fireEvent.click(menu);
    fireEvent.click(screen.getByRole('menuitem', { name: 'New folder' }));
    const d = await windowOf();
    fireEvent.keyDown(box(d, 'Folder name'), { key: 'Escape' });
    expect(menu).toHaveFocus();
    const again = await open();
    fireEvent.keyDown(box(again, 'Folder name'), { key: 'Escape' });
    expect(newFolderButton()).toHaveFocus();
  });

  it.each(['1 - plant energy', '2 - Operations', 'MY DASHBOARDS', '3 - My Dashboards'])(
    'refuses the built-in name "%s"',
    async (name) => {
      mount();
      const d = await open();
      fill(d, name, 'First');
      expect(within(d).getByRole('alert')).toHaveTextContent(
        `"${name}" is a built-in folder. Choose another name.`,
      );
      expect(button(d, 'Create')).toBeDisabled();
      fireEvent.submit(d.querySelector('form')!);
      expect(writes).toHaveLength(0);
    },
  );

  it('a blank folder name is not sent', async () => {
    mount();
    const d = await open();
    fill(d, '   ', 'First');
    expect(within(d).getByRole('alert')).toHaveTextContent('Enter a folder name');
    fireEvent.submit(d.querySelector('form')!);
    expect(writes).toHaveLength(0);
  });

  it('an existing folder keeps its shown spelling', async () => {
    mount();
    const d = await open();
    fill(d, 'pUMPS', 'Third');
    await press(d, 'Create');
    expect(writes[0]!.body).toMatchObject({ folder: 'Pumps' });
  });

  it('engineer: "Everyone on this site" creates the folder shared', async () => {
    mount();
    const d = await open();
    fill(d, 'Chillers', 'First');
    fireEvent.click(radio(d, 'Everyone on this site'));
    await press(d, 'Create');
    expect(writes[0]!.body).toMatchObject({ scope: 'shared', folder: 'Chillers' });
  });

  it('operator may create a private folder only', async () => {
    role = 'operator';
    mount();
    const d = await open();
    expect(radio(d, 'Everyone on this site (engineers and admins only)')).toBeDisabled();
  });

  it('viewer: the button and the entry are off with the reason', async () => {
    role = 'viewer';
    mount();
    const why = 'Your role cannot change library items.';
    await waitFor(() => expect(newFolderButton()).toHaveAttribute('title', why));
    expect(newFolderButton()).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Library options' }));
    expect(screen.getByRole('menuitem', { name: 'New folder' })).toBeDisabled();
  });

  it('a double submit sends one request; a refusal keeps the window and both names', async () => {
    answer = () => json({}, 403);
    mount();
    const d = await open();
    fill(d, 'Chillers', 'First');
    await act(async () => {
      fireEvent.submit(d.querySelector('form')!);
      fireEvent.submit(d.querySelector('form')!);
    });
    expect(await within(d).findByRole('alert')).toHaveTextContent('Could not create this item.');
    expect(box(d, 'Folder name')).toHaveValue('Chillers');
    expect(box(d, 'Name of its first dashboard')).toHaveValue('First');
    expect(writes).toHaveLength(1);
  });

  it('"+" with a folder open still creates in "My Dashboards"', async () => {
    mount('/dashboards/my/p-1');
    await screen.findByText('1 - Pump one');
    fireEvent.click(screen.getByRole('button', { name: 'New dashboard' }));
    const d = await screen.findByRole('dialog', { name: 'New dashboard' });
    expect(within(d).queryByRole('textbox', { name: 'Folder name' })).toBeNull();
    type(d, 'Name', 'Loose');
    await press(d, 'Create');
    expect(writes[0]!.body).toMatchObject({ folder: '' });
  });
});

describe('Move to folder (D3)', () => {
  it('offers no folder, every folder and a new one, starting on the current folder', async () => {
    mount('/dashboards/my/p-1');
    await screen.findByText('1 - Pump one');
    const d = await openMove('Pump one');
    expect(
      within(d)
        .getAllByRole('radio')
        .map((r) => r.parentElement!.textContent),
    ).toEqual(['My Dashboards (no folder)', 'Boilers', 'Pumps', 'New folder']);
    expect(radio(d, 'Pumps')).toBeChecked();
    expect(radio(d, 'Pumps')).toHaveFocus();
    expect(button(d, 'Move')).toBeDisabled();
    fireEvent.keyDown(radio(d, 'Pumps'), { key: 'Escape' });
    expect(kebab('Pump one')).toHaveFocus();
  });

  it('moves with one PATCH and If-Match; the panel follows the open dashboard', async () => {
    mount('/dashboards/my/p-1');
    await screen.findByText('1 - Pump one');
    const d = await openMove('Pump one');
    fireEvent.click(radio(d, 'Boilers'));
    await act(async () => {
      fireEvent.submit(d.querySelector('form')!);
      fireEvent.submit(d.querySelector('form')!);
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes).toEqual([
      {
        method: 'PATCH',
        path: expect.stringMatching(/\/library\/items\/p-1$/),
        ifMatch: '3',
        body: { folder: 'Boilers' },
      },
    ]);
    await waitFor(() => expect(shown()).toBe('Boilers'));
    expect(screen.getByRole('link', { name: /Pump one/ })).toHaveAttribute(
      'href',
      '/dashboards/my/p-1',
    );
    expect(where()).toBe('/dashboards/my/p-1');
  });

  it.each([
    ['', 'My Dashboards (no folder)'],
    ['Chillers', null],
    ['Boilers', ' bOILERS '],
  ])('sends folder "%s"', async (folder, pick) => {
    mount('/dashboards/my/p-1');
    await screen.findByText('1 - Pump one');
    const d = await openMove('Pump one');
    if (pick === 'My Dashboards (no folder)') fireEvent.click(radio(d, pick));
    else type(d, 'New folder name', pick ?? '  Chillers ');
    await press(d, 'Move');
    expect(writes[0]!.body).toEqual({ folder });
  });

  it('refuses built-in names and a move to where it already is', async () => {
    mount('/dashboards/my/p-1');
    await screen.findByText('1 - Pump one');
    const d = await openMove('Pump one');
    type(d, 'New folder name', '1 - Plant ENERGY');
    expect(within(d).getByRole('alert')).toHaveTextContent('is a built-in folder');
    expect(button(d, 'Move')).toBeDisabled();
    fireEvent.submit(d.querySelector('form')!);
    type(d, 'New folder name', 'pumps');
    expect(button(d, 'Move')).toBeDisabled();
    type(d, 'New folder name', '  ');
    expect(button(d, 'Move')).toBeDisabled();
    fireEvent.submit(d.querySelector('form')!);
    expect(writes).toHaveLength(0);
  });

  it('the last dashboard moved out of a browsed folder: the folder is gone', async () => {
    mount('/dashboards/my/p-1');
    await screen.findByText('1 - Pump one');
    back();
    openFolder('Boilers');
    const d = await openMove('Boiler room');
    fireEvent.click(radio(d, 'My Dashboards (no folder)'));
    await press(d, 'Move');
    await waitFor(() => expect(shown()).toBe('Pumps'));
    back();
    expect(names()).not.toContain('Boilers');
  });

  it.each([
    [409, 'This item was changed elsewhere. Refresh the list, then move again.'],
    [403, 'Could not move this item.'],
  ])('a %s keeps the window and the choice', async (status, text) => {
    answer = () => json({ details: { currentRevision: 9 } }, status);
    mount('/dashboards/my/p-1');
    await screen.findByText('1 - Pump one');
    const d = await openMove('Pump one');
    fireEvent.click(radio(d, 'Boilers'));
    await press(d, 'Move');
    expect(await within(d).findByRole('alert')).toHaveTextContent(text);
    expect(radio(d, 'Boilers')).toBeChecked();
    expect(writes).toHaveLength(1);
  });

  it.each([200, 403])('closed while running (%s): nothing happens later', async (status) => {
    let release!: (r: Response) => void;
    answer = () => new Promise<Response>((res) => (release = res));
    mount('/dashboards/my/p-1');
    await screen.findByText('1 - Pump one');
    const d = await openMove('Pump one');
    fireEvent.click(radio(d, 'Boilers'));
    await press(d, 'Move');
    await press(d, 'Cancel');
    const other = await openMove('Pump two');
    await act(async () => release(json({ ...db[1] }, status)));
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(other).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(where()).toBe('/dashboards/my/p-1');
  });

  it('built-in dashboards have no "Move to folder"', async () => {
    mount();
    await ready();
    expect(within(rowMenu('Plant Summary')).queryByRole('menuitem', { name: /Move/ })).toBeNull();
  });

  it.each([
    ['viewer', 'private', false],
    ['viewer', 'shared', false],
    ['operator', 'private', true],
    ['operator', 'shared', false],
    ['engineer', 'private', true],
    ['engineer', 'shared', true],
    ['admin', 'shared', true],
  ])('%s on a %s dashboard: allowed %s', async (r, scope, allowed) => {
    role = r;
    db = [scope === 'shared' ? sharedBy('s', 'Ops', '') : item('s', 'Ops')];
    mount('/dashboards/my/s');
    await screen.findByText('1 - Ops');
    await act(() => new Promise((res) => setTimeout(res, 20)));
    const move = entry('Ops', /^Move to folder/);
    const why =
      scope === 'shared'
        ? 'Only engineers and admins can change shared dashboards.'
        : 'Your role cannot change library items.';
    if (allowed) {
      await waitFor(() => expect(move).toBeEnabled());
      expect(move.textContent).toBe('Move to folder');
    } else {
      await waitFor(() => expect(move).toHaveAttribute('title', why));
      expect(move).toBeDisabled();
      expect(move.textContent).toBe(
        scope === 'shared' ? 'Move to folder (engineers and admins only)' : 'Move to folder',
      );
    }
  });
});

describe('Duplicate and copies (D5)', () => {
  async function run(name: string, label: string) {
    await screen.findByText(new RegExp(name));
    await act(() => new Promise((r) => setTimeout(r, 20)));
    const chosen = entry(name, label);
    await act(async () => {
      fireEvent.click(chosen);
    });
    await waitFor(() => expect(writes).toHaveLength(1));
    return writes[0]!.body;
  }

  it.each([
    ['own private', item('x', 'Mine', 'Pumps'), 'Pumps'],
    ['own shared', sharedBy('x', 'Mine', 'Pumps', 'u1'), 'Pumps'],
    ['someone else’s shared', sharedBy('x', 'Mine', 'Pumps'), ''],
    ['own with a built-in folder name', item('x', 'Mine', '2 - Operations'), ''],
  ])('%s', async (_what, stored, folder) => {
    db = [stored];
    mount('/dashboards/my/x');
    expect(await run('Mine', 'Duplicate')).toMatchObject({ folder, scope: 'private' });
  });

  it('a duplicate sends the shown spelling of the folder', async () => {
    db = [
      item('a', 'First', 'Pumps', { createdAt: '2026-01-01T00:00:00.000Z' }),
      item('x', 'Mine', 'PUMPS'),
    ];
    mount('/dashboards/my/x');
    expect(await run('Mine', 'Duplicate')).toMatchObject({ folder: 'Pumps' });
  });

  it('"Copy to Shared Dashboards" goes to no folder', async () => {
    db = [item('x', 'Mine', 'Pumps')];
    mount('/dashboards/my/x');
    expect(await run('Mine', 'Copy to Shared Dashboards')).toMatchObject({
      folder: '',
      scope: 'shared',
    });
  });
});
