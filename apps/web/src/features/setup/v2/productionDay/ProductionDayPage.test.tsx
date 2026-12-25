import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { addLabelDays } from '@qtech-ems/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backend, wrap } from '../../testBackend';
import { ProductionDayPage } from './ProductionDayPage';

beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

const off = (el: HTMLElement) =>
  el.getAttribute('aria-disabled') === 'true' || (el as HTMLButtonElement).disabled;

describe('ProductionDayPage', () => {
  it('shows the default calendar and today as a production day', async () => {
    const { qc } = backend('admin');
    wrap(qc, <ProductionDayPage />);
    expect(await screen.findByTestId('pd-today')).toHaveTextContent('running since 06:00');
    const table = screen.getByRole('table', { name: 'Production calendar rules' });
    expect(within(table).getByText('From the beginning')).toBeInTheDocument();
    expect(
      within(table).getByText('A 06:00-14:00, B 14:00-22:00, C 22:00-06:00'),
    ).toBeInTheDocument();
    expect(within(table).getByText('In force now')).toBeInTheDocument();
    // the first rule has no Edit or Delete
    expect(within(table).queryByRole('button', { name: /Edit rule/ })).toBeNull();
  });

  const CHANGED =
    'Someone changed this rule after you opened this window. Nothing was saved. Close it and look again.';

  /** A future rule is added; `change` saves it (or deletes it) behind the page's back. */
  const twoPeople = async () => {
    const { qc, calls } = backend('admin');
    wrap(qc, <ProductionDayPage />);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Change day start or shifts from a date' }),
    );
    const from = addLabelDays(new Date().toISOString().slice(0, 10), 20);
    fireEvent.change(screen.getByLabelText(/Applies from/), { target: { value: from } });
    fireEvent.click(screen.getByRole('button', { name: 'Add change' }));
    await screen.findByText('Change added.');
    const post = calls.find((c) => c.method === 'POST')!;
    const url = `/api/v1${post.path}`;
    const list = (await (await fetch(url)).json()) as { rules: { id: string }[] };
    const body = post.body as { shifts: { name: string }[] };
    const shifts = body.shifts.map((s) => ({ ...s, name: `X ${s.name}` }));
    const one = `${url}/${list.rules[1]!.id}`;
    const table = screen.getByRole('table', { name: 'Production calendar rules' });
    return {
      calls,
      table,
      rename: () => fetch(one, { method: 'PUT', body: JSON.stringify({ ...body, shifts }) }),
      drop: () => fetch(one, { method: 'DELETE' }),
      reload: () => act(() => qc.refetchQueries({ queryKey: ['production-calendar'] })),
      edit: async () => fireEvent.click(await screen.findByRole('button', { name: 'Edit rule 2' })),
    };
  };
  const typeDayStart = () =>
    fireEvent.change(screen.getByLabelText(/Day starts at/), { target: { value: '07:00' } });
  const saveChange = () => fireEvent.click(screen.getByRole('button', { name: 'Save change' }));

  it('an edit window opened before someone else saved the rule is refused, also after a reload', async () => {
    const page = await twoPeople();
    await page.edit();
    await page.rename();
    await page.reload();
    expect(await within(page.table).findByText(/X A 06:00/)).toBeInTheDocument();
    typeDayStart();
    saveChange();
    expect(await screen.findByText(CHANGED)).toBeInTheDocument();
  });

  it('the refusal reloads the table, and Edit pressed again gives a fresh window', async () => {
    const page = await twoPeople();
    await page.edit();
    await page.rename();
    typeDayStart();
    saveChange();
    expect(await screen.findByText(CHANGED)).toBeInTheDocument();
    expect(await within(page.table).findByText(/X A 06:00/)).toBeInTheDocument();
    await page.edit();
    expect(screen.getByLabelText('Shift 1 name')).toHaveValue('X A');
    expect(screen.getByLabelText(/Day starts at/)).toHaveValue('06:00');
    expect(screen.queryByText(CHANGED)).toBeNull();
  });

  it.each([
    ['found on Save', false],
    ['found by a reload', true],
  ])('a rule someone else deleted closes the window and says so (%s)', async (_n, reloaded) => {
    const page = await twoPeople();
    await page.edit();
    await page.drop();
    if (reloaded) await page.reload();
    else {
      typeDayStart();
      saveChange();
    }
    const said = await screen.findByText('Someone deleted this rule. Nothing was saved.');
    await waitFor(() => expect(said).toHaveFocus());
    // above the table
    expect(
      said.compareDocumentPosition(page.table) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save change' })).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Change day start or shifts from a date' }),
    ).toBeInTheDocument();
  });

  it('deleting the rule that is open for editing does not blame someone else', async () => {
    const page = await twoPeople();
    await page.edit();
    fireEvent.click(screen.getByRole('button', { name: 'Delete rule 2' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm delete rule 2' }));
    expect(await screen.findByText('Rule deleted.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Edit rule 2' })).toBeNull());
    expect(screen.queryByRole('button', { name: 'Save change' })).toBeNull();
    expect(screen.queryByText(/Someone deleted/)).toBeNull();
  });

  it('the refusal of a delete reloads the table', async () => {
    const page = await twoPeople();
    fireEvent.click(await screen.findByRole('button', { name: 'Delete rule 2' }));
    await page.rename();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm delete rule 2' }));
    expect(await screen.findByText(/Nothing was deleted/)).toBeInTheDocument();
    expect(await within(page.table).findByText(/X A 06:00/)).toBeInTheDocument();
  });

  /** Holds back the answer of the first request with `method`; `answer` lets it through. */
  const holdBack = (method: string) => {
    const real = globalThis.fetch;
    let answer = () => {};
    const gate = new Promise<void>((done) => (answer = done));
    let held = false;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await real(input, init);
      if (init?.method === method && !held) {
        held = true;
        await gate;
      }
      return response;
    });
    return () => act(async () => answer());
  };

  it('"Yes, delete" is off while the delete runs, so it is sent once', async () => {
    const page = await twoPeople();
    const answer = holdBack('DELETE');
    fireEvent.click(await screen.findByRole('button', { name: 'Delete rule 2' }));
    const yes = screen.getByRole('button', { name: 'Confirm delete rule 2' });
    fireEvent.click(yes);
    await waitFor(() => expect(off(yes)).toBe(true));
    fireEvent.click(yes);
    await answer();
    expect(await screen.findByText('Rule deleted.')).toBeInTheDocument();
    expect(page.calls.filter((c) => c.method === 'DELETE')).toHaveLength(1);
  });

  it.each(['edit', 'add'])(
    'the end of a slow %s does not close a window opened meanwhile',
    async (first) => {
      const page = await twoPeople();
      const answer = holdBack(first === 'edit' ? 'PUT' : 'POST');
      if (first === 'edit') {
        await page.edit();
        typeDayStart();
        saveChange();
      } else {
        fireEvent.click(
          screen.getByRole('button', { name: 'Change day start or shifts from a date' }),
        );
        const from = addLabelDays(new Date().toISOString().slice(0, 10), 40);
        fireEvent.change(screen.getByLabelText(/Applies from/), { target: { value: from } });
        fireEvent.click(screen.getByRole('button', { name: 'Add change' }));
      }
      await page.edit();
      fireEvent.change(screen.getByLabelText('Shift 1 name'), { target: { value: 'Mine' } });
      await answer();
      expect(
        await screen.findByText(first === 'edit' ? 'Change saved.' : 'Change added.'),
      ).toBeInTheDocument();
      expect(screen.getByLabelText('Shift 1 name')).toHaveValue('Mine');
      expect(screen.getByRole('button', { name: 'Save change' })).toBeInTheDocument();
    },
  );

  it('a delete of a rule changed meanwhile is refused', async () => {
    const page = await twoPeople();
    fireEvent.click(await screen.findByRole('button', { name: 'Delete rule 2' }));
    await page.rename();
    await page.reload();
    expect(await within(page.table).findByText(/X A 06:00/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm delete rule 2' }));
    expect(
      await screen.findByText(
        'Someone changed this rule after you opened this page. Nothing was deleted. Check it and try again.',
      ),
    ).toBeInTheDocument();
    expect(within(page.table).getByText(/X A 06:00/)).toBeInTheDocument();
    // asked again, on what is shown now
    fireEvent.click(screen.getByRole('button', { name: 'Delete rule 2' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm delete rule 2' }));
    expect(await screen.findByText('Rule deleted.')).toBeInTheDocument();
  });

  it('an engineer can read but not change', async () => {
    const { qc } = backend('engineer');
    wrap(qc, <ProductionDayPage />);
    const add = await screen.findByRole('button', {
      name: 'Change day start or shifts from a date',
    });
    expect(off(add)).toBe(true);
  });

  it('an admin adds a 07:00 day with two 12 h shifts from a date, then edits and deletes it', async () => {
    const { qc, calls } = backend('admin');
    wrap(qc, <ProductionDayPage />);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Change day start or shifts from a date' }),
    );
    const from = addLabelDays(
      (await screen.findByTestId('pd-today')).textContent
        ? new Date().toISOString().slice(0, 10)
        : '',
      5,
    );
    fireEvent.change(screen.getByLabelText(/Applies from/), { target: { value: from } });
    fireEvent.change(screen.getByLabelText(/Day starts at/), { target: { value: '07:00' } });
    fireEvent.change(screen.getByLabelText('Shift 1 name'), { target: { value: 'Day' } });
    fireEvent.change(screen.getByLabelText('Shift 1 length (hours)'), { target: { value: '12' } });
    fireEvent.change(screen.getByLabelText('Shift 2 name'), { target: { value: 'Night' } });
    fireEvent.change(screen.getByLabelText('Shift 2 length (hours)'), { target: { value: '12' } });
    fireEvent.click(screen.getByRole('button', { name: 'Remove shift 3' }));
    expect(screen.getByTestId('shift-total')).toHaveTextContent('24 h of 24 h');
    fireEvent.click(screen.getByRole('button', { name: 'Add change' }));
    expect(await screen.findByText('Change added.')).toBeInTheDocument();
    const post = calls.find((c) => c.method === 'POST')!;
    expect(post.path).toMatch(/production-calendar$/);
    expect(post.body).toEqual({
      effectiveFrom: from,
      dayStart: '07:00',
      shifts: [
        { name: 'Day', start: '07:00', lengthMinutes: 720 },
        { name: 'Night', start: '19:00', lengthMinutes: 720 },
      ],
    });
    const table = await screen.findByRole('table', { name: 'Production calendar rules' });
    expect(within(table).getByText('Starts later')).toBeInTheDocument();
    expect(within(table).getByText('Day 07:00-19:00, Night 19:00-07:00')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Edit rule 2' }));
    fireEvent.change(screen.getByLabelText(/Day starts at/), { target: { value: '08:00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save change' }));
    expect(await screen.findByText('Change saved.')).toBeInTheDocument();
    expect(calls.find((c) => c.method === 'PUT')!.body).toMatchObject({ dayStart: '08:00' });

    fireEvent.click(screen.getByRole('button', { name: 'Delete rule 2' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm delete rule 2' }));
    await waitFor(() => expect(screen.getByText('Rule deleted.')).toBeInTheDocument());
    expect(calls.some((c) => c.method === 'DELETE')).toBe(true);
  });

  it('shows problems only after the first blur or save, linked to the field, and blocks the save', async () => {
    const { qc, calls } = backend('admin');
    wrap(qc, <ProductionDayPage />);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Change day start or shifts from a date' }),
    );
    // nothing is announced from the moment the form opens
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.change(screen.getByLabelText('Shift 1 length (hours)'), { target: { value: '9' } });
    expect(screen.queryByTestId('form-problem')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Add change' }));
    expect(await screen.findByTestId('form-problem')).toHaveTextContent('24 hours');
    const from = screen.getByLabelText(/Applies from/);
    expect(from).toHaveAttribute('aria-invalid', 'true');
    expect(from.getAttribute('aria-describedby')).toMatch(/-e/);
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('moves focus to the status line after a save', async () => {
    const { qc } = backend('admin');
    wrap(qc, <ProductionDayPage />);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Change day start or shifts from a date' }),
    );
    const from = addLabelDays(new Date().toISOString().slice(0, 10), 5);
    fireEvent.change(screen.getByLabelText(/Applies from/), { target: { value: from } });
    fireEvent.click(screen.getByRole('button', { name: 'Add change' }));
    const status = await screen.findByText('Change added.');
    await waitFor(() => expect(status).toHaveFocus());
    fireEvent.click(screen.getByRole('button', { name: 'Delete rule 2' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Confirm delete rule 2' })).toHaveFocus(),
    );
  });

  it('moves focus to the first invalid field after a refused save, and back after Cancel and Keep', async () => {
    const { qc } = backend('admin');
    wrap(qc, <ProductionDayPage />);
    const open = await screen.findByRole('button', {
      name: 'Change day start or shifts from a date',
    });
    fireEvent.click(open);
    fireEvent.change(screen.getByLabelText('Shift 1 length (hours)'), { target: { value: '9' } });
    fireEvent.change(screen.getByLabelText(/Applies from/), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add change' }));
    await waitFor(() => expect(screen.getByLabelText(/Applies from/)).toHaveFocus());
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Change day start or shifts from a date' }),
      ).toHaveFocus(),
    );
    // add a rule, then Delete -> Keep puts focus back on Delete
    fireEvent.click(screen.getByRole('button', { name: 'Change day start or shifts from a date' }));
    const from = addLabelDays(new Date().toISOString().slice(0, 10), 5);
    fireEvent.change(screen.getByLabelText(/Applies from/), { target: { value: from } });
    fireEvent.click(screen.getByRole('button', { name: 'Add change' }));
    await screen.findByText('Change added.');
    fireEvent.click(await screen.findByRole('button', { name: 'Delete rule 2' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Keep' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Delete rule 2' })).toHaveFocus(),
    );
  });

  it('saves the week-start day, Monday until one is chosen (C1)', async () => {
    const { qc, calls } = backend('admin');
    wrap(qc, <ProductionDayPage />);
    const select = await screen.findByLabelText('The week starts on');
    expect(select).toHaveValue('1');
    const save = screen.getByRole('button', { name: 'Save week start' });
    expect(off(save)).toBe(true);
    fireEvent.change(select, { target: { value: '7' } });
    fireEvent.click(save);
    expect(await screen.findByText('Week start saved.')).toBeInTheDocument();
    expect(calls.some((x) => JSON.stringify(x).includes('week-start'))).toBe(true);
    await waitFor(() => expect(off(save)).toBe(true));
    expect(select).toHaveValue('7');
  });

  it('refuses a half-hour day start in the form (C6)', async () => {
    const { qc, calls } = backend('admin');
    wrap(qc, <ProductionDayPage />);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Change day start or shifts from a date' }),
    );
    fireEvent.change(screen.getByLabelText(/Day starts at/), { target: { value: '06:30' } });
    const from = addLabelDays(new Date().toISOString().slice(0, 10), 5);
    fireEvent.change(screen.getByLabelText(/Applies from/), { target: { value: from } });
    fireEvent.click(screen.getByRole('button', { name: 'Add change' }));
    expect(await screen.findByText(/day start must be a whole hour/)).toBeInTheDocument();
    expect(calls.some((x) => JSON.stringify(x).includes('POST'))).toBe(false);
  });

  it('names the week days Monday (1) to Sunday (7)', async () => {
    const { qc } = backend('admin');
    wrap(qc, <ProductionDayPage />);
    const select = await screen.findByLabelText('The week starts on');
    expect(
      within(select)
        .getAllByRole('option')
        .map((o) => [o.getAttribute('value'), o.textContent]),
    ).toEqual([
      ['1', 'Monday'],
      ['2', 'Tuesday'],
      ['3', 'Wednesday'],
      ['4', 'Thursday'],
      ['5', 'Friday'],
      ['6', 'Saturday'],
      ['7', 'Sunday'],
    ]);
    expect(screen.getByText(/Reports still start the week on Monday\./)).toBeInTheDocument();
  });

  it.each(['engineer', 'operator', 'viewer'] as const)(
    'the week start cannot be changed by the %s role',
    async (role) => {
      const { qc } = backend(role);
      wrap(qc, <ProductionDayPage />);
      const select = await screen.findByLabelText('The week starts on');
      expect(off(select)).toBe(true);
      expect(off(screen.getByRole('button', { name: 'Save week start' }))).toBe(true);
    },
  );

  it('a half-hour day start is one message, not one per shift', async () => {
    const { qc } = backend('admin');
    wrap(qc, <ProductionDayPage />);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Change day start or shifts from a date' }),
    );
    fireEvent.change(screen.getByLabelText(/Day starts at/), { target: { value: '06:30' } });
    fireEvent.change(screen.getByLabelText(/Applies from/), {
      target: { value: addLabelDays(new Date().toISOString().slice(0, 10), 5) },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add change' }));
    expect(await screen.findByText(/day start must be a whole hour/)).toBeInTheDocument();
    expect(screen.queryByText(/must start on a whole hour/)).toBeNull();
    expect(screen.queryByTestId('form-problem')).toBeNull();
  });
});
