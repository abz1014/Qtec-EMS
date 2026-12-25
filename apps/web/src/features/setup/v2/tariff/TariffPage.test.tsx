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
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save tariff' })).toHaveFocus());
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
      fireEvent.click(screen.getByRole('button', { name: 'Yes, delete version 2' }));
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

    describe('review of #375', () => {
      const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), {
          status,
          headers: { 'Content-Type': 'application/json' },
        });
      const offPeak = () => {
        const all = screen.getAllByLabelText('Off-peak rate (PKR per kWh)');
        return all[all.length - 1] as HTMLInputElement;
      };
      const type = (value: string) => fireEvent.change(offPeak(), { target: { value } });
      const dateField = () => screen.getByLabelText('Rates apply from (site date)');
      const click = async (name: string) =>
        fireEvent.click(await screen.findByRole('button', { name }));
      const api = (path: string, method: string, body?: unknown) =>
        fetch(`/api/v1${path}`, {
          method,
          ...(body === undefined
            ? {}
            : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
        });
      const rateSet = (off: number) => ({
        schemaVersion: 1,
        currency: 'PKR',
        peakWindows: [],
        peakRatePerKwh: null,
        offPeakRatePerKwh: off,
        mdiRatePerKw: null,
        fixedChargePerMonth: null,
      });
      /** Save through the API, as another administrator would: preview, then save with its token. */
      const other = async (change: { effectiveFrom: string | null; tariff: unknown }) => {
        const p = (await (
          await api('/cost/tariff/versions/preview', 'POST', { action: 'create', ...change })
        ).json()) as { confirm: string | null };
        await api('/cost/tariff/versions', 'POST', {
          ...change,
          ...(p.confirm ? { confirm: p.confirm } : {}),
        });
      };
      const firstRates = async (off = '32') => {
        await screen.findByLabelText('Off-peak rate (PKR per kWh)');
        await screen.findByRole('button', { name: 'Save rates' });
        type(off);
        await click('Save rates');
        await click('Confirm and save');
        await screen.findByRole('table', { name: 'Tariff versions' });
      };
      const addVersion = async (date: string, off: string) => {
        await click('Add new rates from a date');
        type(off);
        fireEvent.change(dateField(), { target: { value: date } });
        await click('Add rates');
        await click('Confirm and save');
        await screen.findByText('Rates added.');
      };
      const PREVIEW = '/cost/tariff/versions/preview';

      it('first rates saved by someone else while typing: the typing is carried, with a message', async () => {
        const { qc } = backend('admin');
        wrap(qc, <TariffPage />);
        await screen.findByRole('button', { name: 'Save rates' });
        type('32');
        await click('Save rates');
        await screen.findByTestId('change-review');
        await other({ effectiveFrom: null, tariff: rateSet(33) });
        await click('Confirm and save');
        expect(
          await screen.findByText(/Someone else saved the first rates while you were typing/),
        ).toBeInTheDocument();
        expect(offPeak()).toHaveValue('32');
        expect(screen.getByRole('button', { name: 'Add rates' })).toBeInTheDocument();
      });

      it("a refetch that shows someone else's first rates leaves the typed form", async () => {
        const { qc } = backend('admin');
        wrap(qc, <TariffPage />);
        await screen.findByRole('button', { name: 'Save rates' });
        type('32');
        await other({ effectiveFrom: null, tariff: rateSet(33) });
        await qc.invalidateQueries({ queryKey: ['cost'] });
        await screen.findByRole('table', { name: 'Tariff versions' });
        expect(offPeak()).toHaveValue('32');
        await click('Save rates');
        expect(await screen.findByText(/Nothing of yours was saved/)).toBeInTheDocument();
        expect(offPeak()).toHaveValue('32');
      });

      it('the edited version deleted by someone else: message, figures stay, can be added', async () => {
        const { qc } = backend('admin');
        wrap(qc, <TariffPage />);
        await firstRates();
        await addVersion('2026-01-01', '40');
        await click('Edit version 2');
        type('45');
        await click('Save version');
        await screen.findByTestId('change-review');
        const list = (await (await api('/cost/tariff/versions', 'GET')).json()) as {
          versions: { id: string }[];
        };
        const id = list.versions[1]!.id;
        const p = (await (await api(PREVIEW, 'POST', { action: 'delete', id })).json()) as {
          confirm: string;
        };
        await api(`/cost/tariff/versions/${id}?confirm=${encodeURIComponent(p.confirm)}`, 'DELETE');
        await click('Confirm and save');
        expect(
          await screen.findByText(/Someone else deleted these rates while you were working/),
        ).toBeInTheDocument();
        expect(offPeak()).toHaveValue('45');
        expect(screen.queryByRole('button', { name: 'Save version' })).toBeNull();
        await click('Add these figures as new rates from a date');
        expect(offPeak()).toHaveValue('45');
        expect(dateField()).toHaveValue('2026-01-01');
        expect(screen.getByRole('button', { name: 'Add rates' })).toBeInTheDocument();
      });

      it('SQL Server: "Tariff saved." stays and typing survives a refetch', async () => {
        let asked = 0;
        const { qc } = backend('engineer', (method, path) => {
          if (path === '/cost/tariff/versions') {
            asked += 1;
            return json({ message: 'PostgreSQL only' }, 501);
          }
          if (method === 'PUT') return json(stored([]));
          return undefined;
        });
        // the 501 takes a moment, as from a server: the page renders while the versions are being read again
        const instant = fetch;
        vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
          if (String(input).includes('/versions')) await new Promise((r) => setTimeout(r, 20));
          return instant(input, init);
        });
        wrap(qc, <TariffPage />);
        await screen.findByRole('button', { name: 'Save tariff' });
        type('32');
        const field = offPeak();
        await click('Save tariff');
        expect(await screen.findByText('Tariff saved.')).toBeInTheDocument();
        await waitFor(() => expect(asked).toBeGreaterThan(1));
        await new Promise((r) => setTimeout(r, 80)); // the reread has landed
        expect(screen.getByText('Tariff saved.')).toBeInTheDocument();
        expect(offPeak()).toBe(field);
        type('35');
        await qc.invalidateQueries({ queryKey: ['cost'] });
        expect(offPeak()).toBe(field);
        expect(field).toHaveValue('35');
      });

      it('"Tariff saved." goes when a form or a delete opens', async () => {
        const { qc } = backend('admin');
        wrap(qc, <TariffPage />);
        await firstRates();
        expect(await screen.findByText('Tariff saved.')).toBeInTheDocument();
        await click('Add new rates from a date');
        expect(screen.queryByText('Tariff saved.')).toBeNull();
      });

      it('a save that got no answer says the rates may have been saved and reloads the history', async () => {
        let lose = false;
        const { qc, calls } = backend('admin', (method, path) =>
          lose && method === 'POST' && path === '/cost/tariff/versions'
            ? json({ message: 'Bad gateway' }, 502)
            : undefined,
        );
        wrap(qc, <TariffPage />);
        await firstRates();
        await click('Add new rates from a date');
        type('40');
        fireEvent.change(dateField(), { target: { value: '2026-01-01' } });
        await click('Add rates');
        await screen.findByTestId('change-review');
        lose = true;
        const before = calls.filter(
          (c) => c.method === 'GET' && c.path.endsWith('versions'),
        ).length;
        await click('Confirm and save');
        expect(await screen.findByText(/The rates may have been saved/)).toBeInTheDocument();
        await waitFor(() =>
          expect(
            calls.filter((c) => c.method === 'GET' && c.path.endsWith('versions')).length,
          ).toBeGreaterThan(before),
        );
        await waitFor(() =>
          expect(screen.getByRole('button', { name: 'Add rates' })).toHaveFocus(),
        );
      });

      const pending = { done: 2, total: 14 };
      const staged = (more: boolean, confirm: string | null) =>
        json({
          confirmRequired: true,
          noCostAfter: false,
          confirm,
          asOf: '2026-12-01T00:00:00+05:00',
          months: [],
          ...(more ? { pending } : {}),
        });

      it('the fields are off while the months are worked out', async () => {
        let more = true;
        const { qc } = backend('admin', (_m, path) =>
          path === PREVIEW ? staged(more, more ? null : 't') : undefined,
        );
        wrap(qc, <TariffPage />);
        await screen.findByRole('button', { name: 'Save rates' });
        type('50');
        await click('Save rates');
        await screen.findByText(/2 of 14 done/);
        expect(offPeak()).toBeDisabled();
        more = false;
        await screen.findByRole('button', { name: 'Confirm and save' });
        expect(offPeak()).toBeEnabled();
      });

      it('an edit of the form takes the shown months away', async () => {
        const { qc } = backend('admin');
        wrap(qc, <TariffPage />);
        await screen.findByRole('button', { name: 'Save rates' });
        type('32');
        await click('Save rates');
        await screen.findByTestId('change-review');
        type('33');
        expect(screen.queryByTestId('change-review')).toBeNull();
        // and typing the old figure back does not bring the old table back
        type('32');
        expect(screen.queryByTestId('change-review')).toBeNull();
      });

      it('a save that has to work the months out again shows how far it is', async () => {
        let expired = false;
        let more = true;
        const { qc } = backend('admin', (method, path) => {
          if (path === PREVIEW) {
            if (!expired) return staged(false, 't');
            return staged(more, more ? null : 't2');
          }
          if (method === 'POST' && path === '/cost/tariff/versions') {
            expired = true;
            return json({ message: 'The figures must be calculated again.' }, 409);
          }
          return undefined;
        });
        wrap(qc, <TariffPage />);
        await screen.findByRole('button', { name: 'Save rates' });
        type('32');
        await click('Save rates');
        await click('Confirm and save');
        expect(await screen.findByText(/2 of 14 done/)).toBeInTheDocument();
        expect(screen.getByRole('alert')).toHaveTextContent('calculated again');
        expect(offPeak()).toHaveValue('32');
        more = false;
        expect(await screen.findByRole('button', { name: 'Confirm and save' })).toBeInTheDocument();
      });

      it('after the first rates the focus is on "Add new rates from a date"', async () => {
        const { qc } = backend('admin');
        wrap(qc, <TariffPage />);
        await firstRates();
        await waitFor(() =>
          expect(screen.getByRole('button', { name: 'Add new rates from a date' })).toHaveFocus(),
        );
      });

      /** The save must be calculated again, and `refusals` previews after it meet another administrator's save. */
      const overtaken = async (refusals: number) => {
        let saved = false;
        let asked = 0;
        const { qc } = backend('admin', (method, path) => {
          if (path === PREVIEW) {
            if (!saved) return staged(false, 't');
            asked += 1;
            return asked <= refusals
              ? json({ message: 'Someone else changed the rates.' }, 409)
              : staged(false, 't2');
          }
          if (method === 'POST' && path === '/cost/tariff/versions') {
            saved = true;
            return json({ message: 'The figures must be calculated again.' }, 409);
          }
          return undefined;
        });
        wrap(qc, <TariffPage />);
        await screen.findByRole('button', { name: 'Save rates' });
        type('32');
        await click('Save rates');
        await click('Confirm and save');
        expect(await screen.findByText('Someone else changed the rates.')).toBeInTheDocument();
        await new Promise((r) => setTimeout(r, 50));
        return () => asked;
      };

      it('saved by someone else during the recalculation: the months are asked for once more', async () => {
        const asked = await overtaken(1);
        expect(asked()).toBe(2);
        expect(screen.getByRole('button', { name: 'Confirm and save' })).toBeInTheDocument();
        expect(offPeak()).toHaveValue('32');
      });

      it('and only once more', async () => {
        const asked = await overtaken(5);
        expect(asked()).toBe(2);
        expect(screen.queryByRole('button', { name: 'Confirm and save' })).toBeNull();
      });

      it('leaving the page stops a staged preview', async () => {
        let asked = 0;
        const { qc } = backend('admin', (_m, path) => {
          if (path !== PREVIEW) return undefined;
          asked += 1;
          return staged(asked < 500, null);
        });
        const view = wrap(qc, <TariffPage />);
        await screen.findByRole('button', { name: 'Save rates' });
        type('32');
        await click('Save rates');
        await screen.findByText(/2 of 14 done/);
        view.unmount();
        const then = asked;
        await new Promise((r) => setTimeout(r, 60));
        expect(asked).toBeLessThanOrEqual(then + 1);
      });

      it('"Yes, delete" waits for the preview; Delete, Keep, Delete quickly stays waiting', async () => {
        let more = false;
        const { qc } = backend('admin', (_m, path, body) =>
          path === PREVIEW && more && (body as { action: string }).action === 'delete'
            ? staged(true, null)
            : undefined,
        );
        wrap(qc, <TariffPage />);
        await firstRates();
        await addVersion('2026-01-01', '40');
        more = true;
        await click('Delete version 2');
        const yes = () => screen.getByRole('button', { name: 'Yes, delete version 2' });
        expect(yes()).toBeDisabled();
        await click('Keep');
        await waitFor(() =>
          expect(screen.getByRole('button', { name: 'Delete version 2' })).toHaveFocus(),
        );
        await click('Delete version 2');
        await new Promise((r) => setTimeout(r, 30));
        expect(yes()).toBeDisabled();
        expect(screen.getByText(/Working out which months change/)).toBeInTheDocument();
        more = false;
        await waitFor(() => expect(yes()).toBeEnabled());
        expect(screen.getByTestId('change-review')).toHaveTextContent('Nothing is deleted yet');
      });

      it('Back returns the focus, and a year before 2000 is refused', async () => {
        const { qc } = backend('admin');
        wrap(qc, <TariffPage />);
        await screen.findByRole('button', { name: 'Save rates' });
        type('32');
        await click('Save rates');
        await click('Back');
        await waitFor(() =>
          expect(screen.getByRole('button', { name: 'Save rates' })).toHaveFocus(),
        );
        await click('Save rates');
        await click('Confirm and save');
        await click('Add new rates from a date');
        fireEvent.change(dateField(), { target: { value: '1999-01-01' } });
        expect(screen.getByText('Pick a date between 2000 and 2100.')).toBeInTheDocument();
      });

      it('a save refreshes the report cost too', async () => {
        const { qc } = backend('admin');
        qc.setQueryData(['report-cost', 'x'], {});
        wrap(qc, <TariffPage />);
        await firstRates();
        await waitFor(() =>
          expect(qc.getQueryState(['report-cost', 'x'])?.isInvalidated).toBe(true),
        );
      });
    });
  });
});
