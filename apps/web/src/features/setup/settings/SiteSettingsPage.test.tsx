import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backend, wrap } from '../testBackend';
import { SiteSettingsPage } from './SiteSettingsPage';

beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

const off = (el: HTMLElement) =>
  el.getAttribute('aria-disabled') === 'true' || (el as HTMLButtonElement).disabled;

describe('SiteSettingsPage', () => {
  it('engineer edits MDI and emission factor and saves them', async () => {
    const { qc, calls } = backend('engineer');
    wrap(qc, <SiteSettingsPage />);
    const mdi = await screen.findByLabelText('Contract maximum demand (kW)');
    expect(mdi).toHaveValue('750');
    expect(off(screen.getByRole('button', { name: 'Save settings' }))).toBe(true);
    fireEvent.change(mdi, { target: { value: '2000' } });
    fireEvent.change(screen.getByLabelText('Emission factor (kg CO2 per kWh)'), {
      target: { value: '0.5' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(await screen.findByText('Settings saved.')).toBeInTheDocument();
    const put = calls.find((c) => c.method === 'PUT')!;
    expect(put.path).toBe('/settings/site/site1');
    expect(put.body).toEqual({ contractMdiKw: 2000, emissionFactorKgPerKwh: 0.5 });
  });

  it('engineer changes the demand interval and method (F-2)', async () => {
    const { qc, calls } = backend('engineer');
    wrap(qc, <SiteSettingsPage />);
    const interval = await screen.findByLabelText('Demand interval');
    expect(interval).toHaveValue('30');
    expect(screen.getByLabelText('Demand method')).toHaveValue('fixed');
    fireEvent.change(interval, { target: { value: '15' } });
    fireEvent.change(screen.getByLabelText('Demand method'), { target: { value: 'sliding' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(await screen.findByText('Settings saved.')).toBeInTheDocument();
    expect(calls.find((c) => c.method === 'PUT')!.body).toMatchObject({
      demandIntervalMin: 15,
      demandMethod: 'sliding',
    });
  });

  it('blank clears a value; nonsense is rejected inline', async () => {
    const { qc, calls } = backend('engineer');
    wrap(qc, <SiteSettingsPage />);
    const mdi = await screen.findByLabelText('Contract maximum demand (kW)');
    fireEvent.change(mdi, { target: { value: 'abc' } });
    expect(screen.getByText('Enter a number above 0, or leave blank')).toBeInTheDocument();
    expect(off(screen.getByRole('button', { name: 'Save settings' }))).toBe(true);
    fireEvent.change(mdi, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true));
    expect(calls.find((c) => c.method === 'PUT')!.body).toMatchObject({ contractMdiKw: null });
  });

  it.each(['operator', 'viewer'] as const)(
    '%s reads the values and sees why they cannot edit',
    async (role) => {
      const { qc, calls } = backend(role);
      wrap(qc, <SiteSettingsPage />);
      const mdi = await screen.findByLabelText('Contract maximum demand (kW)');
      expect(mdi).toHaveValue('750');
      expect(mdi).toHaveAttribute('readonly');
      expect(screen.getByLabelText('Demand interval')).toBeDisabled();
      expect(screen.getByLabelText('Demand method')).toBeDisabled();
      expect(screen.getAllByText('Engineers can change this').length).toBeGreaterThan(0);
      expect(off(screen.getByRole('button', { name: 'Save settings' }))).toBe(true);
      fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
      expect(calls.some((c) => c.method === 'PUT')).toBe(false);
    },
  );
});
