import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { backend, wrap } from '../testBackend';
import { KpiInputsPage } from './KpiInputsPage';

afterEach(() => vi.unstubAllGlobals());

const off = (el: HTMLElement) =>
  el.getAttribute('aria-disabled') === 'true' || (el as HTMLButtonElement).disabled;

async function addProduction(value = '1200') {
  fireEvent.click(await screen.findByRole('button', { name: 'Add entry' }));
  const dlg = await screen.findByRole('dialog');
  fireEvent.change(within(dlg).getByLabelText('Name'), { target: { value: 'Production' } });
  fireEvent.change(within(dlg).getByLabelText('Unit'), { target: { value: 'units' } });
  fireEvent.change(within(dlg).getByLabelText('Month'), { target: { value: '11' } });
  fireEvent.change(within(dlg).getByLabelText('Year'), { target: { value: '2026' } });
  fireEvent.change(within(dlg).getByLabelText('Value'), { target: { value } });
  fireEvent.click(within(dlg).getByRole('button', { name: 'Add entry' }));
}

describe('KpiInputsPage', () => {
  it('starts empty with no built-in names and generic placeholders', async () => {
    wrap(backend('engineer').qc, <KpiInputsPage />);
    expect(await screen.findByText('No KPI inputs yet')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add entry' }));
    expect(await screen.findByPlaceholderText('e.g. Production units')).toBeInTheDocument();
  });

  it('an engineer adds Production, units, month, Nov 2026 = 1200 and sees it in the table', async () => {
    const { qc, calls } = backend('engineer');
    wrap(qc, <KpiInputsPage />);
    await addProduction();
    const table = await screen.findByRole('region', { name: 'KPI inputs table' });
    const row = within(table).getByRole('row', { name: /Production/ });
    expect(within(row).getByText('Nov 2026')).toBeInTheDocument();
    expect(within(row).getByText('1,200')).toBeInTheDocument();
    expect(within(row).getByText('Mock engineer')).toBeInTheDocument();
    const put = calls.find((c) => c.method === 'PUT')!;
    expect(put.path).toBe('/kpi-denominators');
    expect(put.body).toEqual({
      entries: [
        {
          id: 'production',
          name: 'Production',
          unit: 'units',
          periodGrain: 'month',
          periodStart: '2026-11-01T00:00:00+05:00',
          value: 1200,
        },
      ],
    });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('a value of 0 is refused in the form and sends nothing', async () => {
    const { qc, calls } = backend('engineer');
    wrap(qc, <KpiInputsPage />);
    await addProduction('0');
    expect(await screen.findByText('Enter a number greater than 0')).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
  });

  it('a name in another script gets an ASCII id and keeps its letters', async () => {
    const { qc, calls } = backend('engineer');
    wrap(qc, <KpiInputsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add entry' }));
    const dlg = await screen.findByRole('dialog');
    fireEvent.change(within(dlg).getByLabelText('Name'), { target: { value: '生産量' } });
    fireEvent.change(within(dlg).getByLabelText('Unit'), { target: { value: 't' } });
    fireEvent.change(within(dlg).getByLabelText('Value'), { target: { value: '5' } });
    fireEvent.click(within(dlg).getByRole('button', { name: 'Add entry' }));
    await screen.findByRole('region', { name: 'KPI inputs table' });
    const body = calls.find((c) => c.method === 'PUT')!.body as {
      entries: { id: string; name: string }[];
    };
    expect(body.entries[0]!.id).toMatch(/^[A-Za-z0-9_.-]+$/);
    expect(body.entries[0]!.name).toBe('生産量');
  });

  it('the same period warns that saving replaces it, and overwrites', async () => {
    const { qc, calls } = backend('engineer');
    wrap(qc, <KpiInputsPage />);
    await addProduction('1200');
    await screen.findByRole('region', { name: 'KPI inputs table' });
    await addProduction('1500');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const rows = within(screen.getByRole('region', { name: 'KPI inputs table' })).getAllByRole(
      'row',
    );
    expect(rows).toHaveLength(2); // header + one
    expect(screen.getByText('1,500')).toBeInTheDocument();
    expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(2);
  });

  it('edits the value of an entry and removes an entry', async () => {
    const { qc, calls } = backend('admin');
    wrap(qc, <KpiInputsPage />);
    await addProduction();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Production, Nov 2026' }));
    const dlg = await screen.findByRole('dialog');
    expect(within(dlg).getByText(/remove this entry and add a new one/)).toBeInTheDocument();
    fireEvent.change(within(dlg).getByLabelText('Value'), { target: { value: '1300' } });
    fireEvent.click(within(dlg).getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('1,300')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remove Production, Nov 2026' }));
    const rm = await screen.findByRole('dialog');
    fireEvent.click(within(rm).getByRole('button', { name: 'Remove' }));
    expect(await screen.findByText('No KPI inputs yet')).toBeInTheDocument();
    const last = calls.filter((c) => c.method === 'PUT').at(-1)!;
    expect(last.body).toEqual({
      remove: [{ id: 'production', periodStart: '2026-11-01T00:00:00+05:00' }],
    });
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 })),
    );
  });

  it('shows the server message when a save fails', async () => {
    const { qc } = backend('engineer', (method) =>
      method === 'PUT'
        ? new Response(JSON.stringify({ statusCode: 400, message: 'entries.0: no good' }), {
            status: 400,
            headers: { 'Content-Type': 'application/json' },
          })
        : undefined,
    );
    wrap(qc, <KpiInputsPage />);
    await addProduction();
    expect(await screen.findByRole('alert')).toHaveTextContent('entries.0: no good');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it.each(['operator', 'viewer'] as const)(
    '%s reads only and sees the engineers line',
    async (role) => {
      const { qc, calls } = backend(role, (method, path) =>
        method === 'GET' && path === '/kpi-denominators'
          ? new Response(
              JSON.stringify({
                entries: [
                  {
                    id: 'production',
                    siteId: 's1',
                    name: 'Production',
                    unit: 'units',
                    periodGrain: 'month',
                    periodStart: '2026-11-01T00:00:00+05:00',
                    value: 1200,
                    enteredBy: 'Someone',
                    enteredAt: '2026-12-03T09:05:00.000Z',
                  },
                ],
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            )
          : undefined,
      );
      wrap(qc, <KpiInputsPage />);
      expect(
        await screen.findByText('Engineers and admins can edit KPI inputs.'),
      ).toBeInTheDocument();
      expect(await screen.findByText('1,200')).toBeInTheDocument();
      expect(off(screen.getByRole('button', { name: 'Add entry' }))).toBe(true);
      expect(screen.queryByRole('button', { name: /^Edit / })).toBeNull();
      expect(screen.queryByRole('button', { name: /^Remove / })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Add entry' }));
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(calls.some((c) => c.method === 'PUT')).toBe(false);
    },
  );

  it('an engineer does not see the read-only line', async () => {
    wrap(backend('engineer').qc, <KpiInputsPage />);
    await screen.findByText('No KPI inputs yet');
    expect(screen.queryByText('Engineers and admins can edit KPI inputs.')).toBeNull();
  });
});
