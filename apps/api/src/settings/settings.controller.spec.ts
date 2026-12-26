import { ForbiddenException } from '@nestjs/common';
import type { Role } from '@qtech-ems/contracts';
import { SettingsController } from './settings.controller';

describe('PUT site settings: who may change what', () => {
  const make = (auth: 'on' | 'off', stored: Record<string, number | null> = {}) => {
    const record = jest.fn();
    const updateSite = jest.fn(async () => ({ siteId: 's1' }));
    const getSite = jest.fn(async () => ({ siteId: 's1', ...stored }));
    const controller = new SettingsController(
      { updateSite, getSite } as never,
      { record } as never,
      { auth } as never,
    );
    const put = (role: Role, body: unknown) =>
      controller.put('s1', body, { user: { role } } as never);
    return { put, updateSite, record };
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

  it('the audit entry holds the old and the new values', async () => {
    const { put, record } = make('on', { contractMdiKw: 600, pfAlarmMin: null });
    await put('admin', { contractMdiKw: 700, pfAlarmMin: 0.95 });
    expect(record.mock.calls[0]![1].detail).toEqual({
      contractMdiKw: 700,
      pfAlarmMin: 0.95,
      previous: { contractMdiKw: 600, pfAlarmMin: null },
    });
  });

  it('the audit entry names the tolerance the save replaced, not what an earlier read saw', async () => {
    // the read before the save still saw 3; the save only passes if 2 is what was stored
    const { put, record } = make('on', { energyGuardTolerance: 3 });
    await put('admin', { energyGuardTolerance: 4, energyGuardToleranceWas: 2 });
    expect(record.mock.calls[0]![1].detail).toEqual({
      energyGuardTolerance: 4,
      previous: { energyGuardTolerance: 2 },
    });
  });

  it.each([
    [
      {},
      { mdiWarnPct: 95 },
      'The maximum demand warning (95 %) must be lower than the maximum demand alarm (90 %, the default).',
    ],
    [
      { mdiAlarmPct: 90 },
      { mdiWarnPct: 95 },
      'The maximum demand warning (95 %) must be lower than the maximum demand alarm (90 %).',
    ],
    [
      { mdiWarnPct: 80 },
      { mdiAlarmPct: 80 },
      'The maximum demand warning (80 %) must be lower than the maximum demand alarm (80 %).',
    ],
    [
      {},
      { voltageWarnPct: 12, voltageAlarmPct: 10 },
      'The voltage warning (12 %) must be lower than the voltage alarm (10 %).',
    ],
    [
      {},
      { pfWarnMin: 0.88 },
      'The power factor warning (0.88) must be higher than the power factor alarm (0.9, the default).',
    ],
  ])('refuses a warning that is not milder than its alarm (%j, %j)', async (stored, body, text) => {
    const { put, updateSite } = make('on', stored);
    await expect(put('admin', body)).rejects.toThrow(text);
    expect(updateSite).not.toHaveBeenCalled();
  });

  it('a tighter alarm without an entered warning, and an old pair left alone, are saved', async () => {
    const { put, updateSite } = make('on', { pfWarnMin: 0.8 });
    await put('admin', { mdiAlarmPct: 80 });
    await put('admin', { contractMdiKw: 5, pfWarnMin: 0.8 });
    expect(updateSite).toHaveBeenCalledTimes(2);
  });
});
