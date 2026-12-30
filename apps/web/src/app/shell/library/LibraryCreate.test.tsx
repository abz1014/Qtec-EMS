import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '@/app/auth/AuthProvider';
import { LibraryV2 } from '../LibraryV2';
import { parseV2Route, type V2Route } from '../librarySpec';

// The create buttons of the library panel (footer "+" and the options menu) and the New dashboard window.

const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });

let posts: Record<string, unknown>[] = [];
let answer: () => Promise<Response> | Response;
let role = 'engineer';

beforeEach(() => {
  posts = [];
  role = 'engineer';
  answer = () =>
    json({
      id: 'new-1',
      kind: 'dashboard',
      scope: 'private',
      name: 'Night shift',
      folder: '',
      revision: 1,
      doc: {},
    });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://localhost');
      if (url.pathname.endsWith('/auth/me'))
        return json({
          user: { id: 'u1', username: 'u', displayName: 'U', role },
          authEnabled: true,
        });
      if (init?.method === 'POST') {
        posts.push(JSON.parse(String(init.body)));
        return answer();
      }
      return json({ system: [], shared: [], mine: [] });
    }),
  );
  localStorage.clear();
});
afterEach(() => vi.unstubAllGlobals());

function Where() {
  const l = useLocation();
  return <span data-testid="where">{l.pathname + l.search}</span>;
}
const where = () => screen.getByTestId('where').textContent;

function mount(path: string, withAuth = true) {
  const route = parseV2Route(path) as V2Route;
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const lib = <LibraryV2 route={route} onCollapsed={() => {}} />;
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        {withAuth ? <AuthProvider>{lib}</AuthProvider> : lib}
        <Where />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const foot = () =>
  [...document.querySelectorAll('.lib-foot-btns button')].map((b) => b.getAttribute('aria-label'));
const plus = () => screen.getByRole('button', { name: 'New dashboard' });
const menuButton = () => screen.getByRole('button', { name: 'Library options' });
const openMenu = () => {
  fireEvent.click(menuButton());
  return screen.getByRole('menu', { name: 'Library options' });
};
/** The role arrives with /auth/me; until then everything that needs one is disabled. */
const ready = () => waitFor(() => expect(plus()).toBeEnabled());

describe('which buttons each panel has', () => {
  const PANELS: [string, string[], string[]][] = [
    [
      '/dashboards/plant-energy/summary',
      ['New dashboard', 'New folder', 'Home'],
      ['New dashboard', 'New folder'],
    ],
    ['/diagrams/one-line', ['Home'], []],
    ['/trends/site-load', ['New trend', 'Home'], ['New trend']],
    ['/alarms/active', ['New view', 'Home'], ['New view']],
    ['/reports/energy-usage', ['Home'], []],
    ['/saved-reports', ['Home'], []],
    ['/whats-new', ['Home'], []],
  ];
  it.each(PANELS)('%s', (path, buttons, entries) => {
    mount(path, false);
    expect(foot()).toEqual(buttons);
    if (!entries.length)
      expect(screen.queryByRole('button', { name: 'Library options' })).toBeNull();
    else
      expect(
        within(openMenu())
          .getAllByRole('menuitem')
          .map((m) => m.textContent),
      ).toEqual(entries);
    expect(screen.queryByText('Import')).toBeNull();
    expect(screen.queryByRole('button', { name: 'New folder' }) !== null).toBe(
      path.startsWith('/dashboards'),
    );
    for (const b of buttons.slice(0, -1))
      expect(screen.getByRole('button', { name: b })).toHaveAttribute('title', b);
  });
});

describe('by role', () => {
  const REASONS: [string, string, string][] = [
    ['/dashboards/plant-energy/summary', 'New dashboard', 'Your role cannot change library items.'],
    ['/alarms/active', 'New view', 'Your role cannot save views'],
  ];
  it.each(REASONS)(
    'viewer on %s: "+" and the entry are off, with the reason',
    async (path, name, why) => {
      role = 'viewer';
      mount(path);
      const button = screen.getByRole('button', { name });
      await waitFor(() => expect(button).toHaveAttribute('title', why));
      expect(button).toBeDisabled();
      const entry = within(openMenu()).getByRole('menuitem', { name });
      expect(entry).toBeDisabled();
      expect(entry).toHaveAttribute('title', why);
      fireEvent.click(entry);
      fireEvent.click(button);
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(where()).toBe(path);
    },
  );

  it.each(['operator', 'engineer'])('%s can use "+" on Dashboards and Alarms', async (r) => {
    role = r;
    mount('/alarms/active');
    await waitFor(() => expect(screen.getByRole('button', { name: 'New view' })).toBeEnabled());
    cleanup();
    mount('/dashboards/plant-energy/summary');
    await ready();
  });

  it.each(['viewer', 'operator', 'engineer'])('%s: "New trend" goes to the new trend page', (r) => {
    role = r;
    mount('/trends/site-load');
    fireEvent.click(screen.getByRole('button', { name: 'New trend' }));
    expect(where()).toBe('/trends/new');
  });

  it('the menu entry "New trend" goes there too', () => {
    mount('/trends/site-load', false);
    fireEvent.click(within(openMenu()).getByRole('menuitem', { name: 'New trend' }));
    expect(where()).toBe('/trends/new');
  });
});

describe('New dashboard window', () => {
  const PATH = '/dashboards/plant-energy/summary';
  async function open() {
    await ready();
    plus().focus();
    fireEvent.click(plus());
    return screen.findByRole('dialog', { name: 'New dashboard' });
  }
  const nameBox = (d: HTMLElement) => within(d).getByRole('textbox', { name: 'Name' });
  const createButton = (d: HTMLElement) => within(d).getByRole('button', { name: 'Create' });
  const type = (d: HTMLElement, value: string) =>
    fireEvent.change(nameBox(d), { target: { value } });

  it('opens with focus in the name, "Only me" preselected, and needs a name', async () => {
    mount(PATH);
    const d = await open();
    expect(nameBox(d)).toHaveFocus();
    expect(nameBox(d)).toHaveAttribute('maxlength', '200');
    expect(within(d).getByRole('radio', { name: 'Only me' })).toBeChecked();
    expect(createButton(d)).toBeDisabled();
    type(d, '   ');
    expect(createButton(d)).toBeDisabled();
    expect(within(d).getByRole('alert')).toHaveTextContent('Enter a name');
    fireEvent.submit(d.querySelector('form')!);
    expect(posts).toHaveLength(0);
  });

  it('the menu entry opens the same window', async () => {
    mount(PATH);
    await ready();
    fireEvent.click(within(openMenu()).getByRole('menuitem', { name: 'New dashboard' }));
    expect(await screen.findByRole('dialog', { name: 'New dashboard' })).toBeInTheDocument();
  });

  it('creates a private empty dashboard with the trimmed name and opens it in edit mode', async () => {
    mount(PATH);
    const d = await open();
    type(d, '  Night shift  ');
    fireEvent.click(createButton(d));
    await waitFor(() => expect(where()).toBe('/dashboards/my/new-1?edit=1'));
    expect(posts).toEqual([
      {
        kind: 'dashboard',
        scope: 'private',
        name: 'Night shift',
        folder: '',
        doc: { id: 'new', name: 'Night shift', schemaVersion: 1, gadgets: [] },
      },
    ]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('operator: "Everyone on this site" is off and says who may use it', async () => {
    role = 'operator';
    mount(PATH);
    const d = await open();
    expect(
      within(d).getByRole('radio', {
        name: 'Everyone on this site (engineers and admins only)',
      }),
    ).toBeDisabled();
  });

  it('engineer: "Everyone on this site" creates a shared dashboard', async () => {
    mount(PATH);
    const d = await open();
    type(d, 'Ops');
    fireEvent.click(within(d).getByRole('radio', { name: 'Everyone on this site' }));
    fireEvent.click(createButton(d));
    await waitFor(() => expect(posts[0]).toMatchObject({ scope: 'shared' }));
  });

  it('a double click or a double Enter sends one request', async () => {
    let release!: (r: Response) => void;
    answer = () => new Promise<Response>((res) => (release = res));
    mount(PATH);
    const d = await open();
    type(d, 'Ops');
    act(() => {
      fireEvent.submit(d.querySelector('form')!);
      fireEvent.submit(d.querySelector('form')!);
    });
    fireEvent.click(createButton(d));
    fireEvent.click(createButton(d));
    await waitFor(() => expect(posts).toHaveLength(1));
    await act(async () => release(json({ id: 'new-1' })));
    await waitFor(() => expect(where()).toBe('/dashboards/my/new-1?edit=1'));
    expect(posts).toHaveLength(1);
  });

  it.each([
    [403, 'Could not create this item.'],
    [502, 'The server did not answer, so we do not know if this was done.'],
  ])('a %s keeps the window and the typed name; nothing is sent again', async (status, text) => {
    answer = () => json({ message: 'no' }, status);
    mount(PATH);
    const d = await open();
    type(d, 'Ops');
    fireEvent.click(createButton(d));
    expect(await within(d).findByRole('alert')).toHaveTextContent(text);
    expect(nameBox(d)).toHaveValue('Ops');
    expect(where()).toBe(PATH);
    expect(posts).toHaveLength(1);
  });

  it('an answer after the window was closed does not move the page', async () => {
    let release!: (r: Response) => void;
    answer = () => new Promise<Response>((res) => (release = res));
    mount(PATH);
    const d = await open();
    type(d, 'Ops');
    fireEvent.click(createButton(d));
    await waitFor(() => expect(posts).toHaveLength(1));
    fireEvent.click(within(d).getByRole('button', { name: 'Cancel' }));
    await act(async () => release(json({ id: 'new-1' })));
    expect(where()).toBe(PATH);
  });

  it('Escape closes and focus returns to "+"', async () => {
    mount(PATH);
    const d = await open();
    fireEvent.keyDown(nameBox(d), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(plus()).toHaveFocus();
  });

  it('opened from the menu, focus returns to the menu button', async () => {
    mount(PATH);
    await ready();
    menuButton().focus();
    fireEvent.click(within(openMenu()).getByRole('menuitem', { name: 'New dashboard' }));
    const d = await screen.findByRole('dialog', { name: 'New dashboard' });
    fireEvent.keyDown(nameBox(d), { key: 'Escape' });
    expect(menuButton()).toHaveFocus();
  });
});
