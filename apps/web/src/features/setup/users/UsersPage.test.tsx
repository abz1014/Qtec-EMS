import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider, ME_KEY } from '@/app/auth';
import { authHandler, initMockAuth, MOCK_PASSWORD } from '@/shared/api/mock/handlers/auth';
import { AccountPage } from '@/features/account/AccountPage';
import { UsersPage } from './UsersPage';

/** The mock auth handler stands in for the API. */
function backend(role: 'admin' | 'viewer') {
  window.history.replaceState(null, '', `/?mockRole=${role}`);
  initMockAuth();
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    return (
      authHandler({
        path: url.pathname.replace('/api/v1', ''),
        url,
        method: (init?.method ?? 'GET').toUpperCase(),
        body,
        headers: new Headers(init?.headers),
      }) ?? new Response('{}', { status: 404 })
    );
  });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(ME_KEY, {
    user: { id: `u-${role}`, username: role, displayName: `Mock ${role}`, role },
    permissions: [],
    authEnabled: true,
  });
  return qc;
}
const wrap = (qc: QueryClient, ui: React.ReactNode) =>
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <AuthProvider>{ui}</AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );

beforeEach(() => sessionStorage.clear());
afterEach(() => vi.unstubAllGlobals());

describe('UsersPage', () => {
  it('lists users, adds one, protects the own role', async () => {
    wrap(backend('admin'), <UsersPage />);
    const table = await screen.findByRole('table', { name: 'User accounts' });
    expect(within(table).getByText('former.staff')).toBeInTheDocument();
    expect(within(table).getByText('Disabled')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Add user' }));
    const dlg = await screen.findByRole('dialog', { name: 'Add user' });
    fireEvent.change(within(dlg).getByLabelText('Username'), { target: { value: 'new.person' } });
    fireEvent.change(within(dlg).getByLabelText('Display name'), {
      target: { value: 'New Person' },
    });
    fireEvent.change(within(dlg).getByLabelText('Initial password'), {
      target: { value: 'a-long-password' },
    });
    fireEvent.click(within(dlg).getByRole('button', { name: 'Add user' }));
    expect(await screen.findByText('new.person')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Edit admin' }));
    const edit = await screen.findByRole('dialog', { name: 'Edit admin' });
    expect(within(edit).getByLabelText('Role')).toBeDisabled();
    expect(within(edit).getByText('You cannot change your own role or access')).toBeInTheDocument();
  });
});

describe('AccountPage', () => {
  it('lists my sessions and changes the password', async () => {
    wrap(backend('viewer'), <AccountPage />);
    expect(await screen.findByText('Mock browser on control-room PC')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Current password'), {
      target: { value: MOCK_PASSWORD },
    });
    fireEvent.change(screen.getByLabelText('New password'), {
      target: { value: 'another-long-one' },
    });
    fireEvent.change(screen.getByLabelText('Repeat new password'), {
      target: { value: 'another-long-one' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Change password' }));
    expect(await screen.findByText(/Password changed/)).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByText('Mock browser on control-room PC')).not.toBeInTheDocument(),
    );
  });

  it('gates at the contracts floor (8), not a fixed 10, and shows the server message on a 400', async () => {
    wrap(backend('viewer'), <AccountPage />);
    await screen.findByLabelText('Current password');
    const type = (label: string, value: string) =>
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    type('Current password', 'not-the-password');
    type('New password', 'Short-7');
    type('Repeat new password', 'Short-7');
    expect(screen.getByText('Use at least 8 characters')).toBeInTheDocument();
    type('New password', 'Eight-8!');
    type('Repeat new password', 'Eight-8!');
    expect(screen.queryByText('Use at least 8 characters')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Change password' }));
    // the form submitted (8 characters pass the client gate); the server's message is shown
    expect(await screen.findByText('Current password is incorrect')).toBeInTheDocument();
  });
});

describe('a double click sends one request', () => {
  const posts = () =>
    vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST').length;
  const twice = (el: HTMLElement) =>
    act(async () => {
      fireEvent.click(el);
      fireEvent.click(el);
    });
  /** `backend` with the calls to `fetch` recorded. */
  const recorded = () => {
    const qc = backend('admin');
    vi.stubGlobal('fetch', vi.fn(globalThis.fetch));
    return qc;
  };

  it('"Add user"', async () => {
    wrap(recorded(), <UsersPage />);
    await screen.findByRole('table', { name: 'User accounts' });
    fireEvent.click(screen.getByRole('button', { name: 'Add user' }));
    const dlg = await screen.findByRole('dialog', { name: 'Add user' });
    fireEvent.change(within(dlg).getByLabelText('Username'), { target: { value: 'new.person' } });
    fireEvent.change(within(dlg).getByLabelText('Display name'), {
      target: { value: 'New Person' },
    });
    fireEvent.change(within(dlg).getByLabelText('Initial password'), {
      target: { value: 'a-long-password' },
    });
    await twice(within(dlg).getByRole('button', { name: 'Add user' }));
    expect(posts()).toBe(1);
  });

  it('"Change password"', async () => {
    wrap(recorded(), <AccountPage />);
    fireEvent.change(await screen.findByLabelText('Current password'), {
      target: { value: MOCK_PASSWORD },
    });
    fireEvent.change(screen.getByLabelText('New password'), {
      target: { value: 'a-long-password' },
    });
    fireEvent.change(screen.getByLabelText('Repeat new password'), {
      target: { value: 'a-long-password' },
    });
    await twice(screen.getByRole('button', { name: 'Change password' }));
    expect(posts()).toBe(1);
  });
});

describe('"Sign out" of a session whose answer is lost', () => {
  const lose = (status: number) => {
    const qc = backend('viewer');
    const real = globalThis.fetch;
    const row = (id: string, current: boolean) => ({
      id,
      current,
      createdAt: '2026-12-25T08:00:00Z',
      lastSeenAt: '2026-12-25T09:00:00Z',
      expiresAt: '2026-12-31T08:00:00Z',
      ip: '10.0.0.1',
      userAgent: id,
    });
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'DELETE') return new Response('{"message":"x"}', { status });
      if (String(input).endsWith('/auth/sessions'))
        return new Response(JSON.stringify([row('here', true), row('other', false)]));
      return real(input, init);
    });
    return qc;
  };
  const press = async () => {
    const other = (await screen.findAllByRole('button', { name: /^Sign out session from/ }))[1]!;
    fireEvent.click(other);
    return other;
  };

  it('says it may still be signed in and leaves the button for another try', async () => {
    wrap(lose(502), <AccountPage />);
    const button = await press();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'That session may still be signed in. Try again.',
    );
    await waitFor(() => expect(button).toBeEnabled());
  });

  it('the button does not wait for the list to be read again', async () => {
    const qc = lose(502);
    const answered = globalThis.fetch;
    let reads = 0;
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).endsWith('/auth/sessions') && ++reads > 1
        ? new Promise<Response>(() => {})
        : answered(input, init),
    );
    wrap(qc, <AccountPage />);
    const button = await press();
    await screen.findByRole('alert');
    await waitFor(() => expect(reads).toBe(2));
    await waitFor(() => expect(button).toBeEnabled());
  });

  it('a refusal keeps the words of the server', async () => {
    wrap(lose(403), <AccountPage />);
    await press();
    expect(await screen.findByRole('alert')).not.toHaveTextContent('may still be signed in');
  });
});
