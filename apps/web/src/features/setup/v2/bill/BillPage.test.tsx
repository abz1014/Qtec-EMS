import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { UtilityBillingResponse } from '@qtech-ems/contracts';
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
  type('Meter-reading date', date);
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
    expect(screen.getByText(/bill dates not set\)\./)).toBeInTheDocument();
    expect(screen.getByText('750 kW today')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Choose meters/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Delete Utility/ })).toBeNull();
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
    type('Meter-reading date', '2027-01-07');
    expect(screen.getByRole('status')).toHaveTextContent(
      '5 December 2026 to 6 January 2027 (33 days)',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(async () =>
      expect(await now()).toHaveTextContent('This bill: 5 December to 6 January'),
    );
    expect(calls.find((c) => c.path.endsWith('/bill-dates'))?.body).toEqual({ date: '2027-01-07' });

    await press('Change bill date 7 January 2027');
    type('Meter-reading date', '2027-01-03');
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
    type('Meter-reading date', '2026-12-15');
    expect(screen.getByRole('status')).toHaveTextContent('shorter than 20 days');
    expect(off(screen.getByRole('button', { name: 'Save' }))).toBe(false);
  });

  it('warns, without blocking, when a bill would be longer than 40 days', async () => {
    const { qc } = backend('admin');
    wrap(qc, <BillPage />);
    await addDate('2026-10-05');
    await press('Add bill date');
    type('Meter-reading date', '2027-01-05');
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
    expect(screen.getByText('Enter a day from 1 to 31, or leave it empty')).toBeInTheDocument();
    expect(screen.getByText('Enter a name')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    // the focus goes back to what opened the form
    expect(await button('Edit name and billing day of Utility connection')).toHaveFocus();

    await press('Add sanctioned load');
    type('Sanctioned load (kW)', '-5');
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
    type('Meter-reading date', '2026-12-07');
    billingHandler({
      path: '/billing/sites/site1/connections/conn-1/bill-dates/2026-12-05',
      url: new URL('http://x'),
      method: 'DELETE',
      body: undefined,
      headers: new Headers(),
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('is no longer there');
    expect(screen.getByLabelText('Meter-reading date')).toHaveValue('2026-12-07');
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
    type('Meter-reading date', '2027-01-05');
    answer();
    expect(await screen.findByRole('heading', { level: 2, name: 'Renamed' })).toBeInTheDocument();
    expect(screen.getByLabelText('Meter-reading date')).toHaveValue('2027-01-05');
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

    const del = screen.getByRole('button', { name: 'Delete Second bill' });
    expect(del).toBeDisabled();
    expect(screen.getByText(/It still has meters assigned \(Main/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await press('Choose meters for Second bill');
    fireEvent.click(within(screen.getByRole('group')).getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Save meters' }));
    await waitFor(() =>
      expect(screen.queryByText(/It still has meters assigned \(Main/)).toBeNull(),
    );
    await press('Delete Second bill');
    expect(screen.getByRole('group')).toHaveTextContent(
      'The meters it had will then feed Utility connection.',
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
    expect(screen.getByRole('link', { name: 'Hierarchy' })).toBeInTheDocument();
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
    expect(screen.getByRole('radio', { name: /minute by minute/ })).toBeChecked();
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
    expect(await screen.findByRole('alert')).toHaveTextContent('not available on SQL Server');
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
