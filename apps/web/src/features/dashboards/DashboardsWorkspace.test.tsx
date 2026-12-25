import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '@/app/auth';
import { initMockAuth } from '@/shared/api/mock/handlers/auth';
import { mockHandlers } from '@/shared/api/mock/handlers';
import { DashboardsWorkspace, clearSessionPeriods } from './DashboardsWorkspace';

/** Routes fetch through the real mock handlers (same rules as the API: 403/409/428). */
function installFetch() {
  const calls: { method: string; path: string; ifMatch: string | null }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://localhost');
      const path = url.pathname.replace(/^\/api\/v1/, '');
      const method = (init?.method ?? 'GET').toUpperCase();
      const headers = new Headers(init?.headers);
      calls.push({ method, path, ifMatch: headers.get('If-Match') });
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      for (const h of mockHandlers) {
        const res = h({ path, url, method, body, headers });
        if (res) return res;
      }
      return new Response(JSON.stringify({ statusCode: 404, error: 'Not Found', message: path }), {
        status: 404,
      });
    }),
  );
  return calls;
}

/** A write from "another browser": straight to the mock store with the right revision. */
async function otherWriter(id: string, doc: unknown, revision: number) {
  await fetch(`/api/v1/library/items/${id}`, {
    method: 'PUT',
    headers: { 'If-Match': String(revision), 'Content-Type': 'application/json' },
    body: JSON.stringify({ doc }),
  });
}

const wrap = (ui: React.ReactNode) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <AuthProvider>{ui}</AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
};

/** The mock auth session decides the role (same switch as ?mockRole= in the browser). */
function setRole(role: 'viewer' | 'operator' | 'engineer' | 'admin') {
  sessionStorage.clear();
  window.history.replaceState(null, '', `/?mockRole=${role}`);
  initMockAuth();
}

function renderWorkspace() {
  return wrap(<DashboardsWorkspace />);
}

const click = (el: HTMLElement) => fireEvent.click(el);
const btn = (name: string | RegExp) => screen.getByRole('button', { name });

/** New dashboard -> add a KPI gadget -> Save as <name> to <scope>. */
async function createDashboard(name: string, scope: 'My' | 'Shared' = 'My') {
  click(await screen.findByRole('button', { name: /New dashboard/ }));
  await screen.findByText(/New dashboard \(not saved yet\)/);
  click(btn('Add gadget'));
  const form = await screen.findByRole('dialog', { name: 'Add gadget' });
  click(within(form).getByRole('button', { name: 'Apply' }));
  await screen.findByRole('list', { name: 'Gadgets' });
  click(btn('Save as…'));
  const dlg = await screen.findByRole('dialog', { name: 'Save as…' });
  fireEvent.change(within(dlg).getByLabelText('Name'), { target: { value: name } });
  if (scope === 'Shared') {
    const radio = within(dlg).getByRole('radio', { name: /Shared/ });
    await waitFor(() => expect(radio).toBeEnabled());
    click(radio);
  }
  click(within(dlg).getByRole('button', { name: 'Save' }));
  await screen.findByRole('heading', { name, level: 1 });
}

/** The item the test saved, not the seeded Shared demo dashboard. */
const storedItem = () =>
  (JSON.parse(localStorage.getItem('qtech.mock.library')!) as { id: string }[]).find(
    (i) => i.id !== 'demo-operations-overview',
  ) as never as { id: string; revision: number; doc: { gadgets: unknown[] } };

describe('DashboardsWorkspace', () => {
  beforeEach(() => {
    localStorage.clear();
    setRole('engineer');
    installFetch();
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    localStorage.clear();
    clearSessionPeriods();
  });

  it('engineer: Save as My and Shared; both lists are populated', async () => {
    renderWorkspace();
    await createDashboard('Mine one');
    await createDashboard('Shared one', 'Shared');
    const lib = screen.getByRole('region', { name: 'Library' });
    expect(
      within(within(lib).getByRole('region', { name: 'Shared' })).getByText('Shared one'),
    ).toBeVisible();
    expect(
      within(within(lib).getByRole('region', { name: 'My' })).getByText('Mine one'),
    ).toBeVisible();
    expect(screen.getByText(/^Shared dashboard/)).toBeVisible();
  });

  it('operator: Shared is disabled with the reason; My works; shared items cannot be edited', async () => {
    setRole('engineer');
    const first = renderWorkspace();
    await createDashboard('Team board', 'Shared');
    first.unmount();
    setRole('operator');

    renderWorkspace();
    click(await screen.findByRole('button', { name: /New dashboard/ }));
    click(await screen.findByRole('button', { name: 'Save as…' }));
    const dlg = await screen.findByRole('dialog', { name: 'Save as…' });
    const shared = within(dlg).getByRole('radio', { name: /Shared/ });
    expect(shared).toBeDisabled();
    expect(within(dlg).getByRole('tooltip', { hidden: true })).toHaveTextContent(
      'Only engineers and admins can save shared dashboards.',
    );
    fireEvent.change(within(dlg).getByLabelText('Name'), { target: { value: 'Op board' } });
    click(within(dlg).getByRole('button', { name: 'Save' }));
    await screen.findByRole('heading', { name: 'Op board', level: 1 });

    click(await screen.findByRole('button', { name: 'Team board' }));
    await screen.findByRole('heading', { name: 'Team board', level: 1 });
    const edit = btn('Edit');
    expect(edit).toHaveAttribute('aria-disabled', 'true');
    expect(edit).toHaveAccessibleDescription(
      'Only engineers and admins can change shared dashboards.',
    );
    click(edit);
    expect(screen.queryByRole('list', { name: 'Gadgets' })).toBeNull();
    expect(btn('Delete')).toHaveAttribute('aria-disabled', 'true');
  });

  it('viewer cannot create or save', async () => {
    setRole('viewer');
    renderWorkspace();
    // The button is re-created once /auth/me answers and the reason wrapper appears.
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /New dashboard/ })).toHaveAttribute(
        'aria-disabled',
        'true',
      ),
    );
    expect(screen.getByRole('button', { name: /New dashboard/ })).toHaveAccessibleDescription(
      'Your role cannot save dashboards.',
    );
  });

  it('edits a gadget, reorders, removes and saves with the revision', async () => {
    const calls = installFetch();
    renderWorkspace();
    await createDashboard('Edit me');
    // add a second gadget (ranking)
    click(btn('Edit'));
    fireEvent.change(screen.getByLabelText('New gadget'), { target: { value: 'ranking' } });
    click(btn('Add gadget'));
    const add = await screen.findByRole('dialog', { name: 'Add gadget' });
    fireEvent.change(within(add).getByLabelText('Title'), { target: { value: 'Top users' } });
    click(within(add).getByRole('button', { name: 'Apply' }));
    let items = within(screen.getByRole('list', { name: 'Gadgets' })).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    // move the new gadget up
    click(btn('Move Top users up'));
    items = within(screen.getByRole('list', { name: 'Gadgets' })).getAllByRole('listitem');
    expect(items[0]).toHaveTextContent('Top users');
    expect(btn('Move Top users up')).toBeDisabled();
    // edit the first gadget's title and width
    click(btn('Edit Top users'));
    const form = await screen.findByRole('dialog', { name: 'Edit gadget' });
    fireEvent.change(within(form).getByLabelText('Title'), { target: { value: 'Leaders' } });
    fireEvent.change(within(form).getByLabelText('Width'), { target: { value: '12' } });
    click(within(form).getByRole('button', { name: 'Apply' }));
    expect(await screen.findByRole('button', { name: 'Edit Leaders' })).toBeVisible();
    // remove the KPI
    click(btn('Remove KPI tile'));
    expect(
      within(screen.getByRole('list', { name: 'Gadgets' })).getAllByRole('listitem'),
    ).toHaveLength(1);
    click(btn('Save'));
    await waitFor(() => expect(screen.queryByRole('list', { name: 'Gadgets' })).toBeNull());
    expect(calls.some((c) => c.method === 'PUT' && c.ifMatch === '1')).toBe(true);
    expect(screen.getByLabelText('Edit me')).toBeInTheDocument();
  });

  it('revision conflict: Reload latest drops my changes', async () => {
    renderWorkspace();
    await createDashboard('Conflicted');
    const stored = storedItem();
    click(btn('Edit'));
    click(btn(/^Remove /));
    await otherWriter(stored.id, { ...stored.doc, gadgets: [] }, 1); // someone else saves revision 2
    click(btn('Save'));
    const dlg = await screen.findByRole('dialog', { name: 'Changed by someone else' });
    expect(dlg).toHaveTextContent(/Someone else changed this dashboard/);
    click(within(dlg).getByRole('button', { name: /Reload latest/ }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByRole('list', { name: 'Gadgets' })).toBeNull(); // no longer editing
    expect(storedItem().revision).toBe(2);
  });

  it('revision conflict: Overwrite saves my version on top', async () => {
    renderWorkspace();
    await createDashboard('Overwritten');
    const stored = storedItem();
    click(btn('Edit'));
    click(btn(/^Remove /)); // my version: no gadgets
    await otherWriter(stored.id, stored.doc, 1);
    click(btn('Save'));
    const dlg = await screen.findByRole('dialog', { name: 'Changed by someone else' });
    click(within(dlg).getByRole('button', { name: 'Overwrite with my changes' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const after = storedItem();
    expect(after.revision).toBe(3);
    expect(after.doc.gadgets).toHaveLength(0);
  });

  it('rename keeps the document; delete asks first and removes the item', async () => {
    renderWorkspace();
    await createDashboard('Old name');
    click(btn('Rename'));
    const dlg = await screen.findByRole('dialog', { name: 'Rename dashboard' });
    fireEvent.change(within(dlg).getByLabelText('Name'), { target: { value: 'New name' } });
    click(within(dlg).getByRole('button', { name: 'Rename' }));
    await screen.findByRole('heading', { name: 'New name', level: 1 });
    expect(storedItem().doc.gadgets).toHaveLength(1);

    click(btn('Delete'));
    const confirm = await screen.findByRole('dialog', { name: 'Delete dashboard?' });
    click(within(confirm).getByRole('button', { name: 'Delete' }));
    await screen.findByText('Pick a dashboard');
    expect(screen.queryByRole('button', { name: 'New name' })).toBeNull();
  });

  it('delete after someone else changed it offers Delete anyway', async () => {
    renderWorkspace();
    await createDashboard('Doomed');
    const stored = storedItem();
    await otherWriter(stored.id, stored.doc, 1);
    click(btn('Delete'));
    click(
      within(await screen.findByRole('dialog', { name: 'Delete dashboard?' })).getByRole('button', {
        name: 'Delete',
      }),
    );
    const dlg = await screen.findByRole('dialog', { name: 'Changed by someone else' });
    click(within(dlg).getByRole('button', { name: 'Delete anyway' }));
    await screen.findByText('Pick a dashboard');
  });

  it('system dashboards are read-only but can be copied with Save as', async () => {
    const doc = { id: 'sys', name: 'Plant', schemaVersion: 1 as const, gadgets: [] };
    wrap(
      <DashboardsWorkspace
        systemDashboards={[{ id: 'plant-summary', name: 'Plant Summary', doc }]}
      />,
    );
    await screen.findByRole('heading', { name: 'Plant Summary', level: 1 });
    const edit = await screen.findByRole('button', { name: 'Edit' });
    expect(edit).toHaveAccessibleDescription(/read-only/);
    expect(screen.queryByRole('button', { name: 'Rename' })).toBeNull();
    click(btn('Save as…'));
    const dlg = await screen.findByRole('dialog', { name: 'Save as…' });
    expect(within(dlg).getByLabelText('Name')).toHaveValue('Plant Summary copy');
  });

  it('a card period dropdown on a My dashboard is saved into the document', async () => {
    const calls = installFetch();
    renderWorkspace();
    await createDashboard('Periods');
    click(btn('Edit'));
    fireEvent.change(screen.getByLabelText('New gadget'), { target: { value: 'ranking' } });
    click(btn('Add gadget'));
    const add = await screen.findByRole('dialog', { name: 'Add gadget' });
    click(within(add).getByRole('button', { name: 'Apply' }));
    click(btn('Save'));
    await waitFor(() => expect(screen.queryByRole('list', { name: 'Gadgets' })).toBeNull());
    const puts = () => calls.filter((c) => c.method === 'PUT').length;
    const before = puts();
    const select = await screen.findByRole('combobox', { name: /Period for/ });
    fireEvent.change(select, { target: { value: 'last_30d' } });
    expect(select).toHaveValue('last_30d');
    await waitFor(() => expect(puts()).toBe(before + 1));
    // the saved document carries it: still selected after the item reloads
    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: /Period for/ })).toHaveValue('last_30d'),
    );
  });

  it('on a System dashboard a card period applies for the session and nothing is saved', async () => {
    const calls = installFetch();
    const doc = {
      id: 'sys',
      name: 'Plant',
      schemaVersion: 1 as const,
      gadgets: [
        {
          id: 'r',
          type: 'ranking' as const,
          title: 'Rank',
          span: 6 as const,
          sources: [],
          period: 'last_7d' as const,
          compare: 'none' as const,
          options: {},
        },
      ],
    };
    wrap(
      <DashboardsWorkspace
        systemDashboards={[{ id: 'plant-summary', name: 'Plant Summary', doc }]}
      />,
    );
    const select = await screen.findByRole('combobox', { name: 'Period for Rank' });
    expect(select).toHaveValue('last_7d');
    fireEvent.change(select, { target: { value: 'yesterday' } });
    expect(await screen.findByRole('combobox', { name: 'Period for Rank' })).toHaveValue(
      'yesterday',
    );
    expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(0);
  });
});

describe('DashboardsWorkspace "Save as"', () => {
  beforeEach(() => {
    localStorage.clear();
    setRole('engineer');
    installFetch();
  });

  it('stores one dashboard for a double click', async () => {
    vi.stubGlobal('fetch', vi.fn(globalThis.fetch));
    renderWorkspace();
    click(await screen.findByRole('button', { name: /New dashboard/ }));
    await screen.findByText(/New dashboard \(not saved yet\)/);
    click(btn('Save as…'));
    const dlg = await screen.findByRole('dialog', { name: 'Save as…' });
    fireEvent.change(within(dlg).getByLabelText('Name'), { target: { value: 'Twice' } });
    const yes = within(dlg).getByRole('button', { name: 'Save' });
    await act(async () => {
      fireEvent.click(yes);
      fireEvent.click(yes);
    });
    await screen.findByRole('heading', { name: 'Twice', level: 1 });
    const posts = vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST');
    expect(posts).toHaveLength(1);
  });
});

describe('DashboardsWorkspace "Save"', () => {
  beforeEach(() => {
    localStorage.clear();
    setRole('engineer');
    installFetch();
  });

  it('sends one save for a double click', async () => {
    renderWorkspace();
    await createDashboard('Once');
    click(btn('Edit'));
    click((await screen.findAllByRole('button', { name: /^Remove / }))[0]!);
    vi.stubGlobal('fetch', vi.fn(globalThis.fetch));
    const save = btn('Save');
    await act(async () => {
      click(save);
      click(save);
    });
    const puts = vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'PUT');
    expect(puts).toHaveLength(1);
  });
});
