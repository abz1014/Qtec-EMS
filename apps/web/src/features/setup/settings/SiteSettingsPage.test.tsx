import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { onlineManager } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useActiveSite } from '@/shared/site';
import { backend, wrap } from '../testBackend';
import { SiteSettingsPage } from './SiteSettingsPage';

beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

const off = (el: HTMLElement) =>
  el.getAttribute('aria-disabled') === 'true' || (el as HTMLButtonElement).disabled;

/** A database with no utility connections (SQL Server): the contract MDI is still typed here. */
const noConnections = (_method: string, path: string) =>
  path.startsWith('/billing/')
    ? new Response(JSON.stringify({ message: 'Not available on SQL Server' }), { status: 409 })
    : undefined;

describe('SiteSettingsPage', () => {
  it('with one utility connection shows the sanctioned load, read only, and links to it', async () => {
    const { qc, calls } = backend('admin');
    wrap(qc, <SiteSettingsPage />);
    const link = await screen.findByRole('link', { name: 'Utility connection (bill)' });
    expect(link).toHaveAttribute('href', '/setup/utility-connection');
    const mdi = screen.getByLabelText('Contract maximum demand (kW)');
    expect(mdi).toHaveValue('750');
    expect(mdi).toHaveAttribute('readonly');
    fireEvent.change(screen.getByLabelText('Emission factor (kg CO2 per kWh)'), {
      target: { value: '0.5' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(await screen.findByText('Settings saved.')).toBeInTheDocument();
    expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({ emissionFactorKgPerKwh: 0.5 });
  });

  it('a save whose answer was lost does not say it failed', async () => {
    const { qc } = backend('admin', (method) =>
      method === 'PUT' ? new Response('<html>', { status: 502 }) : undefined,
    );
    wrap(qc, <SiteSettingsPage />);
    fireEvent.change(await screen.findByLabelText('Emission factor (kg CO2 per kWh)'), {
      target: { value: '0.5' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(
      await screen.findByText(
        'The database did not answer. Your change may or may not have been saved. Reload the page and check before you try again.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText('HTTP 502')).toBeNull();
  });

  it('admin edits MDI and emission factor and saves them', async () => {
    const { qc, calls } = backend('admin', noConnections);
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
    const { qc, calls } = backend('admin', noConnections);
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
      'The tolerance was changed after you opened this page, perhaps by your own earlier save. This save was not stored.',
    );
    expect(tol).toHaveValue('3');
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

  const TOLERANCE = 'Bad reading guard tolerance (times Max kW)';
  /** What a reload in the background brings. */
  const reload = (qc: ReturnType<typeof backend>['qc'], patch: object) =>
    act(async () => {
      qc.setQueryData(['site-settings', 'site1'], (old: object) => ({ ...old, ...patch }));
      // the query tells the page a tick later
      await new Promise((done) => setTimeout(done, 20));
    });

  it('an untouched tolerance box follows a reload, and nothing counts as changed', async () => {
    const { qc } = backend('admin');
    wrap(qc, <SiteSettingsPage />);
    const tol = await screen.findByLabelText(TOLERANCE);
    await reload(qc, { energyGuardTolerance: 3 });
    await waitFor(() => expect(tol).toHaveValue('3'));
    expect(off(screen.getByRole('button', { name: 'Save settings' }))).toBe(true);
  });

  it('a typed tolerance stays through a reload and is sent as changed from what was opened', async () => {
    const { qc, calls } = backend('admin');
    wrap(qc, <SiteSettingsPage />);
    const tol = await screen.findByLabelText(TOLERANCE);
    fireEvent.change(tol, { target: { value: '2' } });
    await reload(qc, { energyGuardTolerance: 3 });
    expect(tol).toHaveValue('2');
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true));
    expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({
      energyGuardTolerance: 2,
      energyGuardToleranceWas: null,
    });
  });

  it('after a save the next change is sent from the saved value', async () => {
    const { qc, calls } = backend('admin');
    wrap(qc, <SiteSettingsPage />);
    const tol = await screen.findByLabelText(TOLERANCE);
    fireEvent.change(tol, { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(await screen.findByText('Settings saved.')).toBeInTheDocument();
    fireEvent.change(tol, { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() => expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(2));
    expect(calls.filter((c) => c.method === 'PUT')[1]!.body).toEqual({
      energyGuardTolerance: 3,
      energyGuardToleranceWas: 2,
    });
  });

  it('keeps what is typed in the tolerance box while a save runs', async () => {
    const { qc, calls } = backend('admin');
    wrap(qc, <SiteSettingsPage />);
    const tol = await screen.findByLabelText(TOLERANCE);
    fireEvent.change(tol, { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    // before the answer is back
    fireEvent.change(tol, { target: { value: '4' } });
    expect(await screen.findByText('Settings saved.')).toBeInTheDocument();
    expect(tol).toHaveValue('4');
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() => expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(2));
    expect(calls.filter((c) => c.method === 'PUT')[1]!.body).toEqual({
      energyGuardTolerance: 4,
      energyGuardToleranceWas: 2,
    });
  });

  const EMISSION = 'Emission factor (kg CO2 per kWh)';
  const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
  const puts = (calls: ReturnType<typeof backend>['calls']) =>
    calls.filter((c) => c.method === 'PUT').map((c) => c.body);

  it('sends only what the person changed, never what another admin saved meanwhile', async () => {
    const { qc, calls } = backend('admin');
    wrap(qc, <SiteSettingsPage />);
    const emission = await screen.findByLabelText(EMISSION);
    fireEvent.change(screen.getByLabelText(TOLERANCE), { target: { value: '2' } });
    await reload(qc, {
      emissionFactorKgPerKwh: 0.55,
      demandIntervalMin: 15,
      demandMethod: 'sliding',
    });
    // the untouched boxes show what is stored now
    expect(emission).toHaveValue('0.55');
    expect(screen.getByLabelText('Demand interval')).toHaveValue('15');
    expect(screen.getByLabelText('Demand method')).toHaveValue('sliding');
    save();
    expect(await screen.findByText('Settings saved.')).toBeInTheDocument();
    expect(puts(calls)).toEqual([{ energyGuardTolerance: 2, energyGuardToleranceWas: null }]);
  });

  it('keeps and sends what was typed or chosen, through a reload of the same settings', async () => {
    const { qc, calls } = backend('admin');
    wrap(qc, <SiteSettingsPage />);
    const emission = await screen.findByLabelText(EMISSION);
    fireEvent.change(emission, { target: { value: '0.62' } });
    fireEvent.change(screen.getByLabelText('Demand method'), { target: { value: 'sliding' } });
    await reload(qc, { emissionFactorKgPerKwh: 0.55, demandIntervalMin: 15 });
    expect(emission).toHaveValue('0.62');
    expect(screen.getByLabelText('Demand method')).toHaveValue('sliding');
    save();
    expect(await screen.findByText('Settings saved.')).toBeInTheDocument();
    expect(puts(calls)).toEqual([{ emissionFactorKgPerKwh: 0.62, demandMethod: 'sliding' }]);
  });

  it('keeps what is typed in any box while a save runs', async () => {
    const { qc, calls } = backend('admin');
    wrap(qc, <SiteSettingsPage />);
    const emission = await screen.findByLabelText(EMISSION);
    fireEvent.change(emission, { target: { value: '0.5' } });
    save();
    // back to the old number before the answer is in
    fireEvent.change(emission, { target: { value: '0.45' } });
    expect(await screen.findByText('Settings saved.')).toBeInTheDocument();
    expect(emission).toHaveValue('0.45');
    save();
    await waitFor(() => expect(puts(calls)).toHaveLength(2));
    expect(puts(calls)[1]).toEqual({ emissionFactorKgPerKwh: 0.45 });
  });

  it('a value typed back and then reloaded away can be entered again', async () => {
    const { qc, calls } = backend('admin');
    wrap(qc, <SiteSettingsPage />);
    const emission = await screen.findByLabelText(EMISSION);
    fireEvent.change(emission, { target: { value: '0.5' } });
    fireEvent.change(emission, { target: { value: '0.45' } });
    await reload(qc, { emissionFactorKgPerKwh: 0.55 });
    expect(emission).toHaveValue('0.55');
    fireEvent.change(emission, { target: { value: '0.45' } });
    expect(emission).toHaveValue('0.45');
    save();
    await waitFor(() => expect(puts(calls)).toHaveLength(1));
    expect(puts(calls)[0]).toEqual({ emissionFactorKgPerKwh: 0.45 });
  });

  it('the tolerance is sent as changed from the value the person last saw', async () => {
    const { qc, calls } = backend('admin');
    wrap(qc, <SiteSettingsPage />);
    const tol = await screen.findByLabelText(TOLERANCE);
    fireEvent.change(tol, { target: { value: '2' } });
    fireEvent.change(tol, { target: { value: '' } });
    await reload(qc, { energyGuardTolerance: 3 });
    expect(tol).toHaveValue('3');
    fireEvent.change(tol, { target: { value: '2' } });
    save();
    await waitFor(() => expect(puts(calls)).toHaveLength(1));
    expect(puts(calls)[0]).toEqual({ energyGuardTolerance: 2, energyGuardToleranceWas: 3 });
  });

  it('a choice made back and then reloaded away can be chosen again', async () => {
    const { qc, calls } = backend('admin');
    wrap(qc, <SiteSettingsPage />);
    const interval = await screen.findByLabelText('Demand interval');
    fireEvent.change(interval, { target: { value: '15' } });
    fireEvent.change(interval, { target: { value: '30' } });
    await reload(qc, { demandIntervalMin: 15 });
    expect(interval).toHaveValue('15');
    fireEvent.change(interval, { target: { value: '30' } });
    expect(interval).toHaveValue('30');
    save();
    await waitFor(() => expect(puts(calls)).toHaveLength(1));
    expect(puts(calls)[0]).toEqual({ demandIntervalMin: 30 });
  });

  it('typing through the old value goes on working when a reload lands in between', async () => {
    const { qc, calls } = backend('admin');
    wrap(qc, <SiteSettingsPage />);
    const emission = await screen.findByLabelText(EMISSION);
    const type = (value: string) => fireEvent.change(emission, { target: { value } });
    type('0.4');
    await reload(qc, { emissionFactorKgPerKwh: 0.55 });
    // 0.45 was stored when the typing began; it is only a step on the way to 0.451
    type('0.45');
    expect(emission).toHaveValue('0.45');
    type('0.451');
    save();
    await waitFor(() => expect(puts(calls)).toHaveLength(1));
    expect(puts(calls)[0]).toEqual({ emissionFactorKgPerKwh: 0.451 });
  });

  it('sends a number typed after a reload, when it differs from what is stored now', async () => {
    const { qc, calls } = backend('admin');
    wrap(qc, <SiteSettingsPage />);
    const emission = await screen.findByLabelText(EMISSION);
    // 0.45 was stored when the typing began; 0.55 is stored by the time it is typed again
    fireEvent.change(emission, { target: { value: '0.4' } });
    await reload(qc, { emissionFactorKgPerKwh: 0.55 });
    fireEvent.change(emission, { target: { value: '0.45' } });
    expect(off(screen.getByRole('button', { name: 'Save settings' }))).toBe(false);
    save();
    await waitFor(() => expect(puts(calls)).toEqual([{ emissionFactorKgPerKwh: 0.45 }]));
  });

  it('sends a choice made after a reload, when it differs from what is stored now', async () => {
    const { qc, calls } = backend('admin');
    wrap(qc, <SiteSettingsPage />);
    const interval = await screen.findByLabelText('Demand interval');
    fireEvent.change(interval, { target: { value: '15' } });
    fireEvent.change(screen.getByLabelText('Demand method'), { target: { value: 'sliding' } });
    await reload(qc, { demandIntervalMin: 15, demandMethod: 'sliding' });
    fireEvent.change(interval, { target: { value: '30' } });
    fireEvent.change(screen.getByLabelText('Demand method'), { target: { value: 'fixed' } });
    save();
    await waitFor(() =>
      expect(puts(calls)).toEqual([{ demandIntervalMin: 30, demandMethod: 'fixed' }]),
    );
  });

  it('the value the tolerance was changed from does not move with a reload', async () => {
    const { qc, calls } = backend('admin');
    wrap(qc, <SiteSettingsPage />);
    const tol = await screen.findByLabelText(TOLERANCE);
    fireEvent.change(tol, { target: { value: '2' } });
    await reload(qc, { energyGuardTolerance: 3 });
    fireEvent.change(tol, { target: { value: '2.5' } });
    save();
    await waitFor(() =>
      expect(puts(calls)).toEqual([{ energyGuardTolerance: 2.5, energyGuardToleranceWas: null }]),
    );
  });

  it('keeps a choice made while a save runs', async () => {
    const { qc, calls } = backend('admin');
    wrap(qc, <SiteSettingsPage />);
    const method = await screen.findByLabelText('Demand method');
    fireEvent.change(method, { target: { value: 'sliding' } });
    save();
    // back to the old choice before the answer is in
    fireEvent.change(method, { target: { value: 'fixed' } });
    expect(await screen.findByText('Settings saved.')).toBeInTheDocument();
    expect(method).toHaveValue('fixed');
    save();
    await waitFor(() => expect(puts(calls)).toHaveLength(2));
    expect(puts(calls)[1]).toEqual({ demandMethod: 'fixed' });
  });

  /** The server for every call, except what `answer` takes over. */
  const serve = (
    answer: (
      method: string,
      url: string,
      pass: () => Promise<Response>,
    ) => Promise<Response> | null,
  ) => {
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
      const pass = () => real(input, init);
      return answer(init?.method ?? 'GET', String(input), pass) ?? pass();
    });
  };
  const type = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });

  it('a tolerance typed through the value another admin saved is still refused', async () => {
    const { qc, calls } = backend('admin');
    wrap(qc, <SiteSettingsPage />);
    await screen.findByLabelText(TOLERANCE);
    await reload(qc, { energyGuardTolerance: 1.5 });
    type(TOLERANCE, '');
    await reload(qc, { energyGuardTolerance: 2 });
    type(TOLERANCE, '2');
    type(TOLERANCE, '2.5');
    save();
    await waitFor(() =>
      expect(puts(calls)).toEqual([{ energyGuardTolerance: 2.5, energyGuardToleranceWas: 1.5 }]),
    );
  });

  it('a number written another way is not written back over a newer one', async () => {
    const { qc, calls } = backend('admin');
    wrap(qc, <SiteSettingsPage />);
    await screen.findByLabelText(EMISSION);
    type(EMISSION, '0.450');
    await reload(qc, { emissionFactorKgPerKwh: 0.55 });
    expect(screen.getByLabelText(EMISSION)).toHaveValue('0.55');
    type(TOLERANCE, '2');
    save();
    await waitFor(() =>
      expect(puts(calls)).toEqual([{ energyGuardTolerance: 2, energyGuardToleranceWas: null }]),
    );
  });

  it.each([
    ['after the answer was lost', false],
    ['while the save was still running', true],
  ])(
    'a stored change whose answer was lost, read again %s, is not written back',
    async (_name, during) => {
      const { qc, calls } = backend('admin');
      wrap(qc, <SiteSettingsPage />);
      await screen.findByLabelText(EMISSION);
      let lose = () => {};
      let lost = false;
      serve((method, _url, pass) => {
        if (method !== 'PUT' || lost) return null;
        lost = true;
        // stored, but the answer does not arrive
        return pass().then(
          () => new Promise((_r, reject) => (lose = () => reject(new TypeError('network')))),
        );
      });
      type(EMISSION, '0.55');
      save();
      await waitFor(() => expect(puts(calls)).toHaveLength(1));
      if (during) await reload(qc, { emissionFactorKgPerKwh: 0.55 });
      await act(async () => lose());
      expect(await screen.findByRole('alert')).toHaveTextContent('may or may not');
      if (!during) await reload(qc, { emissionFactorKgPerKwh: 0.55 });
      // another admin saves after that read
      await reload(qc, { emissionFactorKgPerKwh: 0.7 });
      expect(screen.getByLabelText(EMISSION)).toHaveValue('0.7');
      type(TOLERANCE, '2');
      save();
      await waitFor(() => expect(puts(calls)).toHaveLength(2));
      expect(puts(calls)[1]).toEqual({ energyGuardTolerance: 2, energyGuardToleranceWas: null });
    },
  );

  it('an older read that arrives after the save does not bring the old number back', async () => {
    const { qc } = backend('admin');
    wrap(qc, <SiteSettingsPage />);
    await screen.findByLabelText(EMISSION);
    let release = () => {};
    let held = false;
    serve((method, url, pass) => {
      if (method !== 'GET' || !url.includes('/settings/site/') || held) return null;
      held = true;
      const old = pass();
      return new Promise((resolve) => (release = () => resolve(old)));
    });
    act(() => void qc.invalidateQueries({ queryKey: ['site-settings', 'site1'] }));
    await waitFor(() => expect(held).toBe(true));
    type(EMISSION, '0.5');
    save();
    expect(await screen.findByText('Settings saved.')).toBeInTheDocument();
    await act(async () => {
      release();
      await new Promise((done) => setTimeout(done, 20));
    });
    expect(screen.getByLabelText(EMISSION)).toHaveValue('0.5');
  });

  it('two presses in the same instant send one save', async () => {
    const { qc, calls } = backend('admin');
    wrap(qc, <SiteSettingsPage />);
    await screen.findByLabelText(EMISSION);
    type(EMISSION, '0.5');
    const form = screen.getByRole('button', { name: 'Save settings' }).closest('form')!;
    // inside one act: the page is not drawn again between the two
    act(() => {
      fireEvent.submit(form);
      fireEvent.submit(form);
    });
    expect(await screen.findByText('Settings saved.')).toBeInTheDocument();
    expect(puts(calls)).toHaveLength(1);
  });

  it('keeps an interval chosen while a save runs', async () => {
    const { qc, calls } = backend('admin');
    wrap(qc, <SiteSettingsPage />);
    const interval = await screen.findByLabelText('Demand interval');
    type('Demand interval', '15');
    save();
    type('Demand interval', '30');
    expect(await screen.findByText('Settings saved.')).toBeInTheDocument();
    expect(interval).toHaveValue('30');
    save();
    await waitFor(() => expect(puts(calls)).toHaveLength(2));
    expect(puts(calls)[1]).toEqual({ demandIntervalMin: 30 });
  });

  it('a value put back while a save fails is no change', async () => {
    const { qc } = backend('admin');
    wrap(qc, <SiteSettingsPage />);
    await screen.findByLabelText(EMISSION);
    serve((method) => (method === 'PUT' ? Promise.reject(new TypeError('network')) : null));
    type(EMISSION, '0.5');
    save();
    type(EMISSION, '0.45');
    expect(await screen.findByRole('alert')).toHaveTextContent('may or may not');
    expect(off(screen.getByRole('button', { name: 'Save settings' }))).toBe(true);
  });

  it('the stored number typed after a reload is no change, and is not written back later', async () => {
    const { qc, calls } = backend('admin');
    wrap(qc, <SiteSettingsPage />);
    await screen.findByLabelText(EMISSION);
    type(EMISSION, '0.4');
    await reload(qc, { emissionFactorKgPerKwh: 0.55 });
    type(EMISSION, '0.55');
    expect(off(screen.getByRole('button', { name: 'Save settings' }))).toBe(true);
    await reload(qc, { emissionFactorKgPerKwh: 0.7 });
    expect(screen.getByLabelText(EMISSION)).toHaveValue('0.7');
    type(TOLERANCE, '2');
    save();
    await waitFor(() =>
      expect(puts(calls)).toEqual([{ energyGuardTolerance: 2, energyGuardToleranceWas: null }]),
    );
  });

  /** A types 0.4, B saves 0.55, A's page reads it, A types the first number back on purpose. */
  const typedBackOnPurpose = async () => {
    const { qc } = backend('admin');
    wrap(qc, <SiteSettingsPage />);
    await screen.findByLabelText(EMISSION);
    type(EMISSION, '0.4');
    await reload(qc, { emissionFactorKgPerKwh: 0.55 });
    type(EMISSION, '0.45');
    return qc;
  };

  it('a number typed back on purpose stays through a read of another setting', async () => {
    const qc = await typedBackOnPurpose();
    await reload(qc, { demandIntervalMin: 15 });
    expect(screen.getByLabelText(EMISSION)).toHaveValue('0.45');
  });

  it('a number typed back on purpose stays when the save fails', async () => {
    await typedBackOnPurpose();
    serve((method) =>
      method === 'PUT' ? Promise.resolve(new Response('{}', { status: 503 })) : null,
    );
    save();
    expect(await screen.findByRole('alert')).toHaveTextContent('may or may not');
    expect(screen.getByLabelText(EMISSION)).toHaveValue('0.45');
  });

  it('a read never ends what was done in the tolerance box', async () => {
    const { qc } = backend('admin');
    wrap(qc, <SiteSettingsPage />);
    await screen.findByLabelText(TOLERANCE);
    type(TOLERANCE, '3');
    await reload(qc, { energyGuardTolerance: 2 });
    type(TOLERANCE, '');
    await reload(qc, { energyGuardTolerance: 3 });
    expect(screen.getByLabelText(TOLERANCE)).toHaveValue('');
  });

  const REFUSED =
    'The tolerance was changed after you opened this page, perhaps by your own earlier save. This save was not stored. Stored now: 3, and the box shows it. Type your tolerance again if you still want to change it.';
  /** A types 2 in the tolerance box while another admin has stored 3; the page has not read it. */
  const refused = async (also?: string) => {
    const { qc, calls } = backend('admin');
    wrap(qc, <SiteSettingsPage />);
    await screen.findByLabelText(TOLERANCE);
    await fetch('/api/v1/settings/site/site1', {
      method: 'PUT',
      body: JSON.stringify({ energyGuardTolerance: 3, energyGuardToleranceWas: null }),
    });
    calls.length = 0;
    type(TOLERANCE, '2');
    if (also) type(EMISSION, also);
    const form = screen.getByRole('button', { name: 'Save settings' }).closest('form')!;
    // Enter twice before the page is drawn again
    act(() => {
      fireEvent.submit(form);
      fireEvent.submit(form);
    });
    expect(await screen.findByRole('alert')).toHaveTextContent(REFUSED);
    return { calls, form, qc };
  };
  /** Enter held down: the form is submitted again and again. */
  const held = async (form: HTMLFormElement) => {
    for (let n = 0; n < 5; n++)
      await act(async () => {
        fireEvent.submit(form);
        await new Promise((done) => setTimeout(done, 20));
      });
  };

  it('after a refused tolerance, Enter again stores nothing: the box shows the stored value', async () => {
    const { calls, form } = await refused();
    expect(screen.getByLabelText(TOLERANCE)).toHaveValue('3');
    expect(screen.getByRole('alert')).toHaveFocus();
    await held(form);
    expect(puts(calls)).toHaveLength(1);
    expect(screen.getByRole('alert')).toHaveTextContent(REFUSED);
    expect(off(screen.getByRole('button', { name: 'Save settings' }))).toBe(true);
  });

  it('after a refused tolerance, the next save stores the other box and says the tolerance was left', async () => {
    const { calls, form } = await refused('0.5');
    expect(screen.getByLabelText(TOLERANCE)).toHaveValue('3');
    expect(screen.getByLabelText(EMISSION)).toHaveValue('0.5');
    await held(form);
    expect(puts(calls).slice(1)).toEqual([{ emissionFactorKgPerKwh: 0.5 }]);
    expect(
      screen.getByText('Settings saved. The tolerance was not changed; 3 is stored.'),
    ).toBeInTheDocument();
  });

  it('after a refused tolerance, typing it again sends it from the value that was told', async () => {
    const { calls } = await refused();
    type(TOLERANCE, '2');
    save();
    expect(await screen.findByText('Settings saved.')).toBeInTheDocument();
    expect(puts(calls)[1]).toEqual({ energyGuardTolerance: 2, energyGuardToleranceWas: 3 });
  });

  it('the values after a refusal are read even when the browser says it is offline', async () => {
    const { qc, calls } = backend('admin');
    wrap(qc, <SiteSettingsPage />);
    await screen.findByLabelText(TOLERANCE);
    await fetch('/api/v1/settings/site/site1', {
      method: 'PUT',
      body: JSON.stringify({ energyGuardTolerance: 3, energyGuardToleranceWas: null }),
    });
    calls.length = 0;
    serve((method, _url, pass) => {
      if (method !== 'PUT') return null;
      return pass().then((res) => {
        onlineManager.setOnline(false);
        return res;
      });
    });
    type(TOLERANCE, '2');
    save();
    try {
      expect(await screen.findByRole('alert')).toHaveTextContent(REFUSED);
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it('another refusal keeps its own words and what was typed in the tolerance box', async () => {
    const words = 'The contract maximum demand is the sanctioned load, which has dated values.';
    const { qc } = backend('admin', (method) =>
      method === 'PUT'
        ? new Response(JSON.stringify({ statusCode: 409, message: words }), { status: 409 })
        : undefined,
    );
    wrap(qc, <SiteSettingsPage />);
    await screen.findByLabelText(TOLERANCE);
    type(TOLERANCE, '2');
    save();
    expect(await screen.findByRole('alert')).toHaveTextContent(words);
    expect(screen.getByRole('alert')).not.toHaveTextContent('tolerance');
    expect(screen.getByRole('alert')).not.toHaveTextContent('Stored now');
    expect(screen.getByLabelText(TOLERANCE)).toHaveValue('2');
  });

  it.each(['succeeds', 'loses its answer'])(
    'a read while a save runs is applied to the other boxes when the save %s',
    async (how) => {
      const { qc, calls } = backend('admin');
      wrap(qc, <SiteSettingsPage />);
      await screen.findByLabelText(EMISSION);
      // the stored number, written another way: not a change
      type(EMISSION, '0.450');
      let finish = () => {};
      let first = true;
      serve((method, _url, pass) => {
        if (method !== 'PUT' || !first) return null;
        first = false;
        const answer = pass();
        return new Promise((resolve, reject) => {
          finish = () => (how === 'succeeds' ? resolve(answer) : reject(new TypeError('network')));
        });
      });
      type(TOLERANCE, '2');
      save();
      await waitFor(() => expect(puts(calls)).toHaveLength(1));
      await reload(qc, { emissionFactorKgPerKwh: 0.55 });
      await act(async () => {
        finish();
        await new Promise((done) => setTimeout(done, 20));
      });
      await waitFor(() => expect(screen.getByLabelText(EMISSION)).not.toHaveValue('0.450'));
    },
  );

  it('forgets what was typed when the site is switched', async () => {
    const answer = (body: unknown) => new Response(JSON.stringify(body));
    const { qc, calls } = backend('admin', (method, path) => {
      if (path === '/sites')
        return answer([
          { id: 'site1', name: 'Plant one' },
          { id: 'site2', name: 'Plant two' },
        ]);
      if (method === 'GET' && path === '/settings/site/site2')
        return answer({ siteId: 'site2', emissionFactorKgPerKwh: 0.7 });
      return undefined;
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
        <SiteSettingsPage />
      </>,
    );
    await screen.findByLabelText(EMISSION);
    // read both once, so that the switch below does not pass through "loading"
    fireEvent.click(screen.getByRole('button', { name: 'go site2' }));
    await waitFor(() => expect(screen.getByLabelText(EMISSION)).toHaveValue('0.7'));
    fireEvent.click(screen.getByRole('button', { name: 'go site1' }));
    await waitFor(() => expect(screen.getByLabelText(EMISSION)).toHaveValue('0.45'));
    fireEvent.change(screen.getByLabelText(EMISSION), { target: { value: '0.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'go site2' }));
    await waitFor(() => expect(screen.getByLabelText(EMISSION)).toHaveValue('0.7'));
    expect(off(screen.getByRole('button', { name: 'Save settings' }))).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'go site1' }));
    await waitFor(() => expect(screen.getByLabelText(EMISSION)).toHaveValue('0.45'));
    expect(off(screen.getByRole('button', { name: 'Save settings' }))).toBe(true);
    expect(puts(calls)).toEqual([]);
  });

  it('offers no tolerance where there is no guard (SQL Server)', async () => {
    const { qc } = backend('admin');
    wrap(qc, <SiteSettingsPage />);
    await screen.findByLabelText(TOLERANCE);
    await reload(qc, { energyGuardSupported: false });
    await waitFor(() => expect(screen.queryByLabelText(TOLERANCE)).toBeNull());
    expect(screen.getByLabelText('Emission factor (kg CO2 per kWh)')).toBeInTheDocument();
  });

  it('a 500 does not say that nothing was saved', async () => {
    const { qc } = backend('admin', (method) =>
      method === 'PUT'
        ? new Response('{"statusCode":500,"message":"Internal server error"}', { status: 500 })
        : undefined,
    );
    wrap(qc, <SiteSettingsPage />);
    fireEvent.change(await screen.findByLabelText(TOLERANCE), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Your change may or may not have been saved.',
    );
  });

  it('a save with no network says it was probably not sent', async () => {
    const { qc } = backend('admin');
    wrap(qc, <SiteSettingsPage />);
    fireEvent.change(await screen.findByLabelText(TOLERANCE), { target: { value: '2' } });
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'No network connection, so this was probably not sent. Check it when the connection is back, before you try again.',
    );
    vi.restoreAllMocks();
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
