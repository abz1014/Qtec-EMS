import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { UtilityBillingResponse } from '@qtech-ems/contracts';
import type { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { billingHandler, bumpMockBillingRevision } from '@/shared/api/mock/handlers/billing';
import { backend, wrap, type Override } from '../../testBackend';
import { BillPage } from './BillPage';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-24T10:00:00+05:00'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const button = (name: string | RegExp) => screen.findByRole('button', { name });
const press = async (name: string | RegExp) => fireEvent.click(await button(name));
const type = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const off = (el: HTMLElement) =>
  el.getAttribute('aria-disabled') === 'true' || (el as HTMLButtonElement).disabled;
const now = () => screen.findByText(/^This bill:/);
const addDate = async (date: string) => {
  await press('Add bill date');
  type('Bill date (day the meter was read)', date);
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByRole('button', { name: 'Add bill date' });
};

/** The mock's state, changed: for cases the demo hierarchy does not have. */
const reshaped =
  (change: (s: UtilityBillingResponse) => void): Override =>
  (method, path, body, headers, url) => {
    if (method !== 'GET' || !path.startsWith('/billing/')) return undefined;
    const res = billingHandler({ path, method, body, headers, url })!;
    return new Response(
      new ReadableStream({
        async start(out) {
          const state = (await res.json()) as UtilityBillingResponse;
          change(state);
          out.enqueue(new TextEncoder().encode(JSON.stringify(state)));
          out.close();
        },
      }),
    );
  };

describe('BillPage', () => {
  it('keeps one connection simple: no meter assigning, plain words for the current bill', async () => {
    const { qc } = backend('admin');
    wrap(qc, <BillPage />);
    expect(await now()).toHaveTextContent('This bill: 1 December to 31 December');
    expect(screen.getByText(/because no bill date is entered/)).toBeInTheDocument();
    expect(
      screen.getByText(/Every utility main meter of the site is on this bill/),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Hierarchy' })).toHaveAttribute(
      'href',
      '/setup/hierarchy',
    );
    expect(
      screen.getByText(/are not used for cost yet\. The sanctioned load is used/),
    ).toBeInTheDocument();
    expect(screen.getByText('750 kW today')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Choose meters/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Delete this connection/ })).toBeNull();
    expect(screen.queryByText(/same prices/)).toBeNull();
    expect(screen.getByText(/also the contract maximum demand/)).toBeInTheDocument();
  });

  it('an admin sets the billing day, adds and changes bill dates over a year end', async () => {
    const { qc, calls } = backend('admin');
    wrap(qc, <BillPage />);
    await press('Edit name and billing day of Utility connection');
    expect(screen.getByText(/29, 30 or 31 means the last day/)).toBeInTheDocument();
    type('Billing day (1 to 31)', '5');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(async () =>
      expect(await now()).toHaveTextContent('This bill: 5 December to 4 January'),
    );

    await press('Add bill date');
    expect(screen.getByText(/That day belongs to the new bill/)).toBeInTheDocument();
    type('Bill date (day the meter was read)', '2027-01-07');
    expect(screen.getByRole('status')).toHaveTextContent(
      '5 December 2026 to 6 January 2027 (33 days)',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(async () =>
      expect(await now()).toHaveTextContent('This bill: 5 December to 6 January'),
    );
    expect(calls.find((c) => c.path.endsWith('/bill-dates'))?.body).toEqual({ date: '2027-01-07' });

    await press('Change bill date 7 January 2027');
    type('Bill date (day the meter was read)', '2027-01-03');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await press('Delete bill date 3 January 2027');
    await press('Yes, delete');
    expect(await screen.findByText('No bill date entered yet.')).toBeInTheDocument();
  });

  it('warns, without blocking, of a bill shorter than 20 days', async () => {
    const { qc } = backend('admin');
    wrap(qc, <BillPage />);
    await addDate('2026-12-05');
    await press('Add bill date');
    type('Bill date (day the meter was read)', '2026-12-15');
    expect(screen.getByRole('status')).toHaveTextContent('shorter than 20 days');
    expect(off(screen.getByRole('button', { name: 'Save' }))).toBe(false);
  });

  it('warns, without blocking, when a bill would be longer than 40 days', async () => {
    const { qc } = backend('admin');
    wrap(qc, <BillPage />);
    await addDate('2026-10-05');
    await press('Add bill date');
    type('Bill date (day the meter was read)', '2027-01-05');
    expect(screen.getByRole('status')).toHaveTextContent('longer than 40 days');
    expect(off(screen.getByRole('button', { name: 'Save' }))).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    // the server's own words for the saved dates
    expect(await screen.findByRole('list', { name: 'Warnings' })).toHaveTextContent(
      /days long\. Check whether a bill date is missing/,
    );
  });

  it('refuses bad input before it is sent', async () => {
    const { qc, calls } = backend('admin');
    wrap(qc, <BillPage />);
    await press('Edit name and billing day of Utility connection');
    type('Billing day (1 to 31)', '40');
    type('Name', ' ');
    expect(screen.queryByText('Enter a name')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByText('Enter a day from 1 to 31, or leave it empty')).toBeInTheDocument();
    expect(screen.getByText('Enter a name')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    // the focus goes back to what opened the form
    expect(await button('Edit name and billing day of Utility connection')).toHaveFocus();

    await press('Add sanctioned load');
    expect(screen.queryByText(/already a load from the beginning/)).toBeNull();
    type('Sanctioned load (kW)', '-5');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByText('Enter a number of kW above 0')).toBeInTheDocument();
    expect(
      screen.getByText('There is already a load from the beginning: pick a start date'),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(calls.filter((c) => c.method !== 'GET')).toEqual([]);
  });

  it('changes the sanctioned load from a date and says when there is none', async () => {
    const { qc } = backend('admin');
    wrap(qc, <BillPage />);
    await press('Add sanctioned load');
    type('Sanctioned load (kW)', '900');
    type('Applies from', '2026-12-10');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('900 kW today')).toBeInTheDocument();
    for (const name of [/^Delete sanctioned load 900/, /^Delete sanctioned load 750/]) {
      await press(name);
      await press('Yes, delete');
      await waitFor(() => expect(screen.queryByRole('button', { name })).toBeNull());
    }
    expect(screen.getByText(/no minimum from the sanctioned load/)).toHaveTextContent('Not set.');
  });

  it('keeps what was typed when somebody else saved first, and explains', async () => {
    const { qc } = backend('admin');
    wrap(qc, <BillPage />);
    await press('Edit name and billing day of Utility connection');
    type('Name', 'Mine');
    bumpMockBillingRevision('Theirs');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Somebody else saved this connection',
    );
    expect(screen.getByLabelText('Name')).toHaveValue('Mine');
    expect(screen.getByRole('heading', { level: 2, name: 'Theirs' })).toBeInTheDocument();
    // saving again is the user's decision to replace theirs
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'Mine' })).toBeInTheDocument();
  });

  it('does not delete over somebody else, and says so', async () => {
    const { qc, calls } = backend('admin');
    wrap(qc, <BillPage />);
    await press(/^Delete sanctioned load 750/);
    bumpMockBillingRevision('Theirs');
    await press('Yes, delete');
    expect(await screen.findByRole('alert')).toHaveTextContent('nothing was deleted');
    expect(screen.getByText('750 kW today')).toBeInTheDocument();
    await press('Yes, delete');
    await waitFor(() => expect(screen.queryByText('750 kW today')).toBeNull());
    expect(calls.filter((c) => c.method === 'DELETE')).toHaveLength(2);
  });

  it('keeps the typed date when somebody else removed the one being changed', async () => {
    const { qc } = backend('admin');
    wrap(qc, <BillPage />);
    await addDate('2026-12-05');
    await press('Change bill date 5 December 2026');
    type('Bill date (day the meter was read)', '2026-12-07');
    billingHandler({
      path: '/billing/sites/site1/connections/conn-1/bill-dates/2026-12-05',
      url: new URL('http://x'),
      method: 'DELETE',
      body: undefined,
      headers: new Headers(),
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('is no longer there');
    expect(screen.getByLabelText('Bill date (day the meter was read)')).toHaveValue('2026-12-07');
  });

  it('lets a stored meter that may not stay be taken off, and says past bills change', async () => {
    const { qc } = backend(
      'admin',
      reshaped((s) => {
        s.connections[0]!.assignedDeviceIds = ['mtr-10'];
        s.incomers[0]!.assignable = false;
      }),
    );
    wrap(qc, <BillPage />);
    await press('Choose meters for Utility connection');
    fireEvent.click(within(screen.getByRole('group')).getByRole('checkbox'));
    expect(screen.getByRole('status')).toHaveTextContent('changes past bills too');
  });

  it('keeps the next form open when an earlier save answers late', async () => {
    let answer = () => {};
    const { qc } = backend('admin', (method, path, body, headers, url) => {
      if (method !== 'PUT') return undefined;
      const res = billingHandler({ path, method, body, headers, url })!;
      return new Response(
        new ReadableStream({
          start(out) {
            answer = () =>
              void res.arrayBuffer().then((b) => {
                out.enqueue(new Uint8Array(b));
                out.close();
              });
          },
        }),
      );
    });
    wrap(qc, <BillPage />);
    await press('Edit name and billing day of Utility connection');
    type('Name', 'Renamed');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await press('Add bill date');
    type('Bill date (day the meter was read)', '2027-01-05');
    answer();
    expect(await screen.findByRole('heading', { level: 2, name: 'Renamed' })).toBeInTheDocument();
    expect(screen.getByLabelText('Bill date (day the meter was read)')).toHaveValue('2027-01-05');
  });

  it('shows the server words for a taken name', async () => {
    const { qc } = backend('admin');
    wrap(qc, <BillPage />);
    await press('Add another utility connection');
    type('Name', 'utility connection');
    fireEvent.click(screen.getByRole('button', { name: 'Add connection' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Another utility connection');
  });

  it('with two connections assigns meters and names the one in no bill', async () => {
    const { qc } = backend('admin');
    wrap(qc, <BillPage />);
    await press('Add another utility connection');
    type('Name', 'Second bill');
    fireEvent.click(screen.getByRole('button', { name: 'Add connection' }));
    const problems = await screen.findByRole('list', { name: 'Warnings' });
    expect(problems).toHaveTextContent('is not assigned to any connection');
    expect(problems).not.toHaveTextContent('mtr-10');
    expect(screen.getByText(/All connections use the same prices/)).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Limits and targets' })[0]).toHaveAttribute(
      'href',
      '/setup/settings',
    );
    expect(screen.getAllByText(/This bill has no meter/)).toHaveLength(2);

    await press('Choose meters for Second bill');
    fireEvent.click(within(screen.getByRole('group')).getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Save meters' }));
    await waitFor(() => expect(screen.queryByRole('list', { name: 'Warnings' })).toBeNull());
    await press('Choose meters for Utility connection');
    const taken = within(screen.getByRole('group')).getByRole('checkbox');
    expect(taken).toBeDisabled();
    expect(taken.closest('label')).toHaveTextContent('(on Second bill)');

    const del = screen.getByRole('button', { name: 'Delete this connection: Second bill' });
    expect(del).toBeDisabled();
    expect(screen.getByText(/It still has meters assigned \(Main/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await press('Choose meters for Second bill');
    fireEvent.click(within(screen.getByRole('group')).getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Save meters' }));
    await waitFor(() =>
      expect(screen.queryByText(/It still has meters assigned \(Main/)).toBeNull(),
    );
    expect(
      screen.getByText(/gauges, reports and demand alarms do not use the sanctioned loads/),
    ).toBeInTheDocument();
    await press('Delete this connection: Second bill');
    expect(screen.getByRole('group')).toHaveTextContent(
      'All main meters will then be on Utility connection.',
    );
    await press('Yes, delete');
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Second bill' })).toBeNull());
  });

  it.each([
    ['viewer', /^Read only\./, false],
    ['operator', /^Read only\./, false],
    ['engineer', /^You can change bill dates\./, true],
  ] as const)('shows a %s what they may change, and why', async (role, why, dates) => {
    const { qc } = backend(role);
    wrap(qc, <BillPage />);
    await now();
    expect(screen.getByRole('note')).toHaveTextContent(why);
    expect(screen.queryByRole('button', { name: 'Add bill date' }) !== null).toBe(dates);
    expect(screen.queryByRole('button', { name: /Edit name|sanctioned|connection/ })).toBeNull();
  });

  it('says so on a site with no main meter and no load', async () => {
    const { qc } = backend(
      'admin',
      reshaped((s) => {
        s.incomers = [];
        Object.assign(s.connections[0]!, {
          incomerDeviceIds: [],
          sanctionedLoads: [],
          sanctionedLoadKw: null,
          billingDay: null,
        });
      }),
    );
    wrap(qc, <BillPage />);
    expect(await screen.findByText(/no main meter yet/)).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Hierarchy' })).not.toHaveLength(0);
    expect(screen.getByText('Not set.', { selector: 'dd b' })).toBeInTheDocument();
    expect(screen.getByText(/A month with no entered date/)).toBeInTheDocument();
    expect(screen.getByText(/no minimum from the sanctioned load/)).toBeInTheDocument();
  });

  it('lists a retired meter that is on no connection', async () => {
    const { qc } = backend(
      'admin',
      reshaped((s) => {
        s.connections.push({ ...s.connections[0]!, id: 'conn-2', name: 'Second bill' });
        s.incomers.push({
          deviceId: 'mtr-9',
          supplyType: 'utility',
          assignable: true,
          retiredAt: '2026-03-01T19:00:00.000Z',
          connectionId: null,
        });
      }),
    );
    wrap(qc, <BillPage />);
    expect(await screen.findByText(/Retired meters on no connection/)).toHaveTextContent(
      'retired 2 March 2026',
    );
    expect(await button('Choose meters for Second bill')).toBeInTheDocument();
  });

  it('offers the demand choice only for more than one main meter', async () => {
    const { qc, calls } = backend(
      'admin',
      reshaped((s) => s.connections[0]!.incomerDeviceIds.push('mtr-11')),
    );
    wrap(qc, <BillPage />);
    await press('Edit name and billing day of Utility connection');
    expect(screen.getByRole('radio', { name: /at the same moment/ })).toBeChecked();
    expect(screen.getByText('The second option has no effect yet.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: /own highest demand/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'PUT')?.body).toMatchObject({
        demandCombination: 'separatePeaks',
      }),
    );
  });

  it('has no demand choice with one main meter', async () => {
    const { qc } = backend('admin');
    wrap(qc, <BillPage />);
    await press('Edit name and billing day of Utility connection');
    expect(screen.queryByRole('radio')).toBeNull();
  });

  it('shows a retired main meter with its date', async () => {
    const { qc } = backend(
      'admin',
      reshaped((s) => {
        s.incomers[0]!.retiredAt = '2026-12-09T19:00:00.000Z';
      }),
    );
    wrap(qc, <BillPage />);
    expect(
      await screen.findByText(/retired 10 December 2026, still counts before that/),
    ).toBeInTheDocument();
  });

  it('says what SQL Server says, with the page still there', async () => {
    const { qc } = backend('admin', (_m, path) =>
      path.startsWith('/billing/')
        ? new Response(
            JSON.stringify({
              message: 'Utility connections and bill dates are not available on SQL Server',
            }),
            { status: 409 },
          )
        : undefined,
    );
    wrap(qc, <BillPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This page is not available on this installation (SQL Server).',
    );
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Add/ })).toBeNull();
  });

  it('shows the server message when the bill settings are not available', async () => {
    const { qc } = backend('admin', (_m, path) =>
      path.startsWith('/billing/')
        ? new Response(JSON.stringify({ message: 'Not available on this database' }), {
            status: 501,
          })
        : undefined,
    );
    wrap(qc, <BillPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Not available on this database');
  });
});

/** Another tab or person: the state on screen is read again while a form is open. */
const othersSave = async (qc: QueryClient, name = 'Theirs') => {
  bumpMockBillingRevision(name);
  await qc.invalidateQueries({ queryKey: ['billing'] });
  await screen.findByRole('heading', { level: 2, name });
};
const api = (method: string, rest: string, body?: unknown) => {
  const url = new URL(`http://x/billing/sites/site1${rest}`);
  return billingHandler({ path: url.pathname, url, method, body, headers: new Headers() })!;
};
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save' }));
const saysStale = async (words = 'Somebody else saved this connection') => {
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent(words);
  await waitFor(() => expect(alert).toHaveFocus());
};

describe('two people at once, with the page refreshed in between', () => {
  it('name and billing day: 409, their change stays until the save is pressed again', async () => {
    const { qc } = backend('admin');
    wrap(qc, <BillPage />);
    await press('Edit name and billing day of Utility connection');
    type('Name', 'Mine');
    await othersSave(qc);
    save();
    await saysStale();
    expect(screen.getByRole('heading', { level: 2, name: 'Theirs' })).toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toHaveValue('Mine');
    save();
    expect(await screen.findByRole('heading', { level: 2, name: 'Mine' })).toBeInTheDocument();
  });

  it.each([
    ['Add sanctioned load', 'Applies from'],
    [/^Change sanctioned load 750/, 'Sanctioned load (kW)'],
  ])('sanctioned load (%s): 409', async (open, field) => {
    const { qc } = backend('admin');
    wrap(qc, <BillPage />);
    await press(open);
    type('Sanctioned load (kW)', '900');
    if (field === 'Applies from') type(field, '2026-12-10');
    await othersSave(qc);
    save();
    await saysStale();
    expect(screen.getByText('750 kW today')).toBeInTheDocument();
    save();
    expect(await screen.findByText('900 kW today')).toBeInTheDocument();
  });

  it('meters: the form shows the conflict', async () => {
    const { qc } = backend('admin');
    wrap(qc, <BillPage />);
    await press('Add another utility connection');
    type('Name', 'Second bill');
    fireEvent.click(screen.getByRole('button', { name: 'Add connection' }));
    await press('Choose meters for Second bill');
    fireEvent.click(within(screen.getByRole('group')).getByRole('checkbox'));
    api('PUT', '/connections/conn-new-1', { revision: 1, name: 'Theirs', billingDay: null });
    await qc.invalidateQueries({ queryKey: ['billing'] });
    await screen.findByRole('heading', { level: 2, name: 'Theirs' });
    fireEvent.click(screen.getByRole('button', { name: 'Save meters' }));
    await saysStale();
    expect(screen.getAllByText(/This bill has no meter/)).toHaveLength(2);
    expect(within(screen.getByRole('group')).getByRole('checkbox')).toBeChecked();
  });

  it('a load delete and a connection delete delete nothing', async () => {
    const { qc } = backend('admin');
    wrap(qc, <BillPage />);
    await press(/^Delete sanctioned load 750/);
    await othersSave(qc);
    await press('Yes, delete');
    await saysStale('nothing was deleted');
    expect(screen.getByText('750 kW today')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Keep' }));

    await press('Add another utility connection');
    type('Name', 'Second bill');
    fireEvent.click(screen.getByRole('button', { name: 'Add connection' }));
    await press('Delete this connection: Second bill');
    api('PUT', '/connections/conn-new-1', { revision: 1, name: 'Renamed', billingDay: null });
    await qc.invalidateQueries({ queryKey: ['billing'] });
    await screen.findByRole('heading', { level: 2, name: 'Renamed' });
    await press('Yes, delete');
    await saysStale('nothing was deleted');
    expect(screen.getByRole('heading', { level: 2, name: 'Renamed' })).toBeInTheDocument();
  });
});

describe('what the page says', () => {
  it('a date in a far year: no list, the typed value stays', async () => {
    const { qc } = backend('admin');
    wrap(qc, <BillPage />);
    await addDate('2026-12-05');
    await press('Add bill date');
    type('Bill date (day the meter was read)', '2096-12-05');
    expect(screen.getByRole('status')).toHaveTextContent('Too many bills change to list them');
    expect(screen.getByLabelText('Bill date (day the meter was read)')).toHaveValue('2096-12-05');
  });

  it('billing day: says past bills change and lists them all', async () => {
    const { qc } = backend('admin');
    wrap(qc, <BillPage />);
    await press('Edit name and billing day of Utility connection');
    type('Billing day (1 to 31)', '5');
    const preview = screen.getByRole('status');
    expect(preview).toHaveTextContent(
      'Every bill without a typed date changes, past ones too. Around today:',
    );
    expect(preview).not.toHaveTextContent(/And \d+ more/);
    expect(within(preview).getAllByRole('listitem').length).toBeGreaterThan(4);
  });

  it('a load that starts later is named and never shown as today, to the second', async () => {
    const { qc } = backend('admin');
    wrap(qc, <BillPage />);
    await press('Add sanctioned load');
    type('Sanctioned load (kW)', '900');
    type('Applies from', '2027-03-01');
    save();
    await waitFor(() =>
      expect(screen.getByText(/750 kW today/)).toHaveTextContent(
        '750 kW today. From 1 March 2027: 900 kW.',
      ),
    );
    expect(screen.queryByText(/900 kW today/)).toBeNull();
  });

  it.each([
    ['2027-02-28T23:59:59+05:00', '750 kW today. From 1 March 2027: 900 kW.'],
    ['2027-03-01T00:00:00+05:00', '900 kW today'],
  ])('at %s shows "%s"', async (at, words) => {
    vi.setSystemTime(new Date(at));
    api('POST', '/connections/conn-1/sanctioned-loads', {
      revision: 1,
      startDate: '2027-03-01',
      kw: 900,
    });
    const { qc } = backend('admin');
    api('POST', '/connections/conn-1/sanctioned-loads', {
      revision: 1,
      startDate: '2027-03-01',
      kw: 900,
    });
    wrap(qc, <BillPage />);
    expect(await screen.findByText(/kW today/)).toHaveTextContent(words);
  });

  it('with no load says that gauges and alarms have no contract figure', async () => {
    const { qc } = backend('admin');
    wrap(qc, <BillPage />);
    await press(/^Delete sanctioned load 750/);
    await press('Yes, delete');
    expect(
      await screen.findByText(/Gauges and demand alarms have no contract figure/),
    ).toBeInTheDocument();
  });

  it('adding a connection says what happens to the meters; deleting it names the figure', async () => {
    const { qc } = backend('admin');
    wrap(qc, <BillPage />);
    await press('Add another utility connection');
    expect(
      screen.getByText(/no main meter is on any bill until you choose the meters for both/),
    ).toHaveTextContent('Past bills change too.');
    type('Name', 'Second bill');
    fireEvent.click(screen.getByRole('button', { name: 'Add connection' }));
    await press('Delete this connection: Second bill');
    expect(screen.getByRole('group')).toHaveTextContent(
      'The contract figure for gauges, reports and demand alarms will then be 750 kW, the sanctioned load of Utility connection.',
    );
    await press('Yes, delete');
    await waitFor(async () => expect(await button('Add another utility connection')).toHaveFocus());
  });

  it('moves the focus to the Bill dates heading after a date is deleted', async () => {
    const { qc } = backend('admin');
    wrap(qc, <BillPage />);
    await addDate('2026-12-05');
    await press('Delete bill date 5 December 2026');
    await press('Yes, delete');
    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 3, name: 'Bill dates' })).toHaveFocus(),
    );
  });

  it('a saved load makes the contract figure be read again', async () => {
    const { qc } = backend('admin');
    const seen = vi.spyOn(qc, 'invalidateQueries');
    wrap(qc, <BillPage />);
    await press('Add sanctioned load');
    type('Sanctioned load (kW)', '900');
    type('Applies from', '2026-12-10');
    save();
    await screen.findByText('900 kW today');
    expect(seen).toHaveBeenCalledWith({ queryKey: ['site-settings', 'site1'] });
  });

  it.each([
    ['no answer', undefined, 'The server did not confirm the save. It may or may not'],
    ['a 500 without words', 500, 'The server did not confirm the save.'],
    ['403', 403, 'Only administrators can change this.'],
  ])('a failed save (%s) is said in plain words', async (_what, status, words) => {
    const { qc } = backend('admin', (method) => {
      if (method !== 'PUT') return undefined;
      if (!status) throw new TypeError('Failed to fetch');
      return new Response(JSON.stringify({ message: 'Internal server error' }), { status });
    });
    wrap(qc, <BillPage />);
    await press('Edit name and billing day of Utility connection');
    save();
    expect(await screen.findByRole('alert')).toHaveTextContent(words);
  });

  it('says who may change bill dates on a 403', async () => {
    const { qc } = backend('engineer', (method) =>
      method === 'POST'
        ? new Response(JSON.stringify({ message: 'Insufficient role' }), { status: 403 })
        : undefined,
    );
    wrap(qc, <BillPage />);
    await press('Add bill date');
    type('Bill date (day the meter was read)', '2026-12-05');
    save();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Only engineers and administrators can change bill dates.',
    );
  });

  it('offers to try a failed load again, and has words while loading', async () => {
    let fail = true;
    const { qc } = backend('admin', (_m, path) =>
      fail && path.startsWith('/billing/')
        ? new Response(JSON.stringify({ message: 'Database is down' }), { status: 500 })
        : undefined,
    );
    wrap(qc, <BillPage />);
    expect(screen.getByText('Loading the bill settings')).toBeInTheDocument();
    expect(await screen.findByRole('alert')).toHaveTextContent('Database is down');
    fail = false;
    await press('Try again');
    expect(await now()).toBeInTheDocument();
  });
});

describe('when the server cannot be reached', () => {
  const OLD = 'The settings could not be read again, so what is shown may be old.';
  /** Every billing call fails after `down()`. */
  const flaky = (answer: (method: string) => Response | undefined) => {
    let isDown = false;
    const { qc } = backend('admin', (method, path) =>
      isDown && path.startsWith('/billing/') ? answer(method) : undefined,
    );
    return { qc, down: () => (isDown = true) };
  };

  it('keeps the form, what was typed and the message when every call fails', async () => {
    const { qc, down } = flaky(() => {
      throw new TypeError('Failed to fetch');
    });
    wrap(qc, <BillPage />);
    await press('Edit name and billing day of Utility connection');
    type('Name', 'Mine');
    down();
    save();
    expect(await screen.findByText(/did not confirm the save/)).toBeInTheDocument();
    expect(await screen.findByText(OLD)).toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toHaveValue('Mine');
  });

  it('the same after a 409 whose re-read fails', async () => {
    const { qc, down } = flaky(
      (method) =>
        new Response(
          JSON.stringify({ message: method === 'PUT' ? 'Somebody was first' : 'Down' }),
          { status: method === 'PUT' ? 409 : 500 },
        ),
    );
    wrap(qc, <BillPage />);
    await press('Edit name and billing day of Utility connection');
    type('Name', 'Mine');
    down();
    save();
    expect(await screen.findByText(OLD)).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Somebody was first');
    expect(screen.getByLabelText('Name')).toHaveValue('Mine');
  });

  it('does not speak of a save when a delete got no answer', async () => {
    const { qc, down } = flaky(() => {
      throw new TypeError('Failed to fetch');
    });
    wrap(qc, <BillPage />);
    await press(/^Delete sanctioned load 750/);
    down();
    await press('Yes, delete');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('did not confirm the delete');
    expect(alert).not.toHaveTextContent(/save/);
  });

  it('says nothing about the sanctioned load before the settings are read', async () => {
    const { qc } = backend('admin', (_m, path) =>
      path.startsWith('/billing/')
        ? new Response(JSON.stringify({ message: 'SQL Server' }), { status: 409 })
        : undefined,
    );
    wrap(qc, <BillPage />);
    await screen.findByRole('alert');
    expect(screen.queryByText(/The sanctioned load is used/)).toBeNull();
  });
});
