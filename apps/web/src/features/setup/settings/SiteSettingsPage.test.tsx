import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backend, wrap } from '../testBackend';
import { SiteSettingsPage } from './SiteSettingsPage';

beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

const off = (el: HTMLElement) =>
  el.getAttribute('aria-disabled') === 'true' || (el as HTMLButtonElement).disabled;

describe('SiteSettingsPage', () => {
  it('admin edits MDI and emission factor and saves them', async () => {
    const { qc, calls } = backend('admin');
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
    const { qc, calls } = backend('admin');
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

  it('marks an empty limit as a default, saves a number, and clearing returns to the default', async () => {
    const { qc, calls } = backend('admin');
    wrap(qc, <SiteSettingsPage />);
    const pf = await screen.findByLabelText('Power factor alarm: lowest allowed, lagging');
    expect(screen.getByRole('heading', { name: 'Limits and targets' })).toBeInTheDocument();
    expect(pf).toHaveValue('');
    expect(screen.getByText('Using 0.9 (default, not set for this site).')).toBeInTheDocument();
    fireEvent.change(pf, { target: { value: '0.4' } });
    expect(screen.getByText('Must be at least 0.5')).toBeInTheDocument();
    fireEvent.change(pf, { target: { value: '0.95' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(await screen.findByText('Settings saved.')).toBeInTheDocument();
    expect(screen.queryByText('Using 0.9 (default, not set for this site).')).toBeNull();
    fireEvent.change(pf, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() => expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(2));
    expect(calls.filter((c) => c.method === 'PUT').map((c) => c.body)).toEqual([
      { pfAlarmMin: 0.95 },
      { pfAlarmMin: null },
    ]);
  });

  it.each([
    ['Demand warning', '95', 'maximum demand warning (95 %) must be lower'],
    ['Power factor warning', '0.88', 'power factor warning (0.88) must be higher'],
  ])('refuses a %s that is not milder than its alarm', async (label, value, text) => {
    const { qc, calls } = backend('admin');
    wrap(qc, <SiteSettingsPage />);
    const box = await screen.findByLabelText(new RegExp(`^${label}`));
    fireEvent.change(box, { target: { value } });
    expect(screen.getByText(new RegExp(text.replace(/[().]/g, '\\$&')))).toBeInTheDocument();
    expect(off(screen.getByRole('button', { name: 'Save settings' }))).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
  });

  it('says which warning is not active, and still lets the alarm be saved', async () => {
    const { qc, calls } = backend('admin');
    wrap(qc, <SiteSettingsPage />);
    const alarm = await screen.findByLabelText('Voltage alarm: deviation from nominal (%)');
    expect(screen.queryByText(/warning is active/)).toBeNull();
    fireEvent.change(alarm, { target: { value: '5' } });
    const line =
      'No voltage warning is active: the warning (6 %, the default) is not lower than the alarm (5 %).';
    expect(screen.getByText(line)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Power factor alarm: lowest allowed, lagging'), {
      target: { value: '0.95' },
    });
    expect(screen.getByText(/No power factor warning .* not higher than/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(await screen.findByText('Settings saved.')).toBeInTheDocument();
    expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({
      voltageAlarmPct: 5,
      pfAlarmMin: 0.95,
    });
    expect(screen.getByText(line)).toBeInTheDocument();
  });

  it('shows the pair message under the box that was changed, the alarm box too', async () => {
    const { qc } = backend('admin');
    wrap(qc, <SiteSettingsPage />);
    const warn = await screen.findByLabelText(/^Voltage warning/);
    const alarm = screen.getByLabelText('Voltage alarm: deviation from nominal (%)');
    fireEvent.change(warn, { target: { value: '7' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(await screen.findByText('Settings saved.')).toBeInTheDocument();
    fireEvent.change(alarm, { target: { value: '5' } });
    expect(alarm).toHaveAccessibleDescription(/warning \(7 %\) must be lower/);
    expect(warn).not.toHaveAccessibleDescription(/must be lower/);
    // the refused pair is not also called inactive
    expect(screen.queryByText(/No voltage warning is active/)).toBeNull();
  });

  it('names the frequency warning and says which values raise nothing yet', async () => {
    const { qc } = backend('admin');
    wrap(qc, <SiteSettingsPage />);
    expect(
      await screen.findByLabelText('Frequency warning: deviation from nominal (Hz)'),
    ).toHaveAccessibleDescription(/lower than the alarm value/);
    expect(screen.getByLabelText(/^Power factor warning/)).toHaveAccessibleDescription(
      /higher than the alarm value/,
    );
    expect(screen.getByLabelText(/^Voltage unbalance alarm level/)).toHaveAccessibleDescription(
      /No alarm is raised from this value yet/,
    );
    expect(screen.getByText(/demand gauge on Site Now/)).toBeInTheDocument();
  });

  it('the mock refuses a warning that is not milder, like the server', async () => {
    const { qc } = backend('admin');
    wrap(qc, <SiteSettingsPage />);
    await screen.findByLabelText('Demand interval');
    const res = await fetch('/api/v1/settings/site/site1', {
      method: 'PUT',
      body: JSON.stringify({ voltageWarnPct: 12 }),
    });
    expect(res.status).toBe(400);
  });

  it('admin changes the energy guard tolerance within its bounds', async () => {
    const { qc, calls } = backend('admin');
    wrap(qc, <SiteSettingsPage />);
    const tol = await screen.findByLabelText('Bad reading guard tolerance (times Max kW)');
    expect(
      screen.getByText(/Using 1.5 times Max kW \(default, not set for this site\)/),
    ).toBeInTheDocument();
    fireEvent.change(tol, { target: { value: '0.5' } });
    expect(screen.getByText('Must be at least 1')).toBeInTheDocument();
    fireEvent.change(tol, { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(await screen.findByText('Settings saved.')).toBeInTheDocument();
    expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({
      energyGuardTolerance: 2,
      energyGuardToleranceWas: null,
    });
  });

  it('refuses a tolerance made from a value another admin has changed meanwhile', async () => {
    const { qc } = backend('admin');
    wrap(qc, <SiteSettingsPage />);
    const tol = await screen.findByLabelText('Bad reading guard tolerance (times Max kW)');
    await fetch('/api/v1/settings/site/site1', {
      method: 'PUT',
      body: JSON.stringify({ energyGuardTolerance: 3, energyGuardToleranceWas: null }),
    });
    fireEvent.change(tol, { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Someone else changed the tolerance. Nothing was saved.',
    );
    expect(tol).toHaveValue('2');
  });

  it('says it may or may not have been saved when no answer comes back', async () => {
    const { qc } = backend('admin');
    wrap(qc, <SiteSettingsPage />);
    const tol = await screen.findByLabelText('Bad reading guard tolerance (times Max kW)');
    fireEvent.change(tol, { target: { value: '2' } });
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('network')));
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The database did not answer. Your change may or may not have been saved. Reload the page and check before you try again.',
    );
  });

  it.each(['engineer', 'operator', 'viewer'] as const)(
    '%s reads the values and sees why they cannot edit',
    async (role) => {
      const { qc, calls } = backend(role);
      wrap(qc, <SiteSettingsPage />);
      const mdi = await screen.findByLabelText('Contract maximum demand (kW)');
      expect(mdi).toHaveValue('750');
      expect(mdi).toHaveAttribute('readonly');
      // the demand calculation is not a limit: an engineer still changes it
      const demandOff = role !== 'engineer';
      for (const name of ['Demand interval', 'Demand method']) {
        const select = screen.getByLabelText(name);
        if (demandOff) expect(select).toBeDisabled();
        else expect(select).toBeEnabled();
      }
      expect(screen.getAllByText(/Only administrators can change this/).length).toBeGreaterThan(0);
      expect(off(screen.getByRole('button', { name: 'Save settings' }))).toBe(true);
      fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
      expect(calls.some((c) => c.method === 'PUT')).toBe(false);
    },
  );
});
