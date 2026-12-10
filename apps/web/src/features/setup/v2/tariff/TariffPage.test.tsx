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
  it('shows the Not set state with an empty tariff', async () => {
    const { qc } = backend('engineer');
    wrap(qc, <TariffPage />);
    expect(await screen.findByText('Not set', { selector: '.k2-state' })).toBeInTheDocument();
    expect(screen.getByText(/Set tariff rates in/)).toBeInTheDocument();
    expect(screen.getByText(/to see last month/)).toBeInTheDocument();
    expect(off(screen.getByRole('button', { name: 'Save tariff' }))).toBe(true);
  });

  it('engineer sets TOU rates, saves them and sees last month cost', async () => {
    const { qc, calls } = backend('engineer');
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
    fireEvent.click(screen.getByRole('button', { name: 'Save tariff' }));
    expect(await screen.findByText('Tariff saved.')).toBeInTheDocument();
    const put = calls.find((c) => c.method === 'PUT')!;
    expect(put.path).toBe('/cost/tariff');
    expect(put.body).toMatchObject({
      peakWindows: [{ startHour: 18, endHour: 22 }],
      peakRatePerKwh: 41,
      offPeakRatePerKwh: 32,
      mdiRatePerKw: null,
    });
    expect(await screen.findByTestId('cost-preview')).toHaveTextContent('Cost for last month');
    expect(screen.getByText('Configured')).toBeInTheDocument();
  });

  it('rejects overlapping windows and blocks save', async () => {
    const { qc, calls } = backend('engineer');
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
    expect(off(screen.getByRole('button', { name: 'Save tariff' }))).toBe(true);
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
  });

  it('shows a rate error inline', async () => {
    const { qc } = backend('engineer');
    wrap(qc, <TariffPage />);
    fireEvent.change(await screen.findByLabelText('MDI charge (PKR per kW)'), {
      target: { value: '-5' },
    });
    expect(screen.getByText('Enter a number, 0 or more')).toBeInTheDocument();
  });

  it('shows a form message when the stored tariff is not valid', async () => {
    const bad = {
      schemaVersion: 1,
      currency: 'PKR',
      peakWindows: [
        { startHour: 18, endHour: 22 },
        { startHour: 20, endHour: 23 },
      ],
      peakRatePerKwh: 41,
      offPeakRatePerKwh: 32,
      mdiRatePerKw: null,
      fixedChargePerMonth: null,
    };
    const { qc } = backend('engineer', (method, path) =>
      method === 'GET' && path === '/cost/tariff'
        ? new Response(JSON.stringify(bad), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        : undefined,
    );
    wrap(qc, <TariffPage />);
    expect(await screen.findByTestId('form-problem')).toHaveTextContent(
      /not valid, so Save is off/,
    );
    expect(off(screen.getByRole('button', { name: 'Save tariff' }))).toBe(true);
  });

  it.each(['operator', 'viewer'] as const)('%s sees the tariff read-only', async (role) => {
    const { qc, calls } = backend(role);
    wrap(qc, <TariffPage />);
    const off32 = await screen.findByLabelText('Off-peak rate (PKR per kWh)');
    expect(off32).toHaveAttribute('readonly');
    expect(screen.getByText(/You can read the tariff but not change it/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add peak window' })).toBeDisabled();
    expect(off(screen.getByRole('button', { name: 'Save tariff' }))).toBe(true);
    await waitFor(() => expect(calls.some((c) => c.path === '/cost/tariff')).toBe(true));
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
  });
});
