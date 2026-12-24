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
vi.mock('@/shared/api/client', async (orig) => ({
  ...(await orig<typeof import('@/shared/api/client')>()),
  api: {
    deviceSettings: (...a: unknown[]) => get(...a),
    putDeviceSettings: (...a: unknown[]) => put(...a),
  },
}));

import { MaxKwFields } from './MaxKwFields';

type Guard = { maxKw: number | null; ctPrimaryA: number | null; lineVoltageV: number | null };
const settings = (g: Partial<Guard> = {}) => ({
  ...emptyDeviceSettings('d1'),
  ...withKwLimit({ maxKw: null, ctPrimaryA: null, lineVoltageV: null, ...g }),
});

const show = () =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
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
  put.mockReset().mockImplementation(async (_id: string, body: Partial<Guard>) => settings(body));
});

describe('MaxKwFields (Setup > Hierarchy, meter node)', () => {
  it('shows the badge, the default limit and the help text when nothing is set', async () => {
    show();
    await loaded();
    expect(screen.getByText('Max kW not set')).toBeTruthy();
    expect(screen.getByText(/5,000 kW \(the default, nothing entered\)/)).toBeTruthy();
    expect(
      screen.getByText('A changed Max kW counts only from the moment it is saved.'),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: /as Max kW/ })).toBeNull();
  });

  it('has no badge when Max kW is entered', async () => {
    get.mockResolvedValue(settings({ maxKw: 90 }));
    show();
    await loaded();
    expect(screen.queryByText('Max kW not set')).toBeNull();
    expect(maxKw().value).toBe('90');
  });

  it.each([
    ['large', 800, (Math.sqrt(3) * 400 * 800) / 1000, '554.3'],
    ['small', 5, (Math.sqrt(3) * 400 * 5) / 1000, '3.5'],
  ])(
    'a %s meter (%i A at 400 V): saves the derived value unrounded, and only on a click',
    async (_size, ctA, exact, shown) => {
      get.mockResolvedValue(settings({ ctPrimaryA: ctA, lineVoltageV: 400 }));
      show();
      const use = await screen.findByRole('button', { name: `Use ${shown} kW as Max kW` });
      expect(screen.getByText('Max kW not set')).toBeTruthy();
      expect(maxKw().value).toBe('');
      save();
      expect(put).not.toHaveBeenCalled();
      fireEvent.click(use);
      await waitFor(() => expect(put).toHaveBeenCalledWith('d1', { maxKw: exact }));
      expect(put).toHaveBeenCalledTimes(1);
    },
  );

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
    get.mockResolvedValue({ ...settings(), guardSettingsSupported: false });
    const { container } = show();
    await waitFor(() => expect(get).toHaveBeenCalled());
    await waitFor(() => expect(container.firstChild).toBeNull());
  });

  it('a failed save is shown as an alert and keeps what was typed', async () => {
    put.mockRejectedValue(new Error('boom'));
    show();
    await loaded();
    fireEvent.change(maxKw(), { target: { value: '90' } });
    save();
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(maxKw().value).toBe('90');
  });
});
