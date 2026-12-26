import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useActiveSite } from '@/shared/site';
import { backend, wrap } from '../testBackend';
import { KpiInputsPage } from './KpiInputsPage';

afterEach(() => vi.unstubAllGlobals());

const off = (el: HTMLElement) =>
  el.getAttribute('aria-disabled') === 'true' || (el as HTMLButtonElement).disabled;

/** "Add entry" is off until the site list has answered. */
async function openAdd() {
  const add = await screen.findByRole('button', { name: 'Add entry' });
  await waitFor(() => expect(off(add)).toBe(false));
  fireEvent.click(add);
}

async function fillProduction(
  value = '1200',
  over: { grain?: string; month?: string; year?: string; open?: boolean } = {},
) {
  if (over.open !== false) await openAdd();
  const dlg = await screen.findByRole('dialog');
  fireEvent.change(within(dlg).getByLabelText('Name'), { target: { value: 'Production' } });
  fireEvent.change(within(dlg).getByLabelText('Unit'), { target: { value: 'units' } });
  if (over.grain)
    fireEvent.change(within(dlg).getByLabelText('Period type'), { target: { value: over.grain } });
  if (over.grain !== 'year')
    fireEvent.change(within(dlg).getByLabelText('Month'), {
      target: { value: over.month ?? '11' },
    });
  fireEvent.change(within(dlg).getByLabelText('Year'), { target: { value: over.year ?? '2026' } });
  fireEvent.change(within(dlg).getByLabelText('Value'), { target: { value } });
  return dlg;
}

async function addProduction(value = '1200') {
  const dlg = await fillProduction(value);
  fireEvent.click(within(dlg).getByRole('button', { name: 'Add entry' }));
}

describe('KpiInputsPage', () => {
  it('starts empty with no built-in names and generic placeholders', async () => {
    wrap(backend('engineer').qc, <KpiInputsPage />);
    expect(await screen.findByText('No KPI inputs yet')).toBeInTheDocument();
    await openAdd();
    expect(await screen.findByPlaceholderText('e.g. Production units')).toBeInTheDocument();
  });

  it('an engineer adds Production, units, month, Nov 2026 = 1200 and sees it in the table', async () => {
    const { qc, calls } = backend('engineer');
    wrap(qc, <KpiInputsPage />);
    await addProduction();
    const table = await screen.findByRole('region', { name: 'KPI inputs table' });
    const row = within(table).getByRole('row', { name: /Production/ });
    expect(within(row).getByText('Nov 2026')).toBeInTheDocument();
    expect(within(row).getByText('1,200 units')).toBeInTheDocument();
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
          was: null,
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
    await openAdd();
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

  it('the same period warns, in an always-present status line, that saving replaces it, and overwrites', async () => {
    const { qc, calls } = backend('engineer');
    wrap(qc, <KpiInputsPage />);
    await addProduction('1200');
    await screen.findByRole('region', { name: 'KPI inputs table' });
    await openAdd();
    const dlg = await screen.findByRole('dialog');
    const note = within(dlg).getByTestId('kpi-replace-note');
    expect(note).toHaveAttribute('role', 'status');
    expect(note).toHaveTextContent('');
    await fillProduction('1500', { open: false });
    // the same node, now with text
    expect(within(screen.getByRole('dialog')).getByTestId('kpi-replace-note')).toBe(note);
    expect(note).toHaveTextContent('This period already has 1,200 units. Saving replaces it.');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Add entry' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const rows = within(screen.getByRole('region', { name: 'KPI inputs table' })).getAllByRole(
      'row',
    );
    expect(rows).toHaveLength(2); // header + one
    expect(screen.getByText('1,500 units')).toBeInTheDocument();
    expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(2);
  });

  it('a yearly entry over the same start as a monthly one says what it replaces', async () => {
    wrap(backend('engineer').qc, <KpiInputsPage />);
    await fillProduction('5', { month: '1', year: '2026' });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Add entry' }));
    await screen.findByRole('region', { name: 'KPI inputs table' });
    await fillProduction('7', { grain: 'year', year: '2026' });
    expect(within(screen.getByRole('dialog')).getByTestId('kpi-replace-note')).toHaveTextContent(
      'Saving replaces the Jan 2026 monthly entry with a yearly one.',
    );
  });

  it('Edit shows name, unit and period as fixed text, focuses Value and says how to rename', async () => {
    wrap(backend('engineer').qc, <KpiInputsPage />);
    await addProduction();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Production, Nov 2026' }));
    const dlg = await screen.findByRole('dialog');
    expect(within(dlg).getByRole('heading', { name: 'Edit KPI input' })).toBeInTheDocument();
    expect(within(dlg).queryByLabelText('Name')).toBeNull();
    expect(within(dlg).queryByLabelText('Unit')).toBeNull();
    expect(within(dlg).getByText(/Name:/).textContent).toContain('Production');
    expect(within(dlg).getByText(/Unit:/).textContent).toContain('units');
    expect(
      within(dlg).getByText(/To rename or change the unit, remove the entry and add it again\./),
    ).toBeInTheDocument();
    expect(within(dlg).getByLabelText('Value')).toHaveFocus();
  });

  it('a yearly entry for a KPI that has monthly entries is warned about, refused by the server, and not stored', async () => {
    const { qc, calls } = backend('engineer');
    wrap(qc, <KpiInputsPage />);
    await addProduction('1200'); // Nov 2026
    await screen.findByRole('region', { name: 'KPI inputs table' });
    let dlg = await fillProduction('900', { month: '10' }); // Oct 2026
    fireEvent.click(within(dlg).getByRole('button', { name: 'Add entry' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    dlg = await fillProduction('14000', { grain: 'year', year: '2026' });
    const msg = 'Production is entered per month; it cannot also have a year entry.';
    expect(within(dlg).getByTestId('kpi-replace-note')).toHaveTextContent(msg); // before saving
    fireEvent.click(within(dlg).getByRole('button', { name: 'Add entry' }));
    expect(await within(dlg).findByRole('alert')).toHaveTextContent(msg); // the server refused
    // the same words are not shown twice: the amber note gives way to the red alert
    expect(within(dlg).getByTestId('kpi-replace-note')).toHaveTextContent('');
    expect(within(dlg).getByTestId('kpi-replace-note')).not.toHaveClass('warn');
    expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(3);
    fireEvent.click(within(dlg).getByRole('button', { name: 'Cancel' }));
    const rows = within(screen.getByRole('region', { name: 'KPI inputs table' })).getAllByRole(
      'row',
    );
    expect(rows).toHaveLength(3); // header + Oct + Nov, no yearly row
  });

  it('a save shows a short status line like the Tariff page, and Remove too', async () => {
    wrap(backend('engineer').qc, <KpiInputsPage />);
    const line = screen.getByTestId('kpi-saved');
    expect(line).toHaveAttribute('role', 'status');
    expect(line).toBeEmptyDOMElement();
    await addProduction();
    expect(await screen.findByText('Entry saved.')).toBeInTheDocument();
    expect(screen.getByTestId('kpi-saved')).toBe(line); // the same node, now with text
    fireEvent.click(screen.getByRole('button', { name: 'Edit Production, Nov 2026' }));
    expect(line).toBeEmptyDOMElement(); // opening Edit clears it
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }),
    );
    await addProduction('1300');
    expect(await screen.findByText('Entry saved.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remove Production, Nov 2026' }));
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Remove' }),
    );
    expect(await screen.findByText('Entry removed.')).toBeInTheDocument();
  });

  it('the dialog notes and errors use the page-local classes (the dialog is outside .ems-v2)', async () => {
    wrap(backend('engineer').qc, <KpiInputsPage />);
    const dlg = await fillProduction('1200');
    expect(within(dlg).getByTestId('kpi-replace-note')).toHaveClass('kpi-note');
    expect(dlg.querySelector('.k2-note, .k2-msg')).toBeNull();
  });

  it('the operator tooltip and the banner say the same thing', async () => {
    wrap(backend('operator').qc, <KpiInputsPage />);
    const add = await screen.findByRole('button', { name: 'Add entry' });
    const tip = document.getElementById(add.getAttribute('aria-describedby') ?? '');
    expect(tip).toHaveTextContent('Engineers and admins can change this');
    expect(screen.getByText('Engineers and admins can change this.')).toBeInTheDocument();
  });

  it('one period type per KPI: the server message shows in the dialog', async () => {
    wrap(backend('engineer').qc, <KpiInputsPage />);
    await addProduction();
    await screen.findByRole('region', { name: 'KPI inputs table' });
    const dlg = await fillProduction('5', { grain: 'year', year: '2026' });
    fireEvent.click(within(dlg).getByRole('button', { name: 'Add entry' }));
    expect(await within(dlg).findByRole('alert')).toHaveTextContent(
      'Production is entered per month; it cannot also have a year entry.',
    );
  });

  it('the default period is this month in site time, not the browser clock', async () => {
    // 2026-11-30 20:30 UTC is 2026-12-01 01:30 in PKT
    // a browser in UTC would read November here; the page must still say December (PKT)
    vi.stubEnv('TZ', 'UTC');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-30T20:30:00Z'));
    try {
      wrap(backend('engineer').qc, <KpiInputsPage />);
      await openAdd();
      const dlg = await screen.findByRole('dialog');
      expect((within(dlg).getByLabelText('Month') as HTMLSelectElement).value).toBe('12');
      expect((within(dlg).getByLabelText('Year') as HTMLInputElement).value).toBe('2026');
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
    }
  });

  it('an unclear number is refused with a message and nothing is sent', async () => {
    const { qc, calls } = backend('engineer');
    wrap(qc, <KpiInputsPage />);
    const dlg = await fillProduction('1.200');
    fireEvent.click(within(dlg).getByRole('button', { name: 'Add entry' }));
    expect(await within(dlg).findByText(/"1\.200" is unclear/)).toBeInTheDocument();
    fireEvent.change(within(dlg).getByLabelText('Value'), { target: { value: '1,200.5,3' } });
    expect(within(dlg).getByText(/digits with one decimal point/)).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
  });

  it('a very small value is shown, not rounded to 0', async () => {
    wrap(backend('engineer').qc, <KpiInputsPage />);
    await addProduction('0.0000004');
    expect(await screen.findByText('0.0000004 units')).toBeInTheDocument();
  });

  it('edits the value of an entry and removes an entry', async () => {
    const { qc, calls } = backend('admin');
    wrap(qc, <KpiInputsPage />);
    await addProduction();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Production, Nov 2026' }));
    const dlg = await screen.findByRole('dialog');
    expect(within(dlg).getByText(/remove the entry and add it again/)).toBeInTheDocument();
    fireEvent.change(within(dlg).getByLabelText('Value'), { target: { value: '1300' } });
    fireEvent.click(within(dlg).getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('1,300 units')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remove Production, Nov 2026' }));
    const rm = await screen.findByRole('dialog');
    fireEvent.click(within(rm).getByRole('button', { name: 'Remove' }));
    expect(await screen.findByText('No KPI inputs yet')).toBeInTheDocument();
    const last = calls.filter((c) => c.method === 'PUT').at(-1)!;
    expect(last.body).toEqual({
      remove: [
        {
          id: 'production',
          periodStart: '2026-11-01T00:00:00+05:00',
          was: { name: 'Production', unit: 'units', value: 1300 },
        },
      ],
    });
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 })),
    );
  });

  it.each(['Save changes', 'Remove'])(
    '%s is refused when the entry changed meanwhile',
    async (what) => {
      const { qc } = backend('engineer');
      wrap(qc, <KpiInputsPage />);
      await addProduction();
      fireEvent.click(
        await screen.findByRole('button', {
          name: new RegExp(`${what === 'Save changes' ? 'Edit' : 'Remove'} Production`),
        }),
      );
      const dlg = await screen.findByRole('dialog');
      // someone else saves another value while the window is open
      await fetch('/api/v1/kpi-denominators', {
        method: 'PUT',
        body: JSON.stringify({
          entries: [
            {
              id: 'production',
              name: 'Production',
              unit: 'units',
              periodGrain: 'month',
              periodStart: '2026-11-01T00:00:00+05:00',
              value: 1500,
            },
          ],
        }),
      });
      fireEvent.click(within(dlg).getByRole('button', { name: what }));
      expect(await within(dlg).findByRole('alert')).toHaveTextContent(
        'Someone changed or removed this entry after you opened this window. Nothing was saved.',
      );
      expect(await screen.findByText('1,500 units')).toBeInTheDocument();
    },
  );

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
      expect(await screen.findByText('Engineers and admins can change this.')).toBeInTheDocument();
      expect(await screen.findByText('1,200 units')).toBeInTheDocument();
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
    expect(screen.queryByText('Engineers and admins can change this.')).toBeNull();
  });

  it('with two sites reads and saves the site chosen in the header', async () => {
    const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    const entry = (siteId: string, name: string) => ({
      id: name.toLowerCase(),
      siteId,
      name,
      unit: 'units',
      periodGrain: 'month',
      periodStart: '2026-11-01T00:00:00+05:00',
      value: 1,
      enteredBy: null,
      enteredAt: null,
    });
    const asked: string[] = [];
    const { qc } = backend('engineer', (method, path, _b, _h, url) => {
      if (path === '/sites')
        return answer([
          { id: 'site1', name: 'Plant one' },
          { id: 'site2', name: 'Plant two' },
        ]);
      if (path !== '/kpi-denominators') return undefined;
      const siteId = url.searchParams.get('siteId');
      // as the API answers when there is more than one site and none is named
      if (!siteId) return answer({ statusCode: 400, message: 'siteId is required' }, 400);
      asked.push(`${method} ${siteId}`);
      return answer({ entries: [entry(siteId, siteId === 'site1' ? 'Cloth' : 'Yarn')] });
    });
    function Switch() {
      const { setSiteId } = useActiveSite();
      return ['site1', 'site2'].map((id) => (
        <button key={id} type="button" onClick={() => setSiteId(id)}>
          go {id}
        </button>
      ));
    }
    wrap(
      qc,
      <>
        <Switch />
        <KpiInputsPage />
      </>,
    );
    expect(await screen.findByText('Cloth')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'go site2' }));
    expect(await screen.findByText('Yarn')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Remove Yarn/ }));
    const dlg = await screen.findByRole('dialog');
    fireEvent.click(within(dlg).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(asked).toContain('PUT site2'));
    // an open window belongs to the site it was opened for
    fireEvent.click(screen.getByRole('button', { name: /^Edit Yarn/ }));
    await screen.findByRole('dialog');
    fireEvent.click(screen.getByRole('button', { name: 'go site1', hidden: true }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect([...new Set(asked)].sort()).toEqual(['GET site1', 'GET site2', 'PUT site2']);
  });

  it('says it could not load when the sites cannot be read, and offers no new entry', async () => {
    const { qc } = backend('engineer', (_method, path) =>
      path === '/sites' ? new Response('{"message":"down"}', { status: 500 }) : undefined,
    );
    wrap(qc, <KpiInputsPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load the KPI inputs.');
    expect(off(screen.getByRole('button', { name: 'Add entry' }))).toBe(true);
  });

  it('"Entry saved." goes away when the site changes', async () => {
    const { qc } = backend('engineer', (_method, path) =>
      path === '/sites'
        ? new Response(
            JSON.stringify([
              { id: 'site1', name: 'One' },
              { id: 'site2', name: 'Two' },
            ]),
            { status: 200 },
          )
        : undefined,
    );
    function Switch() {
      const { setSiteId } = useActiveSite();
      return ['site1', 'site2'].map((id) => (
        <button key={id} type="button" onClick={() => setSiteId(id)}>
          go {id}
        </button>
      ));
    }
    wrap(
      qc,
      <>
        <Switch />
        <KpiInputsPage />
      </>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'go site1' }));
    await screen.findByText('No KPI inputs yet');
    await addProduction();
    expect(await screen.findByText('Entry saved.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'go site2' }));
    await waitFor(() => expect(screen.queryByText('Entry saved.')).toBeNull());
  });
});
