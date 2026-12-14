import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { backend, wrap } from '../testBackend';
import { SecurityPage } from './SecurityPage';

afterEach(() => vi.unstubAllGlobals());

const aria = (el: HTMLElement) => el.getAttribute('aria-disabled');

describe('SecurityPage', () => {
  it('shows the saved values and the audit export text', async () => {
    wrap(backend('admin').qc, <SecurityPage />);
    expect(await screen.findByLabelText('Minimum password length')).toHaveValue('10');
    expect(screen.getByLabelText('Failed sign-ins before lockout')).toHaveValue('5');
    expect(screen.getByLabelText('Keep audit log (days)')).toHaveValue('');
    expect(screen.getByText(/Export the audit log before lowering this value/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Security' })).toBeInTheDocument();
    expect(aria(screen.getByRole('button', { name: 'Save settings' }))).toBe('true');
  });

  it('saves only the changed key and reads it back', async () => {
    const { qc, calls } = backend('admin');
    wrap(qc, <SecurityPage />);
    const f = await screen.findByLabelText('Failed sign-ins before lockout');
    fireEvent.change(f, { target: { value: '8' } });
    const save = screen.getByRole('button', { name: 'Save settings' });
    expect(aria(save)).toBeNull();
    fireEvent.click(save);
    expect(await screen.findByText('Security settings saved.')).toBeInTheDocument();
    const put = calls.find((c) => c.method === 'PUT')!;
    expect(put.path).toBe('/settings/security');
    expect(put.body).toEqual({ lockout_threshold: 8 });
    expect(screen.getByLabelText('Failed sign-ins before lockout')).toHaveValue('8');
    expect(aria(screen.getByRole('button', { name: 'Save settings' }))).toBe('true');
  });

  it('an out-of-range value shows the bound and disables Save', async () => {
    const { qc, calls } = backend('admin');
    wrap(qc, <SecurityPage />);
    fireEvent.change(await screen.findByLabelText('Minimum password length'), {
      target: { value: '4' },
    });
    expect(await screen.findByText('Must be from 8 to 128')).toBeInTheDocument();
    const save = screen.getByRole('button', { name: 'Save settings' });
    expect(aria(save)).toBe('true');
    fireEvent.click(save);
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
  });

  it('the idle limit may not pass the install limit', async () => {
    wrap(backend('admin').qc, <SecurityPage />);
    fireEvent.change(await screen.findByLabelText('Sign out after idle (minutes)'), {
      target: { value: '9999' },
    });
    expect(await screen.findByText('Must be from 5 to 720, or blank')).toBeInTheDocument();
  });

  it('shows the API message when the save is refused', async () => {
    const { qc } = backend('admin', (method) =>
      method === 'PUT'
        ? new Response(
            JSON.stringify({ statusCode: 400, error: 'Bad Request', message: 'refused by API' }),
            { status: 400, headers: { 'Content-Type': 'application/json' } },
          )
        : undefined,
    );
    wrap(qc, <SecurityPage />);
    fireEvent.change(await screen.findByLabelText('Lockout length (minutes)'), {
      target: { value: '30' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('refused by API');
    expect(screen.getByLabelText('Lockout length (minutes)')).toHaveValue('30');
  });

  it('Save stays focusable (aria-disabled) while the request is pending', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const { qc } = backend('admin');
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', async (i: RequestInfo | URL, init?: RequestInit) => {
      if ((init?.method ?? 'GET').toUpperCase() === 'PUT') await gate;
      return real(i, init);
    });
    wrap(qc, <SecurityPage />);
    fireEvent.change(await screen.findByLabelText('Lockout length (minutes)'), {
      target: { value: '20' },
    });
    const save = screen.getByRole('button', { name: 'Save settings' });
    save.focus();
    fireEvent.click(save);
    const busy = await screen.findByRole('button', { name: 'Saving...' });
    expect(busy).not.toBeDisabled();
    expect(aria(busy)).toBe('true');
    release();
    await waitFor(() => expect(screen.getByText('Security settings saved.')).toBeInTheDocument());
  });

  it('discard puts the saved values back', async () => {
    wrap(backend('admin').qc, <SecurityPage />);
    const f = await screen.findByLabelText('Lockout length (minutes)');
    fireEvent.change(f, { target: { value: '99' } });
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
    expect(f).toHaveValue('15');
  });
});
