import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
