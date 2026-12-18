import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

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

import { WiringField } from './WiringField';

const show = () =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <WiringField deviceId="d1" name="Meter One" />
    </QueryClientProvider>,
  );

beforeEach(() => {
  allowed = true;
  get.mockReset().mockResolvedValue({ deviceId: 'd1', wiring: null });
  put.mockReset().mockImplementation(async (_id: string, body: { wiring: number }) => ({
    deviceId: 'd1',
    wiring: body.wiring,
  }));
});

describe('WiringField (Setup > Hierarchy, meter node)', () => {
  it('defaults to 4-wire when nothing is set', async () => {
    show();
    const sel = await screen.findByRole('combobox', { name: /Wiring/ });
    await waitFor(() => expect((sel as HTMLSelectElement).disabled).toBe(false));
    expect((sel as HTMLSelectElement).value).toBe('4');
  });
  it('is not shown when the database cannot store the wiring (SQL Server)', async () => {
    get.mockResolvedValue({ deviceId: 'd1', wiring: null, wiringSupported: false });
    show();
    await waitFor(() => expect(get).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByRole('combobox')).toBeNull());
    expect(screen.queryByText('Wiring')).toBeNull();
  });
  it('shows 3-wire when it is set', async () => {
    get.mockResolvedValue({ deviceId: 'd1', wiring: 3 });
    show();
    await waitFor(() =>
      expect((screen.getByRole('combobox') as HTMLSelectElement).value).toBe('3'),
    );
  });
  it('saves at once through PUT /devices/:id/settings and says so', async () => {
    show();
    const sel = await screen.findByRole('combobox', { name: /Wiring/ });
    await waitFor(() => expect((sel as HTMLSelectElement).disabled).toBe(false));
    fireEvent.change(sel, { target: { value: '3' } });
    await waitFor(() => expect(put).toHaveBeenCalledWith('d1', { wiring: 3 }));
    expect(await screen.findByText('Wiring of Meter One saved: 3-wire.')).toBeTruthy();
    expect((screen.getByRole('combobox') as HTMLSelectElement).value).toBe('3');
  });
  it('a role without devices.settings.write sees it but cannot change it', async () => {
    allowed = false;
    show();
    const sel = await screen.findByRole('combobox', { name: /Wiring/ });
    expect((sel as HTMLSelectElement).disabled).toBe(true);
  });
  it('a failed save is shown as an alert', async () => {
    put.mockRejectedValue(new Error('boom'));
    show();
    const sel = await screen.findByRole('combobox', { name: /Wiring/ });
    await waitFor(() => expect((sel as HTMLSelectElement).disabled).toBe(false));
    fireEvent.change(sel, { target: { value: '3' } });
    expect(await screen.findByRole('alert')).toBeTruthy();
  });
});
