import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UserDto } from '@qtech-ems/contracts';
import { AuthProvider, ME_KEY } from '@/app/auth';
import {
  authHandler,
  initMockAuth,
  MOCK_PASSWORD,
  resetMockUsers,
} from '@/shared/api/mock/handlers/auth';
import { AccountPage } from '@/features/account/AccountPage';
import { UsersPage } from './UsersPage';

/** The mock auth handler stands in for the API. */
function backend(role: 'admin' | 'viewer') {
  window.history.replaceState(null, '', `/?mockRole=${role}`);
  initMockAuth();
  resetMockUsers();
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

describe('Edit user, when someone else changed the user meanwhile', () => {
  /** Another administrator, from their own window. */
  const elsewhere = (body: object) =>
    fetch('/api/v1/users/u-operator', { method: 'PATCH', body: JSON.stringify(body) });
  const stored = async () =>
    ((await (await fetch('/api/v1/users')).json()) as UserDto[]).find(
      (u) => u.id === 'u-operator',
    )!;
  const open = async () => {
    wrap(backend('admin'), <UsersPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit operator' }));
    return screen.findByRole('dialog', { name: 'Edit operator' });
  };
  const rename = (dlg: HTMLElement) =>
    fireEvent.change(within(dlg).getByLabelText('Display name'), { target: { value: 'New name' } });
  const save = (dlg: HTMLElement) =>
    fireEvent.click(within(dlg).getByRole('button', { name: 'Save' }));
  const closed = () =>
    waitFor(() => expect(screen.queryByRole('dialog', { name: 'Edit operator' })).toBeNull());

  it('a new name does not enable a user who was disabled', async () => {
    const dlg = await open();
    await elsewhere({ disabled: true, disabledWas: false });
    rename(dlg);
    save(dlg);
    await closed();
    expect(await stored()).toMatchObject({ displayName: 'New name', disabled: true });
  });

  it('a new name does not give back a role that was taken away', async () => {
    const dlg = await open();
    await elsewhere({ role: 'viewer', roleWas: 'operator' });
    rename(dlg);
    save(dlg);
    await closed();
    expect(await stored()).toMatchObject({ displayName: 'New name', role: 'viewer' });
  });

  it('refuses a role change when the role was changed meanwhile, and saves nothing', async () => {
    const dlg = await open();
    await elsewhere({ role: 'viewer', roleWas: 'operator' });
    rename(dlg);
    fireEvent.change(within(dlg).getByLabelText('Role'), { target: { value: 'engineer' } });
    save(dlg);
    expect(await within(dlg).findByRole('alert')).toHaveTextContent(
      'Someone changed this user after you opened this window. Nothing was saved. Close it and look again.',
    );
    expect(await stored()).toMatchObject({ displayName: 'Mock operator', role: 'viewer' });
  });

  it('offers Save only after a change', async () => {
    const dlg = await open();
    const button = within(dlg).getByRole('button', { name: 'Save' });
    const off = () =>
      button.getAttribute('aria-disabled') === 'true' || (button as HTMLButtonElement).disabled;
    expect(off()).toBe(true);
    rename(dlg);
    expect(off()).toBe(false);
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

describe('a change whose answer does not say whether it was saved', () => {
  const MAY =
    'Database unavailable. It may have been saved. Check before you try again; if you changed your password, try the new one.';
  /** The mock backend, with every write answering as when the database line breaks at the commit. */
  const lost = () => {
    const qc = backend('admin');
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
      (init?.method ?? 'GET') === 'GET'
        ? real(input, init)
        : Promise.resolve(
            new Response(JSON.stringify({ statusCode: 503, message: 'Database unavailable' }), {
              status: 503,
            }),
          ),
    );
    return qc;
  };

  it('Users says that it may have been saved', async () => {
    wrap(lost(), <UsersPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add user' }));
    const dlg = await screen.findByRole('dialog', { name: 'Add user' });
    fireEvent.change(within(dlg).getByLabelText('Username'), { target: { value: 'new.person' } });
    fireEvent.change(within(dlg).getByLabelText('Display name'), { target: { value: 'New' } });
    fireEvent.change(within(dlg).getByLabelText('Initial password'), {
      target: { value: 'a-long-password' },
    });
    fireEvent.click(within(dlg).getByRole('button', { name: 'Add user' }));
    expect(await within(dlg).findByText(MAY)).toBeInTheDocument();
  });

  it('so does Change password', async () => {
    wrap(lost(), <AccountPage />);
    fireEvent.change(await screen.findByLabelText('Current password'), {
      target: { value: MOCK_PASSWORD },
    });
    fireEvent.change(screen.getByLabelText('New password'), {
      target: { value: 'a-long-password' },
    });
    fireEvent.change(screen.getByLabelText('Repeat new password'), {
      target: { value: 'a-long-password' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Change password' }));
    expect(await screen.findByText(MAY)).toBeInTheDocument();
  });
});
