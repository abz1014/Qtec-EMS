import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ROLES, permissionsForRole, type MeResponse, type Role } from '@qtech-ems/contracts';
import {
  createMemoryRouter,
  RouterProvider,
  useLocation,
  type RouteObject,
} from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, request } from '@/shared/api/client';
import { connectLive } from '@/shared/live/connection';
import { createLiveStore } from '@/shared/live/store';
import {
  AuthRoot,
  Gate,
  INVALID_MESSAGE,
  LOCKED_MESSAGE,
  LoginPage,
  ME_KEY,
  RequireAuth,
  RequireRole,
  UserMenu,
  permissionReason,
  safeReturnTo,
} from '.';

/** Minimal stand-in for user-event (not a dependency): typing sets the value, clicking clicks. */
const userEvent = {
  setup: () => ({
    type: async (el: HTMLElement, text: string) => {
      fireEvent.change(el, { target: { value: text } });
    },
    click: async (el: HTMLElement) => {
      fireEvent.click(el);
    },
  }),
  click: async (el: HTMLElement) => {
    fireEvent.click(el);
  },
};

class NoopEventSource {
  onopen = null;
  onerror = null;
  addEventListener() {}
  close() {}
}

const meFor = (role: Role, authEnabled = true): MeResponse => ({
  user: { id: `u-${role}`, username: role, displayName: `Name ${role}`, role },
  permissions: permissionsForRole(role),
  authEnabled,
});
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });

function Where() {
  const l = useLocation();
  return <p data-testid="where">{`${l.pathname}${l.search}`}</p>;
}

function renderApp(opts: { path: string; me?: MeResponse | null; page?: React.ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  if (opts.me !== undefined) qc.setQueryData(ME_KEY, opts.me);
  const routes: RouteObject[] = [
    {
      element: <AuthRoot />,
      children: [
        {
          path: '/login',
          element: (
            <>
              <LoginPage />
              <Where />
            </>
          ),
        },
        {
          element: <RequireAuth />,
          children: [
            {
              path: '*',
              element: (
                <>
                  <Where />
                  <UserMenu />
                  {opts.page ?? <h1>Private page</h1>}
                </>
              ),
            },
          ],
        },
      ],
    },
  ];
  const router = createMemoryRouter(routes, { initialEntries: [opts.path] });
  render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { router, qc };
}

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.stubGlobal('EventSource', NoopEventSource);
  fetchMock = vi.fn(async () => json({}));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('permission gating per role', () => {
  const page = (
    <>
      <Gate permission="hierarchy.write">
        <button>Save hierarchy</button>
      </Gate>
      <Gate permission="library.write.private">
        <button>Add my item</button>
      </Gate>
      <RequireRole permission="users.manage" fallback={<p>no users</p>}>
        <p>user admin</p>
      </RequireRole>
    </>
  );
  const expected: Record<Role, { hierarchy: boolean; library: boolean; admin: boolean }> = {
    viewer: { hierarchy: false, library: false, admin: false },
    operator: { hierarchy: false, library: true, admin: false },
    engineer: { hierarchy: true, library: true, admin: false },
    admin: { hierarchy: true, library: true, admin: true },
  };
  it.each(ROLES)('%s', (role) => {
    renderApp({ path: '/x', me: meFor(role), page });
    const e = expected[role];
    const save = screen.getByRole('button', { name: 'Save hierarchy' });
    const add = screen.getByRole('button', { name: 'Add my item' });
    const disabled = (b: HTMLElement) => b.getAttribute('aria-disabled') === 'true';
    expect(disabled(save)).toBe(!e.hierarchy);
    expect(disabled(add)).toBe(!e.library);
    expect(screen.queryByText('user admin') !== null).toBe(e.admin);
    expect(screen.queryByText('no users') !== null).toBe(!e.admin);
    const tips = screen.queryAllByRole('tooltip', { hidden: true }).map((t) => t.textContent);
    expect(tips).toEqual([
      ...(e.hierarchy ? [] : ['Engineers can change this']),
      ...(e.library ? [] : ['Operators can change this']),
    ]);
  });

  it('explains in plain language', () => {
    expect(permissionReason('hierarchy.write')).toBe('Engineers can change this');
    expect(permissionReason('library.write.private')).toBe('Operators can change this');
    expect(permissionReason('users.manage')).toBe('Only administrators can change this');
  });

  it('RequireRole shows a notice by default', () => {
    renderApp({
      path: '/x',
      me: meFor('viewer'),
      page: (
        <RequireRole permission="users.manage">
          <p>secret</p>
        </RequireRole>
      ),
    });
    expect(screen.queryByText('secret')).toBeNull();
    expect(screen.getByText('You do not have access to this page')).toBeInTheDocument();
  });
});

describe('returnTo', () => {
  it('accepts only same-origin paths', () => {
    expect(safeReturnTo('/trends/energy?a=1')).toBe('/trends/energy?a=1');
    for (const bad of [
      null,
      '',
      'https://evil.example',
      '//evil.example',
      '/\\evil',
      '/\t/evil.example',
      '/\n/evil.example',
      '/a\\b',
      '/login',
      '/login?returnTo=/x',
    ])
      expect(safeReturnTo(bad)).toBe('/');
  });
});

describe('login flow', () => {
  it('signed-out visitors are sent to /login with returnTo, and come back after signing in', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const p = new URL(String(input), 'http://x').pathname;
      if (p.endsWith('/auth/me')) return json({ message: 'Unauthorized' }, 401);
      if (p.endsWith('/auth/login')) return json(meFor('engineer'));
      return json({});
    });
    renderApp({ path: '/trends/energy?range=7d' });
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.getByTestId('where')).toHaveTextContent(
      '/login?returnTo=%2Ftrends%2Fenergy%3Frange%3D7d',
    );
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Username'), 'engineer');
    await user.type(screen.getByLabelText('Password'), 'pw-123456789');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('heading', { name: 'Private page' })).toBeInTheDocument();
    expect(screen.getByTestId('where')).toHaveTextContent('/trends/energy?range=7d');
    const call = fetchMock.mock.calls.find((c) => String(c[0]).endsWith('/auth/login'))!;
    const init = call[1] as RequestInit;
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('same-origin');
    expect((init.headers as Record<string, string>)['X-EMS-CSRF']).toBe('1');
    expect(JSON.parse(init.body as string)).toEqual({
      username: 'engineer',
      password: 'pw-123456789',
    });
  });

  async function fail(status: number, message: string) {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) =>
      new URL(String(input), 'http://x').pathname.endsWith('/auth/me')
        ? json({}, 401)
        : json({ statusCode: status, message }, status),
    );
    renderApp({ path: '/login' });
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Username'), 'someone');
    await user.type(screen.getByLabelText('Password'), 'x');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    return screen.findByRole('alert');
  }
  it('shows one identical error for any failed login', async () => {
    expect(await fail(401, 'Invalid username or password')).toHaveTextContent(INVALID_MESSAGE);
    // stays on the login page, form usable again
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument();
  });
  it('shows the lockout message', async () => {
    expect(await fail(401, 'Too many attempts, try again later')).toHaveTextContent(LOCKED_MESSAGE);
  });

  it('shows a loading state while signing in', async () => {
    let release!: (r: Response) => void;
    fetchMock.mockImplementation((input: RequestInfo | URL) =>
      new URL(String(input), 'http://x').pathname.endsWith('/auth/me')
        ? Promise.resolve(json({}, 401))
        : new Promise<Response>((r) => (release = r)),
    );
    renderApp({ path: '/login' });
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Username'), 'a');
    await user.type(screen.getByLabelText('Password'), 'b');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('button', { name: /Signing in/ })).toBeDisabled();
    await act(async () => release(json(meFor('viewer'))));
  });

  it('a signed-in user opening /login is sent on to the app', async () => {
    renderApp({ path: '/login?returnTo=%2Falarms%2Fevents', me: meFor('viewer') });
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/alarms/events'));
  });
});

describe('401 handling', () => {
  it('any 401 while signed in redirects to /login with the current URL', async () => {
    fetchMock.mockImplementation(async () => json({ message: 'Unauthorized' }, 401));
    const { router } = renderApp({ path: '/alarms/events?kind=trip', me: meFor('viewer') });
    expect(await screen.findByRole('heading', { name: 'Private page' })).toBeInTheDocument();
    await act(async () => {
      await request('/events').catch(() => undefined);
    });
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(router.state.location.search).toBe('?returnTo=%2Falarms%2Fevents%3Fkind%3Dtrip');
  });

  it('a dropped live stream probes /auth/me, which turns a 401 into the redirect', async () => {
    fetchMock.mockImplementation(async () => json({ message: 'Unauthorized' }, 401));
    const { router } = renderApp({ path: '/dashboards', me: meFor('viewer') });
    await screen.findByRole('heading', { name: 'Private page' });
    let src!: { onerror: (() => void) | null };
    const stop = connectLive({
      store: createLiveStore(),
      minDelayMs: 60_000,
      createSource: () => {
        src = { onerror: null, onopen: null, addEventListener() {}, close() {} } as never;
        return src as never;
      },
      onFail: () => void api.me().catch(() => undefined),
    });
    await act(async () => src.onerror?.());
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    stop();
  });
});

describe('user menu', () => {
  it('shows role chip, user menu and signs out', async () => {
    fetchMock.mockImplementation(async () => new Response(null, { status: 204 }));
    const { router } = renderApp({ path: '/dashboards', me: meFor('admin') });
    expect(screen.getByText('Administrator')).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /User menu/ }));
    expect(screen.getByRole('menuitem', { name: /Users/ })).toBeInTheDocument();
    await user.click(screen.getByRole('menuitem', { name: /Sign out/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    const out = fetchMock.mock.calls.find((c) => String(c[0]).endsWith('/auth/logout'))!;
    expect((out[1] as RequestInit).method).toBe('POST');
  });

  it('hides Users for non-admins', async () => {
    renderApp({ path: '/dashboards', me: meFor('operator') });
    await userEvent.click(screen.getByRole('button', { name: /User menu/ }));
    expect(screen.queryByRole('menuitem', { name: /Users/ })).toBeNull();
    expect(screen.getByRole('menuitem', { name: /My account/ })).toBeInTheDocument();
  });

  it('keeps "Local access" when auth is disabled', () => {
    renderApp({ path: '/dashboards', me: meFor('engineer', false) });
    expect(screen.getByText('Local access')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'engineer (engineer)' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /User menu/ })).toBeNull();
  });
});

describe('Sign out whose answer is lost', () => {
  const WORDS = 'You may still be signed in. Try again.';

  async function signOut(answer: () => Response) {
    let next = answer;
    fetchMock.mockImplementation(async (input: RequestInfo | URL) =>
      new URL(String(input), 'http://x').pathname.endsWith('/auth/logout') ? next() : json({}),
    );
    const app = renderApp({ path: '/dashboards', me: meFor('engineer') });
    fireEvent.click(screen.getByRole('button', { name: /User menu/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Sign out/ }));
    return { ...app, answers: (n: () => Response) => (next = n) };
  }

  it.each([
    [
      'no answer',
      () => {
        throw new TypeError('Failed to fetch');
      },
    ],
    ['a gateway error', () => json({ message: 'Bad gateway' }, 502)],
    ['a refusal that is not 401', () => json({ message: 'Forbidden' }, 403)],
  ])('%s: says so, shows no plant data, and can be tried again', async (_name, answer) => {
    const app = await signOut(answer as () => Response);
    expect(await screen.findByRole('alert')).toHaveTextContent(WORDS);
    expect(screen.queryByRole('heading', { name: 'Private page' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Sign in' })).toBeNull();
    app.answers(() => new Response(null, { status: 204 }));
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(app.router.state.location.search).toBe('');
    expect(screen.queryByText(WORDS)).toBeNull();
  });

  it('a 401 means the session is already gone: the login page, no words', async () => {
    await signOut(() => json({ message: 'Unauthorized' }, 401));
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.queryByText(WORDS)).toBeNull();
  });
});
