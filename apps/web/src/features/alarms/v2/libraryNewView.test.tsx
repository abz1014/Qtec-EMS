import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Role } from '@qtech-ems/contracts';
import { AuthProvider } from '@/app/auth';
import { LibraryV2 } from '@/app/shell/LibraryV2';
import { parseV2Route } from '@/app/shell/librarySpec';
import { backend, type Override } from '@/features/setup/testBackend';
import { AlarmsEntry } from './AlarmsEntry';

// The library's "New view" ("+" on the Alarms panel) opens the page's Save view window.
vi.mock('@/design/charts/presets', async (orig) => ({
  ...(await orig<typeof import('@/design/charts/presets')>()),
  PresetChart: () => <div data-testid="preset-chart" />,
}));

afterEach(() => vi.unstubAllGlobals());

let here: ReturnType<typeof useLocation>;
function Shell() {
  here = useLocation();
  return (
    <>
      <LibraryV2 route={parseV2Route(here.pathname)!} onCollapsed={() => {}} />
      <AlarmsEntry />
    </>
  );
}

function boot(role: Role, path: string, override?: Override) {
  const b = backend(role, override);
  render(
    <QueryClientProvider client={b.qc}>
      <MemoryRouter initialEntries={[path]}>
        <AuthProvider>
          <Shell />
        </AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return b;
}

const plus = () => screen.getByRole('button', { name: 'New view' });
const press = async () => {
  await waitFor(() => expect(plus()).toBeEnabled());
  plus().focus();
  fireEvent.click(plus());
};
const dialog = () => screen.findByRole('dialog', { name: 'Save view' });
const saveViewButton = () => screen.findByRole('button', { name: 'Save view' });
const save = (d: HTMLElement, name: string) => {
  fireEvent.change(within(d).getByRole('textbox', { name: 'View name' }), {
    target: { value: name },
  });
  fireEvent.click(within(d).getByRole('button', { name: 'Save' }));
};
const posted = (calls: { method: string; path: string; body: unknown }[]) =>
  calls.filter((c) => c.method === 'POST' && c.path === '/library/items').map((c) => c.body);

describe('New view', () => {
  it.each(['operator', 'engineer'] as const)(
    '%s: on Active it opens Save view and keeps the filter that is set',
    async (role) => {
      const b = boot(role, '/alarms/active');
      await saveViewButton();
      // the search is not in the URL, so it would be lost by a new page
      fireEvent.change(screen.getByRole('searchbox', { name: /Search alarms/i }), {
        target: { value: 'pump' },
      });
      await press();
      const d = await dialog();
      expect(within(d).getByRole('textbox', { name: 'View name' })).toHaveFocus();
      expect(here.pathname).toBe('/alarms/active');
      // used once: a reload or Back finds nothing to open
      expect(here.state).toBeNull();
      save(d, 'Pumps');
      await waitFor(() => expect(posted(b.calls)).toHaveLength(1));
      expect(posted(b.calls)[0]).toMatchObject({ doc: { view: 'active', q: 'pump' } });
    },
  );

  it('Escape closes it and focus returns to "+"; a second press opens it again', async () => {
    boot('operator', '/alarms/history');
    await saveViewButton();
    await press();
    const d = await dialog();
    fireEvent.keyDown(within(d).getByRole('textbox'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(plus()).toHaveFocus();
    expect(here.pathname).toBe('/alarms/history');
    await press();
    await dialog();
  });

  it('opened from the menu, focus returns to the menu button', async () => {
    boot('operator', '/alarms/unacked');
    await saveViewButton();
    const menu = screen.getByRole('button', { name: 'Library options' });
    await waitFor(() => expect(plus()).toBeEnabled());
    menu.focus();
    fireEvent.click(menu);
    fireEvent.click(screen.getByRole('menuitem', { name: 'New view' }));
    fireEvent.click(within(await dialog()).getByRole('button', { name: 'Cancel' }));
    expect(menu).toHaveFocus();
  });

  it.each(['/alarms/priority', '/alarms/events', '/alarms/incidents'])(
    'from %s it goes to Active and opens the window there',
    async (path) => {
      boot('operator', path);
      await press();
      await dialog();
      expect(here.pathname).toBe('/alarms/active');
      expect(here.state).toBeNull();
    },
  );

  it('a filter that cannot be saved: no window, and focus goes to the reason', async () => {
    boot('operator', '/alarms/active?source=nothing-here');
    await saveViewButton();
    const reason = 'This filter matches no meters, so it cannot be saved';
    await screen.findByText(reason);
    await press();
    await waitFor(() => expect(screen.getByText(reason)).toHaveFocus());
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(here.search).toBe('?source=nothing-here');
  });

  it('on an open saved view it stays there', async () => {
    const b = boot('operator', '/alarms/active');
    await saveViewButton();
    await press();
    save(await dialog(), 'Mine');
    await screen.findByRole('heading', { level: 1, name: 'Mine' });
    const path = here.pathname;
    expect(path).toMatch(/^\/alarms\/views\//);
    await saveViewButton();
    await press();
    await dialog();
    expect(here.pathname).toBe(path);
    expect(posted(b.calls)).toHaveLength(1);
  });

  it('on a saved view that no longer exists it goes to Active', async () => {
    boot('operator', '/alarms/views/gone-1');
    await screen.findByText(/no longer exists/);
    await press();
    await dialog();
    expect(here.pathname).toBe('/alarms/active');
  });

  it('viewer: "+" is off with the reason', async () => {
    boot('viewer', '/alarms/active');
    await saveViewButton();
    expect(plus()).toBeDisabled();
    expect(plus()).toHaveAttribute('title', 'Your role cannot save views');
  });
});

describe('Save view: a late answer', () => {
  const made = (id: string, status = 201) =>
    new Response(JSON.stringify(status === 201 ? { id } : { message: 'no' }), { status });
  /** Every POST waits until the test answers it. */
  function held() {
    const answers: ((r: Response) => void)[] = [];
    const b = boot('operator', '/alarms/active', ((method: string, path: string) =>
      method === 'POST' && path === '/library/items'
        ? new Promise<Response>((res) => answers.push(res))
        : undefined) as unknown as Override);
    const answer = (i: number, r: Response) => act(async () => answers[i]!(r));
    return { b, answer };
  }
  const openIt = async () => {
    fireEvent.click(await saveViewButton());
    return dialog();
  };
  const sent = async (name: string, count: number, calls: Parameters<typeof posted>[0]) => {
    const d = await openIt();
    save(d, name);
    await waitFor(() => expect(posted(calls)).toHaveLength(count));
    return d;
  };
  const cancel = (d: HTMLElement) =>
    fireEvent.click(within(d).getByRole('button', { name: 'Cancel' }));

  it.each([
    ['Cancel', (d: HTMLElement) => cancel(d)],
    [
      'Escape',
      (d: HTMLElement) => fireEvent.keyDown(within(d).getByRole('textbox'), { key: 'Escape' }),
    ],
  ])('after %s the page does not move', async (_how, close) => {
    const { b, answer } = held();
    close(await sent('Late', 1, b.calls));
    await answer(0, made('late-1'));
    expect(here.pathname).toBe('/alarms/active');
  });

  it('a late error does not show at the next opening', async () => {
    const { b, answer } = held();
    cancel(await sent('Late', 1, b.calls));
    await answer(0, made('late-1', 403));
    const d = await openIt();
    expect(within(d).queryByRole('alert')).toBeNull();
  });

  it('after the button is gone the page does not move', async () => {
    const { b, answer } = held();
    await sent('Late', 1, b.calls);
    // By Priority has no toolbar: the button unmounts
    fireEvent.click(screen.getByRole('link', { name: /By Priority/ }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save view' })).toBeNull());
    await answer(0, made('late-1'));
    expect(here.pathname).toBe('/alarms/priority');
  });

  it.each([201, 403])(
    'opened again meanwhile, the old answer (%s) leaves the new window alone',
    async (status) => {
      const { b, answer } = held();
      cancel(await sent('First', 1, b.calls));
      const d = await openIt();
      fireEvent.change(within(d).getByRole('textbox'), { target: { value: 'Second' } });
      await answer(0, made('late-1', status));
      expect(screen.getByRole('dialog', { name: 'Save view' })).toBeInTheDocument();
      expect(within(d).getByRole('textbox')).toHaveValue('Second');
      expect(within(d).queryByRole('alert')).toBeNull();
      expect(here.pathname).toBe('/alarms/active');
    },
  );

  it('opened again while the first still runs, Save sends and opens the new view', async () => {
    const { b, answer } = held();
    cancel(await sent('First', 1, b.calls));
    const d = await openIt();
    fireEvent.change(within(d).getByRole('textbox'), { target: { value: 'Second' } });
    expect(within(d).getByRole('button', { name: 'Save' })).toBeEnabled();
    fireEvent.click(within(d).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(posted(b.calls)).toHaveLength(2));
    await answer(1, made('second-1'));
    await waitFor(() => expect(here.pathname).toBe('/alarms/views/second-1'));
    await answer(0, made('first-1'));
    expect(here.pathname).toBe('/alarms/views/second-1');
  });

  it('a double submit of one opening still sends one request', async () => {
    const { b } = held();
    const d = await openIt();
    fireEvent.change(within(d).getByRole('textbox'), { target: { value: 'Once' } });
    act(() => {
      fireEvent.submit(d.querySelector('form')!);
      fireEvent.submit(d.querySelector('form')!);
    });
    await waitFor(() => expect(posted(b.calls)).toHaveLength(1));
  });
});
