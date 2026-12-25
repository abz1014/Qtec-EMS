import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyDeviceSettings, withKwLimit } from '@qtech-ems/contracts';

let allowed = true;
vi.mock('@/app/auth', () => ({
  useDisabledReason: () => (allowed ? null : 'Engineers and admins only.'),
}));
const get = vi.fn();
const put = vi.fn();
const site = vi.fn();
vi.mock('@/shared/site', () => ({ useActiveSite: () => ({ siteId: 'site1' }) }));
vi.mock('@/shared/api/client', async (orig) => ({
  ...(await orig<typeof import('@/shared/api/client')>()),
  api: {
    deviceSettings: (...a: unknown[]) => get(...a),
    putDeviceSettings: (...a: unknown[]) => put(...a),
    siteSettings: (...a: unknown[]) => site(...a),
  },
}));

import { ApiError } from '@/shared/api/client';
import { MaxKwFields } from './MaxKwFields';

type Guard = { maxKw: number | null; ctPrimaryA: number | null; lineVoltageV: number | null };
const settings = (g: Partial<Guard> = {}) => ({
  ...emptyDeviceSettings('d1'),
  ...withKwLimit({ maxKw: null, ctPrimaryA: null, lineVoltageV: null, ...g }),
});

const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
const show = (qc = client()) =>
  render(
    <QueryClientProvider client={qc}>
      <MaxKwFields deviceId="d1" name="Meter One" />
    </QueryClientProvider>,
  );

const box = (name: RegExp) => screen.getByRole('textbox', { name }) as HTMLInputElement;
const maxKw = () => box(/^Max kW$/);
const ct = () => box(/CT primary/);
const volts = () => box(/Line voltage/);
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save Max kW settings' }));
const loaded = () => screen.findByRole('textbox', { name: /^Max kW$/ });

beforeEach(() => {
  allowed = true;
  get.mockReset().mockResolvedValue(settings());
  site.mockReset().mockResolvedValue({ energyGuardTolerance: null });
  put.mockReset().mockImplementation(async (_id: string, body: Partial<Guard>) => settings(body));
});

describe('MaxKwFields (Setup > Hierarchy, meter node)', () => {
  it('shows the badge, the default limit and the help text when nothing is set', async () => {
    show();
    await loaded();
    expect(screen.getByText('Max kW not set')).toBeTruthy();
    expect(screen.getByText(/5,000 kW \(the default; enter both/)).toBeTruthy();
    expect(
      screen.getByText(
        'The most this meter could ever carry, not its normal load. The same number is used for kvar and kVA counters.',
      ),
    ).toBeTruthy();
    expect(
      await screen.findByText(
        'Max kW used by the bad-reading check: 5,000 kW (the default; enter both CT primary and line voltage to calculate it). An energy jump is held for review only when it means more power than this number times the site tolerance (1.5, the default).',
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(
        'A change to Max kW, CT primary or line voltage counts only from the moment it is saved. Readings already held stay held until an engineer or admin reviews them.',
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: /as Max kW/ })).toBeNull();
  });

  it('shows the tolerance the site has, and names no number while it cannot be read', async () => {
    site.mockResolvedValue({ energyGuardTolerance: 2 });
    const first = show();
    expect(await screen.findByText(/times the site tolerance \(2\)\./)).toBeTruthy();
    first.unmount();
    site.mockRejectedValue(new Error('down'));
    show();
    await loaded();
    expect(
      screen.getByText(/times the site tolerance \(set on Limits and targets\)\./),
    ).toBeTruthy();
  });

  it.each([
    [{ maxKw: 90 }, '90 kW (the entered Max kW)'],
    [{ ctPrimaryA: 800, lineVoltageV: 400 }, '554.3 kW (from CT primary and line voltage)'],
    [{ ctPrimaryA: 800 }, '5,000 kW (the default; enter both CT primary and line voltage'],
    [{ lineVoltageV: 400 }, '5,000 kW (the default; enter both CT primary and line voltage'],
    [{ maxKw: 0.02 }, '0.02 kW (the entered Max kW)'],
    [{ ctPrimaryA: 0.01, lineVoltageV: 1 }, '0.1 kW (from CT primary and line voltage)'],
  ])('the limit line says the value and where it comes from: %o', async (g, text) => {
    get.mockResolvedValue(settings(g));
    show();
    await loaded();
    expect(screen.getByText(/Max kW used by the bad-reading check/).textContent).toContain(text);
  });

  it('has no badge when Max kW is entered', async () => {
    get.mockResolvedValue(settings({ maxKw: 90 }));
    show();
    await loaded();
    expect(screen.queryByText('Max kW not set')).toBeNull();
    expect(maxKw().value).toBe('90');
  });

  it.each([
    ['large', 800, 554.3, '554.3'],
    ['small', 5, 3.5, '3.5'],
  ])(
    'a %s meter (%i A at 400 V): saves the value rounded up, and only on a click',
    async (_size, ctA, value, shown) => {
      get.mockResolvedValue(settings({ ctPrimaryA: ctA, lineVoltageV: 400 }));
      put.mockImplementation(async (_id: string, body: Partial<Guard>) =>
        settings({ ctPrimaryA: ctA, lineVoltageV: 400, ...body }),
      );
      show();
      const use = await screen.findByRole('button', { name: `Use ${shown} kW as Max kW` });
      expect(screen.getByText('Max kW not set')).toBeTruthy();
      expect(maxKw().value).toBe('');
      save();
      expect(put).not.toHaveBeenCalled();
      expect(value).toBeGreaterThanOrEqual((Math.sqrt(3) * 400 * ctA) / 1000);
      fireEvent.click(use);
      await waitFor(() => expect(put).toHaveBeenCalledWith('d1', { maxKw: value }));
      expect(put).toHaveBeenCalledTimes(1);
      // box, message, button and focus after the save
      await screen.findByText('Max kW settings of Meter One saved.');
      expect(maxKw().value).toBe(shown);
      expect(screen.queryByRole('button', { name: /as Max kW/ })).toBeNull();
      await waitFor(() => expect(document.activeElement).toBe(maxKw()));
    },
  );

  it('typing the suggested value removes the button after saving', async () => {
    get.mockResolvedValue(settings({ ctPrimaryA: 800, lineVoltageV: 400 }));
    put.mockResolvedValue(settings({ maxKw: 554.3, ctPrimaryA: 800, lineVoltageV: 400 }));
    show();
    await loaded();
    fireEvent.change(maxKw(), { target: { value: '554.3' } });
    save();
    await screen.findByText('Max kW settings of Meter One saved.');
    expect(screen.queryByRole('button', { name: /as Max kW/ })).toBeNull();
  });

  it('after a save the box shows the saved value, not what was typed', async () => {
    show();
    await loaded();
    fireEvent.change(ct(), { target: { value: '0800.0' } });
    save();
    await screen.findByText('Max kW settings of Meter One saved.');
    expect(ct().value).toBe('800');
  });

  it('an old typing error goes when "Use" saves a valid value', async () => {
    get.mockResolvedValue(settings({ ctPrimaryA: 800, lineVoltageV: 400 }));
    put.mockResolvedValue(settings({ maxKw: 554.3, ctPrimaryA: 800, lineVoltageV: 400 }));
    show();
    await loaded();
    fireEvent.change(maxKw(), { target: { value: 'abc' } });
    save();
    expect(await screen.findByRole('alert')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Use 554.3 kW as Max kW' }));
    await screen.findByText('Max kW settings of Meter One saved.');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(maxKw().value).toBe('554.3');
  });

  it('no button for a value above the upper bound (3,000 A at 33 kV)', async () => {
    get.mockResolvedValue(settings({ ctPrimaryA: 3000, lineVoltageV: 33000 }));
    show();
    await loaded();
    expect(screen.queryByRole('button', { name: /as Max kW/ })).toBeNull();
  });

  it('saving CT and voltage does not save the suggestion with them', async () => {
    show();
    await loaded();
    fireEvent.change(ct(), { target: { value: '800' } });
    fireEvent.change(volts(), { target: { value: '400' } });
    save();
    await waitFor(() =>
      expect(put).toHaveBeenCalledWith('d1', { ctPrimaryA: 800, lineVoltageV: 400 }),
    );
    await screen.findByRole('button', { name: 'Use 554.3 kW as Max kW' });
    expect(put).toHaveBeenCalledTimes(1);
    expect(maxKw().value).toBe('');
  });

  it('an emptied box clears the value', async () => {
    get.mockResolvedValue(settings({ maxKw: 90 }));
    show();
    await loaded();
    fireEvent.change(maxKw(), { target: { value: '' } });
    save();
    await waitFor(() => expect(put).toHaveBeenCalledWith('d1', { maxKw: null }));
  });

  it.each(['abc', '0', '-5', '1e3', '1,000', '100001'])(
    'a typing error or out-of-bounds value (%s) is shown and nothing is saved',
    async (text) => {
      show();
      await loaded();
      fireEvent.change(maxKw(), { target: { value: text } });
      save();
      expect((await screen.findByRole('alert')).textContent).toMatch(/up to 100,000/);
      expect(put).not.toHaveBeenCalled();
    },
  );

  const lowText = /less than half of what CT primary and line voltage allow \(554\.3 kW\)/;

  it.each([
    [277, true],
    [278, false],
  ])('a saved Max kW of %i kW against 554 kW from CT and voltage: warned %s', async (v, warned) => {
    get.mockResolvedValue(settings({ maxKw: v, ctPrimaryA: 800, lineVoltageV: 400 }));
    show();
    await loaded();
    expect(screen.queryByText(lowText) !== null).toBe(warned);
  });

  it('warns while a low value is typed, and still saves it', async () => {
    get.mockResolvedValue(settings({ ctPrimaryA: 800, lineVoltageV: 400 }));
    show();
    await loaded();
    expect(screen.queryByText(lowText)).toBeNull();
    fireEvent.change(maxKw(), { target: { value: '90' } });
    expect(screen.getByText(lowText)).toBeTruthy();
    save();
    await waitFor(() => expect(put).toHaveBeenCalledWith('d1', { maxKw: 90 }));
  });

  it('no low-value warning without both CT and voltage', async () => {
    get.mockResolvedValue(settings({ maxKw: 1, ctPrimaryA: 800 }));
    show();
    await loaded();
    expect(screen.queryByText(/less than half/)).toBeNull();
  });

  it('the warning uses the typed CT and voltage when they are valid, else the saved ones', async () => {
    get.mockResolvedValue(settings({ maxKw: 90 }));
    show();
    await loaded();
    expect(screen.queryByText(/less than half/)).toBeNull();
    fireEvent.change(ct(), { target: { value: '800' } });
    fireEvent.change(volts(), { target: { value: '400' } });
    expect(screen.getByText(lowText).getAttribute('role')).toBe('status');
    fireEvent.change(ct(), { target: { value: 'abc' } });
    expect(screen.queryByText(/less than half/)).toBeNull();
  });

  it('"saved" goes when a box changes, and "Not saved yet" shows only while a value differs', async () => {
    put.mockResolvedValue(settings({ maxKw: 90 }));
    show();
    await loaded();
    expect(screen.queryByText('Not saved yet')).toBeNull();
    fireEvent.change(maxKw(), { target: { value: '90' } });
    expect(screen.getByText('Not saved yet')).toBeTruthy();
    save();
    await screen.findByText('Max kW settings of Meter One saved.');
    fireEvent.change(maxKw(), { target: { value: '91' } });
    expect(screen.queryByText('Max kW settings of Meter One saved.')).toBeNull();
    expect(screen.getByText('Not saved yet')).toBeTruthy();
    fireEvent.change(maxKw(), { target: { value: '90.0' } });
    expect(screen.queryByText('Not saved yet')).toBeNull();
    fireEvent.blur(maxKw());
    expect(maxKw().value).toBe('90');
  });

  /** A save that answers only when the test says so. */
  const heldSave = () => {
    let answer: (v: unknown) => void = () => {};
    put.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    return (g: Partial<Guard>) => answer(settings(g));
  };
  const saveButton = () =>
    screen.getByRole('button', { name: 'Save Max kW settings' }) as HTMLButtonElement;

  it('keeps a value typed while the save is running, and does not say saved', async () => {
    const answer = heldSave();
    show();
    await loaded();
    fireEvent.change(maxKw(), { target: { value: '600' } });
    save();
    await waitFor(() => expect(saveButton().disabled).toBe(true));
    fireEvent.change(maxKw(), { target: { value: '700' } });
    answer({ maxKw: 600 });
    await waitFor(() => expect(saveButton().disabled).toBe(false));
    expect(maxKw().value).toBe('700');
    expect(screen.getByText('Not saved yet')).toBeTruthy();
    expect(screen.queryByText('Max kW settings of Meter One saved.')).toBeNull();
  });

  it('keeps the old value typed back and left during a save', async () => {
    get.mockResolvedValue(settings({ maxKw: 90 }));
    const answer = heldSave();
    show();
    await loaded();
    fireEvent.change(maxKw(), { target: { value: '600' } });
    save();
    await waitFor(() => expect(saveButton().disabled).toBe(true));
    fireEvent.change(maxKw(), { target: { value: '90' } });
    fireEvent.blur(maxKw());
    answer({ maxKw: 600 });
    await waitFor(() => expect(saveButton().disabled).toBe(false));
    expect(maxKw().value).toBe('90');
    expect(screen.getByText('Not saved yet')).toBeTruthy();
  });

  it('"Use ... kW" with an unsaved CT does not say saved', async () => {
    get.mockResolvedValue(settings({ ctPrimaryA: 800, lineVoltageV: 400 }));
    put.mockResolvedValue(settings({ maxKw: 554.3, ctPrimaryA: 800, lineVoltageV: 400 }));
    show();
    await loaded();
    fireEvent.change(ct(), { target: { value: '1000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Use 554.3 kW as Max kW' }));
    await waitFor(() => expect(maxKw().value).toBe('554.3'));
    expect(ct().value).toBe('1000');
    expect(screen.getByText('Not saved yet')).toBeTruthy();
    expect(screen.queryByText('Max kW settings of Meter One saved.')).toBeNull();
  });

  it('sends only the values that changed', async () => {
    get.mockResolvedValue(settings({ maxKw: 90, ctPrimaryA: 800, lineVoltageV: 400 }));
    show();
    await loaded();
    fireEvent.change(maxKw(), { target: { value: '90.0' } });
    fireEvent.change(ct(), { target: { value: '1000' } });
    save();
    await waitFor(() => expect(put).toHaveBeenCalledWith('d1', { ctPrimaryA: 1000 }));
    expect(put).toHaveBeenCalledTimes(1);
  });

  it('accepts a value exactly on the upper bound', async () => {
    show();
    await loaded();
    fireEvent.change(maxKw(), { target: { value: '100000' } });
    save();
    await waitFor(() => expect(put).toHaveBeenCalledWith('d1', { maxKw: 100000 }));
  });

  it('a read-only form sends nothing, even when it is submitted', async () => {
    allowed = false;
    show();
    await loaded();
    fireEvent.change(maxKw(), { target: { value: '90' } });
    fireEvent.submit(screen.getByRole('form', { name: 'Max kW of Meter One' }));
    expect(put).not.toHaveBeenCalled();
  });

  it('a role without devices.settings.write sees the values but cannot edit or save', async () => {
    allowed = false;
    get.mockResolvedValue(settings({ ctPrimaryA: 800, lineVoltageV: 400 }));
    show();
    await loaded();
    expect(maxKw().readOnly).toBe(true);
    expect(ct().value).toBe('800');
    const b = screen.getByRole('button', { name: 'Save Max kW settings' }) as HTMLButtonElement;
    fireEvent.click(b);
    expect(screen.queryByRole('button', { name: /as Max kW/ })).toBeNull();
    expect(put).not.toHaveBeenCalled();
  });

  it('is not shown when the database cannot store these settings (SQL Server)', async () => {
    // the answer is there from the first render, so an empty result is not just "still loading"
    const seeded = (extra: object) => {
      const qc = client();
      qc.setQueryData(['device-settings', 'd1'], { ...settings(), ...extra });
      return qc;
    };
    const shown = show(seeded({}));
    expect(maxKw()).toBeTruthy();
    shown.unmount();
    get.mockResolvedValue({ ...settings(), guardSettingsSupported: false });
    const { container } = show(seeded({ guardSettingsSupported: false }));
    expect(container.firstChild).toBeNull();
  });

  it('a failed save is shown as an alert and keeps what was typed', async () => {
    put.mockRejectedValue(new Error('boom'));
    show();
    await loaded();
    fireEvent.change(maxKw(), { target: { value: '90' } });
    save();
    expect((await screen.findByRole('alert')).textContent).toBe(
      'The server did not answer, so we do not know if this was done. Reload the page and check before you try again.',
    );
    expect(maxKw().value).toBe('90');
    expect(put).toHaveBeenCalledTimes(1);
  });

  it('a refused save says not saved, with the reason', async () => {
    put.mockRejectedValue(new ApiError(400, null, 'maxKw is too large'));
    show();
    await loaded();
    fireEvent.change(maxKw(), { target: { value: '90' } });
    save();
    expect((await screen.findByRole('alert')).textContent).toBe('Not saved: maxKw is too large');
  });

  it('a lost answer never stands under "Not saved yet"; the next edit brings it back', async () => {
    put.mockRejectedValue(new ApiError(502, null, 'HTTP 502'));
    show();
    await loaded();
    fireEvent.change(maxKw(), { target: { value: '90' } });
    save();
    expect((await screen.findByRole('alert')).textContent).toContain('we do not know');
    expect(screen.queryByText('Not saved yet')).toBeNull();
    fireEvent.change(maxKw(), { target: { value: '91' } });
    expect(screen.getByText('Not saved yet')).toBeTruthy();
  });
});
