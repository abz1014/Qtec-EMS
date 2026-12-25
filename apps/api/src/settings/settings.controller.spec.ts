import { ForbiddenException } from '@nestjs/common';
import type { Role } from '@qtech-ems/contracts';
import { SettingsController } from './settings.controller';

describe('PUT site settings: who may change what', () => {
  const make = (auth: 'on' | 'off') => {
    const updateSite = jest.fn(async () => ({ siteId: 's1' }));
    const controller = new SettingsController(
      { updateSite } as never,
      { record: jest.fn() } as never,
      { auth } as never,
    );
    const put = (role: Role, body: unknown) =>
      controller.put('s1', body, { user: { role } } as never);
    return { put, updateSite };
  };

  it('an engineer changes the demand interval and method, but no limit', async () => {
    const { put, updateSite } = make('on');
    await put('engineer', { demandIntervalMin: 15, demandMethod: 'sliding' });
    expect(updateSite).toHaveBeenCalledTimes(1);
    for (const body of [{ contractMdiKw: 5 }, { pfAlarmMin: 0.95, demandIntervalMin: 15 }])
      await expect(put('engineer', body)).rejects.toThrow(ForbiddenException);
    expect(updateSite).toHaveBeenCalledTimes(1);
  });

  it('an admin changes both; AUTH=off checks no role', async () => {
    const on = make('on');
    await on.put('admin', { contractMdiKw: 5, demandIntervalMin: 15 });
    const off = make('off');
    await off.put('engineer', { contractMdiKw: 5 });
    expect(on.updateSite).toHaveBeenCalledTimes(1);
    expect(off.updateSite).toHaveBeenCalledTimes(1);
  });
});
