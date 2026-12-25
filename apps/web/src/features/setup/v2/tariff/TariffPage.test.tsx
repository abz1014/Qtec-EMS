import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetMockTariff } from '@/shared/api/mock/handlers/cost';
import { backend, wrap } from '../../testBackend';
import { TariffPage } from './TariffPage';

beforeEach(() => {
  localStorage.clear();
  resetMockTariff();
});
afterEach(() => vi.unstubAllGlobals());

const off = (el: HTMLElement) =>
  el.getAttribute('aria-disabled') === 'true' || (el as HTMLButtonElement).disabled;

describe('TariffPage', () => {
  /** Press a save button, then accept the months it would change. */
  const saveAndConfirm = async (button: string) => {
    fireEvent.click(await screen.findByRole('button', { name: button }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm and save' }));
  };
  const posted = (calls: { method: string; path: string; body?: unknown }[]) =>
    calls.filter((c) => c.method === 'POST' && c.path === '/cost/tariff/versions');

  it('shows the Not set state with an empty tariff', async () => {
    const { qc } = backend('admin');
    wrap(qc, <TariffPage />);
    expect(await screen.findByText('Not set', { selector: '.k2-state' })).toBeInTheDocument();
    expect(screen.getByText(/Set tariff rates in/)).toBeInTheDocument();
    expect(screen.getByText(/to see last month/)).toBeInTheDocument();
    expect(off(await screen.findByRole('button', { name: 'Save rates' }))).toBe(true);
  });

  it('admin sets the first TOU rates, confirms the months they change and sees last month cost', async () => {
    const { qc, calls } = backend('admin');
    wrap(qc, <TariffPage />);
    fireEvent.change(await screen.findByLabelText('Off-peak rate (PKR per kWh)'), {
      target: { value: '32' },
    });
    fireEvent.change(screen.getByLabelText('Peak rate (PKR per kWh)', { exact: true }), {
      target: { value: '41' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add peak window' }));
    fireEvent.change(screen.getByLabelText('Window 1 start'), { target: { value: '18' } });
    fireEvent.change(screen.getByLabelText('Window 1 end'), { target: { value: '22' } });
    expect(screen.getByTestId('coverage')).toHaveTextContent('Peak 18:00 to 22:00 (4 h)');
    fireEvent.click(screen.getByRole('button', { name: 'Save rates' }));
    const review = await screen.findByTestId('change-review');
    expect(review).toHaveTextContent('calendar month');
    expect(review).toHaveTextContent('Reports already saved do not change');
    expect(screen.getByRole('table', { name: 'Months that change' })).toHaveTextContent('so far');
    expect(posted(calls)).toHaveLength(0); // nothing is saved before the confirmation
    fireEvent.click(screen.getByRole('button', { name: 'Confirm and save' }));
    expect(await screen.findByText('Tariff saved.')).toBeInTheDocument();
    expect(posted(calls)[0]!.body).toMatchObject({
      effectiveFrom: null,
      confirm: expect.any(String),
      tariff: {
        peakWindows: [{ startHour: 18, endHour: 22 }],
        peakRatePerKwh: 41,
        offPeakRatePerKwh: 32,
        mdiRatePerKw: null,
      },
    });
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
    expect(await screen.findByTestId('cost-preview')).toHaveTextContent('Cost for last month');
    expect(screen.getByText('Configured')).toBeInTheDocument();
  });

  it('Back leaves the months unsaved and keeps what was typed', async () => {
    const { qc, calls } = backend('admin');
    wrap(qc, <TariffPage />);
    const offPeak = await screen.findByLabelText('Off-peak rate (PKR per kWh)');
    fireEvent.change(offPeak, { target: { value: '32' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Save rates' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Back' }));
    expect(screen.queryByTestId('change-review')).toBeNull();
    expect(offPeak).toHaveValue('32');
    expect(posted(calls)).toHaveLength(0);
  });

  it('a refused save shows why, keeps what was typed and does not say saved', async () => {
    const { qc, calls } = backend('admin');
    wrap(qc, <TariffPage />);
    const mdi = await screen.findByLabelText('MDI charge (PKR per kW)');
    fireEvent.change(mdi, { target: { value: '1250' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save rates' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Enter the energy rates: the off-peak rate, and the peak rate when there are peak hours',
    );
    expect(mdi).toHaveValue('1250');
    expect(screen.queryByText('Tariff saved.')).toBeNull();
    expect(posted(calls)).toHaveLength(0);
  });

  it('a large site answers in stages: the page shows how far it is, then the months', async () => {
    let finished = false;
    const { qc } = backend('admin', (method, path) => {
      if (method !== 'POST' || path !== '/cost/tariff/versions/preview') return undefined;
      const part = {
        confirmRequired: true,
        noCostAfter: false,
        confirm: finished ? 'token' : null,
        asOf: '2026-12-01T00:00:00+05:00',
        months: [],
        ...(finished ? {} : { pending: { done: 2, total: 14 } }),
      };
      return new Response(JSON.stringify(part), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    wrap(qc, <TariffPage />);
    fireEvent.change(await screen.findByLabelText('Off-peak rate (PKR per kWh)'), {
      target: { value: '32' },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Save rates' }));
    expect(await screen.findByText(/2 of 14 done/)).toBeInTheDocument();
    finished = true;
    expect(await screen.findByRole('button', { name: 'Confirm and save' })).toBeInTheDocument();
  });

  it('SQL Server keeps the one-step save', async () => {
    const reply = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });
    const { qc, calls } = backend('engineer', (method, path) => {
      if (path === '/cost/tariff/versions') return reply({ message: 'PostgreSQL only' }, 501);
      if (method === 'PUT' && path === '/cost/tariff') return reply(stored([]));
      return undefined;
    });
    wrap(qc, <TariffPage />);
    fireEvent.change(await screen.findByLabelText('Off-peak rate (PKR per kWh)'), {
      target: { value: '32' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save tariff' }));
    expect(await screen.findByText('Tariff saved.')).toBeInTheDocument();
    expect(calls.find((c) => c.method === 'PUT')!.path).toBe('/cost/tariff');
    expect(screen.queryByRole('table', { name: 'Tariff versions' })).toBeNull();
  });

  it('rejects overlapping windows and blocks save', async () => {
    const { qc, calls } = backend('admin');
    wrap(qc, <TariffPage />);
    fireEvent.change(await screen.findByLabelText('Off-peak rate (PKR per kWh)'), {
      target: { value: '32' },
    });
    for (const [s, e] of [
      ['18', '22'],
      ['20', '23'],
    ] as const) {
      fireEvent.click(screen.getByRole('button', { name: 'Add peak window' }));
      const n = screen.getAllByText(/^Window \d start$/).length;
      fireEvent.change(screen.getByLabelText(`Window ${n} start`), { target: { value: s } });
      fireEvent.change(screen.getByLabelText(`Window ${n} end`), { target: { value: e } });
    }
    expect(screen.getByText('Peak windows must not overlap')).toBeInTheDocument();
    expect(off(screen.getByRole('button', { name: 'Save rates' }))).toBe(true);
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('shows a rate error inline', async () => {
    const { qc } = backend('admin');
    wrap(qc, <TariffPage />);
    fireEvent.change(await screen.findByLabelText('MDI charge (PKR per kW)'), {
      target: { value: '-5' },
    });
    expect(screen.getByText('Enter a number, 0 or more')).toBeInTheDocument();
  });

  const stored = (windows: { startHour: number; endHour: number }[]) => ({
    schemaVersion: 1,
    currency: 'PKR',
    peakWindows: windows,
    peakRatePerKwh: 41,
    offPeakRatePerKwh: 32,
    mdiRatePerKw: null,
    fixedChargePerMonth: null,
  });
  const serve = (doc: unknown) => (method: string, path: string) =>
    method === 'GET' && path === '/cost/tariff'
      ? new Response(JSON.stringify(doc), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      : undefined;
  // Seven separate one-hour windows: every field check and the overlap check pass, only the schema (max 6) fails.
  const seven = Array.from({ length: 7 }, (_, i) => ({ startHour: i * 2, endHour: i * 2 + 1 }));

  it('shows a form message when the stored tariff passes the field checks but fails the schema', async () => {
    const { qc } = backend('admin', serve(stored(seven)));
    wrap(qc, <TariffPage />);
    expect(await screen.findByTestId('form-problem')).toHaveTextContent(/cannot be saved/);
    expect(screen.getByTestId('form-problem').textContent).not.toMatch(/highlighted/);
    expect(off(screen.getByRole('button', { name: 'Save rates' }))).toBe(true);
  });

  it('does not show that message to a read-only user', async () => {
    const { qc } = backend('viewer', serve(stored(seven)));
    wrap(qc, <TariffPage />);
    await screen.findByRole('button', { name: 'Save rates' });
    expect(screen.queryByTestId('form-problem')).toBeNull();
  });

  it('adding an empty peak window shows no schema message', async () => {
    const { qc } = backend('admin');
    wrap(qc, <TariffPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add peak window' }));
    expect(screen.queryByTestId('form-problem')).toBeNull();
    expect(screen.queryByText('Peak windows must not overlap')).toBeNull();
  });

  it('overlapping windows show only the overlap message', async () => {
    const { qc } = backend(
      'engineer',
      serve(
        stored([
          { startHour: 18, endHour: 22 },
          { startHour: 20, endHour: 23 },
        ]),
      ),
    );
    wrap(qc, <TariffPage />);
    expect(await screen.findByText('Peak windows must not overlap')).toBeInTheDocument();
    expect(screen.queryByTestId('form-problem')).toBeNull();
  });

  it.each(['engineer', 'operator', 'viewer'] as const)(
    '%s sees the tariff read-only',
    async (role) => {
      const { qc, calls } = backend(role);
      wrap(qc, <TariffPage />);
      const off32 = await screen.findByLabelText('Off-peak rate (PKR per kWh)');
      expect(off32).toHaveAttribute('readonly');
      expect(screen.getByText(/You can read the tariff but not change it/)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Add peak window' })).toBeDisabled();
      expect(off(screen.getByRole('button', { name: 'Save rates' }))).toBe(true);
      await waitFor(() => expect(calls.some((c) => c.path === '/cost/tariff')).toBe(true));
      expect(calls.some((c) => c.method !== 'GET')).toBe(false);
    },
  );

  describe('rate history (C-3)', () => {
    const rates = async (off: string, peak: string) => {
      fireEvent.change(await screen.findByLabelText('Off-peak rate (PKR per kWh)'), {
        target: { value: off },
      });
      fireEvent.change(screen.getByLabelText('Peak rate (PKR per kWh)', { exact: true }), {
        target: { value: peak },
      });
    };

    it('admin adds new rates from a date; the older version stays in the list', async () => {
      const { qc, calls } = backend('admin');
      wrap(qc, <TariffPage />);
      await rates('32', '41');
      await saveAndConfirm('Save rates');
      expect(await screen.findByText('Tariff saved.')).toBeInTheDocument();
      // the first save is version 1, from the beginning
      expect(await screen.findByRole('table', { name: 'Tariff versions' })).toHaveTextContent(
        'From the beginning',
      );
      fireEvent.click(screen.getByRole('button', { name: 'Add new rates from a date' }));
      // the form is the second one on the page: the new rates start from a date
      const offs = screen.getAllByLabelText('Off-peak rate (PKR per kWh)');
      fireEvent.change(offs[offs.length - 1]!, { target: { value: '40' } });
      const add = screen.getByRole('button', { name: 'Add rates' });
      expect(off(add)).toBe(true); // no date yet
      fireEvent.change(screen.getByLabelText('Rates apply from (site date)'), {
        target: { value: '2026-01-01' },
      });
      await saveAndConfirm('Add rates');
      await waitFor(() => expect(posted(calls)).toHaveLength(2));
      expect(posted(calls)[1]!.body).toMatchObject({
        effectiveFrom: '2026-01-01',
        tariff: { offPeakRatePerKwh: 40, peakRatePerKwh: 41 },
      });
      await waitFor(() =>
        expect(screen.getByRole('table', { name: 'Tariff versions' })).toHaveTextContent(
          '1 Jan 2026',
        ),
      );
      // the single save form is gone, the history takes over
      expect(screen.queryByRole('button', { name: 'Save rates' })).toBeNull();
      // the first version cannot be deleted
      expect(screen.queryByRole('button', { name: 'Delete version 1' })).toBeNull();
      expect(screen.getByRole('button', { name: 'Delete version 2' })).toBeInTheDocument();
      expect(screen.getByText('Rates added.')).toBeInTheDocument();
      // the focus is back on the button that opened the form
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Add new rates from a date' })).toHaveFocus(),
      );
    });

    it('delete sends no JSON content type without a body (the server answers 400 to that)', async () => {
      const { qc, calls } = backend('admin');
      wrap(qc, <TariffPage />);
      await rates('32', '41');
      await saveAndConfirm('Save rates');
      await screen.findByRole('table', { name: 'Tariff versions' });
      fireEvent.click(screen.getByRole('button', { name: 'Add new rates from a date' }));
      fireEvent.change(await screen.findByLabelText('Rates apply from (site date)'), {
        target: { value: '2026-01-01' },
      });
      const offs = screen.getAllByLabelText('Off-peak rate (PKR per kWh)');
      fireEvent.change(offs[offs.length - 1]!, { target: { value: '40' } });
      await saveAndConfirm('Add rates');
      fireEvent.click(await screen.findByRole('button', { name: 'Delete version 2' }));
      expect(await screen.findByTestId('change-review')).toBeInTheDocument();
      expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
      fireEvent.click(screen.getByRole('button', { name: 'Confirm delete version 2' }));
      expect(await screen.findByText('Version deleted.')).toBeInTheDocument();
      const del = calls.find((c) => c.method === 'DELETE')!;
      expect(del.headers.get('content-type')).toBeNull();
    });

    /** The confirmation the mock asks for when a version is added from that instant. */
    const confirmFor = async (effectiveFrom: string, first: unknown) => {
      const res = await fetch('/api/v1/cost/tariff/versions/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'create',
          effectiveFrom,
          tariff: (first as { tariff: unknown }).tariff,
        }),
      });
      return ((await res.json()) as { confirm: string | null }).confirm ?? undefined;
    };

    it('another administrator saved meanwhile: a plain message, a fresh preview, the typing stays', async () => {
      const { qc, calls } = backend('admin');
      wrap(qc, <TariffPage />);
      await rates('32', '41');
      await saveAndConfirm('Save rates');
      await screen.findByRole('table', { name: 'Tariff versions' });
      fireEvent.click(screen.getByRole('button', { name: 'Add new rates from a date' }));
      const offs = screen.getAllByLabelText('Off-peak rate (PKR per kWh)');
      const typed = offs[offs.length - 1]!;
      fireEvent.change(typed, { target: { value: '40' } });
      fireEvent.change(screen.getByLabelText('Rates apply from (site date)'), {
        target: { value: '2026-01-01' },
      });
      // the other administrator adds a later version
      await fetch('/api/v1/cost/tariff/versions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          effectiveFrom: '2030-01-01',
          tariff: (posted(calls)[0]!.body as { tariff: unknown }).tariff,
        }),
      });
      fireEvent.click(screen.getByRole('button', { name: 'Add rates' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('Someone else changed the tariff');
      expect(await screen.findByTestId('change-review')).toBeInTheDocument();
      expect(typed).toHaveValue('40');
      fireEvent.click(screen.getByRole('button', { name: 'Confirm and save' }));
      expect(await screen.findByText('Rates added.')).toBeInTheDocument();
    });

    it('editing a version that starts at 12:00 keeps the 12:00', async () => {
      const { qc, calls } = backend('admin');
      wrap(qc, <TariffPage />);
      await rates('32', '41');
      await saveAndConfirm('Save rates');
      await screen.findByRole('table', { name: 'Tariff versions' });
      // a version added through the API with a start at 12:00
      await fetch('/api/v1/cost/tariff/versions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          effectiveFrom: '2026-01-01T12:00:00+05:00',
          tariff: (posted(calls)[0]!.body as { tariff: unknown }).tariff,
          confirm: await confirmFor('2026-01-01T12:00:00+05:00', posted(calls)[0]!.body),
        }),
      });
      await qc.invalidateQueries({ queryKey: ['cost'] });
      expect(await screen.findByText('1 Jan 2026, 12:00')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Edit version 2' }));
      expect(await screen.findByText(/From 12:00 \(site time\) on this date/)).toBeInTheDocument();
      fireEvent.change(screen.getByLabelText('Rates apply from (site date)'), {
        target: { value: '2026-01-05' },
      });
      // the same rates from another date: nothing is priced differently, so nothing to confirm
      fireEvent.click(screen.getByRole('button', { name: 'Save version' }));
      await waitFor(() =>
        expect(calls.some((c) => c.method === 'PUT' && c.path.includes('/versions/'))).toBe(true),
      );
      expect(
        calls.find((c) => c.method === 'PUT' && c.path.includes('/versions/'))!.body,
      ).toMatchObject({
        effectiveFrom: '2026-01-05T12:00:00+05:00',
      });
    });

    it('an engineer sees the history but its buttons are disabled with a reason', async () => {
      const admin = backend('admin');
      const first = wrap(admin.qc, <TariffPage />);
      await rates('32', '41');
      await saveAndConfirm('Save rates');
      await screen.findByRole('table', { name: 'Tariff versions' });
      first.unmount();
      const { qc } = backend('engineer');
      wrap(qc, <TariffPage />);
      await screen.findByRole('table', { name: 'Tariff versions' });
      expect(off(screen.getByRole('button', { name: 'Add new rates from a date' }))).toBe(true);
      expect(off(screen.getByRole('button', { name: 'Edit version 1' }))).toBe(true);
    });
  });
});
