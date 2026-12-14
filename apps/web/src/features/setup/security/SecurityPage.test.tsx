import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SECURITY_SETTING_BOUNDS, SYSTEM_SETTING_DEFAULTS } from '@qtech-ems/contracts';
import { backend, wrap } from '../testBackend';
import { SecurityPage } from './SecurityPage';

afterEach(() => vi.unstubAllGlobals());

/** Lets any request the click or submit started reach the fetch stub before the test asserts. */
const settled = () => act(() => new Promise<void>((r) => setTimeout(r, 50)));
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

  it('shows the report files field with its hint and the audit minimum in the range', async () => {
    wrap(backend('admin').qc, <SecurityPage />);
    expect(await screen.findByLabelText('Keep report files (days)')).toHaveValue('90');
    expect(
      screen.getByText(/Report files older than this are deleted at 02:00\./),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/^30 to 36,500 days\. Blank keeps the audit log forever/),
    ).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Keep audit log (days)'), { target: { value: '29' } });
    expect(
      screen.getByText('Enter a whole number from 30 to 36,500, or leave blank'),
    ).toBeInTheDocument();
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
    expect(await screen.findByText('Enter a whole number from 8 to 128')).toBeInTheDocument();
    const save = screen.getByRole('button', { name: 'Save settings' });
    expect(aria(save)).toBe('true');
    fireEvent.click(save);
    await settled();
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
  });

  it('the idle limit may not pass the install limit', async () => {
    wrap(backend('admin').qc, <SecurityPage />);
    fireEvent.change(await screen.findByLabelText('Sign out after idle (minutes)'), {
      target: { value: '9999' },
    });
    expect(
      await screen.findByText("Above this system's limit of 720 minutes; lower it or leave blank"),
    ).toBeInTheDocument();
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

  it('keeps focus on Save through the busy state and after the save', async () => {
    wrap(backend('admin').qc, <SecurityPage />);
    fireEvent.change(await screen.findByLabelText('Lockout length (minutes)'), {
      target: { value: '20' },
    });
    const save = screen.getByRole('button', { name: 'Save settings' });
    save.focus();
    fireEvent.click(save);
    await screen.findByText('Security settings saved.');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Save settings' }));
    expect(document.activeElement).toBe(save);
  });

  it('clears the saved message on the next edit, in an always-present status node', async () => {
    wrap(backend('admin').qc, <SecurityPage />);
    const f = await screen.findByLabelText('Lockout length (minutes)');
    expect(screen.getAllByRole('status').some((n) => n.textContent === '')).toBe(true);
    fireEvent.change(f, { target: { value: '20' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    await screen.findByText('Security settings saved.');
    fireEvent.change(f, { target: { value: '21' } });
    expect(screen.queryByText('Security settings saved.')).toBeNull();
  });

  it('Discard is on for an invalid edit', async () => {
    wrap(backend('admin').qc, <SecurityPage />);
    const f = await screen.findByLabelText('Lockout length (minutes)');
    expect(aria(screen.getByRole('button', { name: 'Discard changes' }))).toBe('true');
    fireEvent.change(f, { target: { value: 'abc' } });
    expect(aria(screen.getByRole('button', { name: 'Discard changes' }))).toBeNull();
  });

  it('Enter in a field does nothing while a value is invalid', async () => {
    const { qc, calls } = backend('admin');
    wrap(qc, <SecurityPage />);
    fireEvent.change(await screen.findByLabelText('Minimum password length'), {
      target: { value: '2' },
    });
    fireEvent.submit(screen.getByLabelText('Minimum password length').closest('form')!);
    await settled();
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
  });

  it('shows the field labels, not raw key names, in an API error', async () => {
    const { qc } = backend('admin', (method) =>
      method === 'PUT'
        ? new Response(
            JSON.stringify({
              statusCode: 400,
              error: 'Bad Request',
              message: 'lockout_threshold must be a whole number between 3 and 50',
            }),
            { status: 400, headers: { 'Content-Type': 'application/json' } },
          )
        : undefined,
    );
    wrap(qc, <SecurityPage />);
    fireEvent.change(await screen.findByLabelText('Lockout length (minutes)'), {
      target: { value: '30' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Failed sign-ins before lockout must be a whole number between 3 and 50',
    );
  });

  it('a stored idle value above the system limit says why Save is blocked', async () => {
    const { qc } = backend('admin', (method, path) =>
      method === 'GET' && path === '/settings/security'
        ? new Response(
            JSON.stringify({
              values: { ...SYSTEM_SETTING_DEFAULTS, session_idle_minutes: 900 },
              bounds: SECURITY_SETTING_BOUNDS,
              sessionIdleEnvMaxMinutes: 720,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        : undefined,
    );
    wrap(qc, <SecurityPage />);
    expect(
      await screen.findByText("Above this system's limit of 720 minutes; lower it or leave blank"),
    ).toBeInTheDocument();
    expect(aria(screen.getByRole('button', { name: 'Save settings' }))).toBe('true');
  });

  it('shows the range in each help line and the placeholders', async () => {
    wrap(backend('admin').qc, <SecurityPage />);
    await screen.findByLabelText('Minimum password length');
    expect(screen.getByText(/^8 to 128 characters\./)).toBeInTheDocument();
    expect(screen.getByLabelText('Sign out after idle (minutes)')).toHaveAttribute(
      'placeholder',
      '720 (system limit)',
    );
    expect(screen.getByLabelText('Keep audit log (days)')).toHaveAttribute(
      'placeholder',
      'Forever',
    );
  });

  it('a background refetch with a newer server value does not undo it, and PUT sends only the edited key', async () => {
    let lockout = 5;
    const { qc, calls } = backend('admin');
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', async (i: RequestInfo | URL, init?: RequestInit) => {
      const res = await real(i, init);
      const m = (init?.method ?? 'GET').toUpperCase();
      if (m === 'GET' && String(i).includes('/settings/security')) {
        const body = (await res.json()) as { values: Record<string, unknown> };
        body.values.lockout_threshold = lockout;
        return new Response(JSON.stringify(body), { status: 200 });
      }
      return res;
    });
    wrap(qc, <SecurityPage />);
    const minLen = await screen.findByLabelText('Minimum password length');
    fireEvent.change(minLen, { target: { value: '12' } });
    lockout = 9; // another admin saved a new lockout meanwhile
    await qc.refetchQueries({ queryKey: ['settings', 'security'] });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    await screen.findByText('Security settings saved.');
    expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({ password_min_length: 12 });
  });

  it('with no edits, a newer server value reloads the form', async () => {
    let lockout = 5;
    const { qc } = backend('admin');
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', async (i: RequestInfo | URL, init?: RequestInit) => {
      const res = await real(i, init);
      if (
        (init?.method ?? 'GET').toUpperCase() === 'GET' &&
        String(i).includes('/settings/security')
      ) {
        const body = (await res.json()) as { values: Record<string, unknown> };
        body.values.lockout_threshold = lockout;
        return new Response(JSON.stringify(body), { status: 200 });
      }
      return res;
    });
    wrap(qc, <SecurityPage />);
    const f = await screen.findByLabelText('Failed sign-ins before lockout');
    expect(f).toHaveValue('5');
    lockout = 9;
    await qc.refetchQueries({ queryKey: ['settings', 'security'] });
    await waitFor(() => expect(f).toHaveValue('9'));
  });
});
