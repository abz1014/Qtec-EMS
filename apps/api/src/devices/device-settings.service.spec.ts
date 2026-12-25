import { BadRequestException, NotFoundException } from '@nestjs/common';
import { DeviceSettingsUpdateSchema } from '@qtech-ems/contracts';
import {
  changeEntries,
  DeviceSettingChanges,
  DeviceSettingRecord,
  DeviceSettingRepository,
} from '../app-db/device-setting.repositories';
import { MssqlDeviceSettingRepository } from '../app-db/mssql-device-setting.repositories';
import { DeviceSettingsService, toChanges, toDeviceSettings } from './device-settings.service';
import { DevicesService } from './devices.service';

class MemoryRepo extends DeviceSettingRepository {
  rows: DeviceSettingRecord[] = [];
  calls: DeviceSettingChanges[] = [];
  async list(deviceId: string) {
    return this.rows.filter((r) => r.deviceId === deviceId);
  }
  async apply(deviceId: string, changes: DeviceSettingChanges, actorId: string | null) {
    this.calls.push(changes);
    for (const [key, value] of changeEntries(changes)) {
      this.rows = this.rows.filter((r) => !(r.deviceId === deviceId && r.key === key));
      if (value !== null) {
        this.rows.push({
          deviceId,
          key,
          value,
          updatedBy: actorId,
          updatedAt: new Date(2026, 11, 4),
        });
      }
    }
    return this.list(deviceId);
  }
}

describe('DeviceSettingsService', () => {
  const devices = {
    get: jest.fn(async (id: string) => {
      if (id === 'nope') throw new NotFoundException();
      return { id };
    }),
  } as unknown as DevicesService;
  let repo: MemoryRepo;
  let service: DeviceSettingsService;
  beforeEach(() => {
    repo = new MemoryRepo();
    service = new DeviceSettingsService(devices, repo);
  });

  it('get is all-null for a device without rows and 404 for an unknown device', async () => {
    expect(await service.get('mtr-1')).toEqual({
      deviceId: 'mtr-1',
      ratedCurrentA: null,
      nominalVoltageV: null,
      ratedKva: null,
      wiring: null,
      maxKw: null,
      ctPrimaryA: null,
      lineVoltageV: null,
      effectiveMaxKw: 5000,
      maxKwSource: 'default',
      updatedAt: null,
      updatedBy: null,
    });
    await expect(service.get('nope')).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.update('nope', { ratedKva: 1 }, null)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('update sends only the given keys, maps DTO fields to stored keys and merges', async () => {
    const a = await service.update('mtr-1', { ratedCurrentA: 400, nominalVoltageV: 230 }, 'u1');
    expect(repo.calls[0]).toEqual({ rated_current_a: 400, nominal_voltage_v: 230 });
    expect(a).toMatchObject({
      ratedCurrentA: 400,
      nominalVoltageV: 230,
      ratedKva: null,
      updatedBy: 'u1',
    });
    const b = await service.update('mtr-1', { ratedCurrentA: null, ratedKva: 630 }, 'u2');
    expect(repo.calls[1]).toEqual({ rated_current_a: null, rated_kva: 630 });
    expect(b).toMatchObject({ ratedCurrentA: null, nominalVoltageV: 230, ratedKva: 630 });
    expect(b.updatedAt).toBe(new Date(2026, 11, 4).toISOString());
  });

  it('toDeviceSettings takes updatedAt/updatedBy from the newest row', () => {
    const rows: DeviceSettingRecord[] = [
      {
        deviceId: 'd',
        key: 'rated_kva',
        value: 5,
        updatedBy: 'old',
        updatedAt: new Date('2026-01-01T00:00:00Z'),
      },
      {
        deviceId: 'd',
        key: 'rated_current_a',
        value: 7,
        updatedBy: 'new',
        updatedAt: new Date('2026-02-01T00:00:00Z'),
      },
    ];
    expect(toDeviceSettings('d', rows)).toMatchObject({
      ratedKva: 5,
      ratedCurrentA: 7,
      updatedBy: 'new',
      updatedAt: '2026-02-01T00:00:00.000Z',
    });
  });

  it('wiring is stored as 3 or 4 and read back; a stored number that is neither reads as not set', async () => {
    const a = await service.update('mtr-1', { wiring: 3 }, 'u1');
    expect(repo.calls[0]).toEqual({ wiring: 3 });
    expect(a.wiring).toBe(3);
    const b = await service.update('mtr-1', { wiring: null }, 'u1');
    expect(b.wiring).toBeNull();
    const odd: DeviceSettingRecord[] = [
      { deviceId: 'd', key: 'wiring', value: 5, updatedBy: null, updatedAt: new Date(2026, 0, 1) },
    ];
    expect(toDeviceSettings('d', odd).wiring).toBeNull();
  });

  it('the response follows the limit: CT and voltage, then entered Max kW, then back on clear', async () => {
    const a = await service.update('mtr-1', { ctPrimaryA: 800, lineVoltageV: 400 }, 'u1');
    expect(repo.calls[0]).toEqual({ ct_primary_a: 800, line_voltage_v: 400 });
    expect(a.maxKw).toBeNull();
    expect(a.maxKwSource).toBe('derived');
    expect(Math.round(a.effectiveMaxKw)).toBe(554);
    const b = await service.update('mtr-1', { maxKw: 90 }, 'u1');
    expect(repo.calls[1]).toEqual({ max_kw: 90 });
    expect(b).toMatchObject({ maxKw: 90, effectiveMaxKw: 90, maxKwSource: 'entered' });
    const c = await service.update('mtr-1', { maxKw: null, ctPrimaryA: null }, 'u1');
    expect(c).toMatchObject({ maxKw: null, effectiveMaxKw: 5000, maxKwSource: 'default' });
  });

  it('the nominal voltage is never used for the limit', async () => {
    const r = await service.update('mtr-1', { ctPrimaryA: 800, nominalVoltageV: 400 }, 'u1');
    expect(r).toMatchObject({ effectiveMaxKw: 5000, maxKwSource: 'default' });
  });

  describe('SQL Server (no guard settings)', () => {
    class NoGuardRepo extends MemoryRepo {
      override readonly supportsGuardSettings = false;
    }
    let ms: NoGuardRepo;
    let svc: DeviceSettingsService;
    beforeEach(() => {
      ms = new NoGuardRepo();
      svc = new DeviceSettingsService(devices, ms);
    });

    it('the real SQL Server repository says it cannot store them', () => {
      expect(new MssqlDeviceSettingRepository({} as never).supportsGuardSettings).toBe(false);
    });

    it('a number for any of the three is a 400 and nothing is written', async () => {
      for (const body of [{ maxKw: 1 }, { ctPrimaryA: 1 }, { ratedKva: 5, lineVoltageV: 400 }]) {
        await expect(svc.update('mtr-1', body, 'u1')).rejects.toBeInstanceOf(BadRequestException);
      }
      expect(ms.calls).toEqual([]);
    });

    it('clearing is dropped, the other settings save, and the answer says not supported', async () => {
      const r = await svc.update('mtr-1', { ratedKva: 500, maxKw: null }, 'u1');
      expect(ms.calls).toEqual([{ rated_kva: 500 }]);
      expect(r).toMatchObject({ ratedKva: 500, guardSettingsSupported: false });
      expect(await service.get('mtr-1')).not.toHaveProperty('guardSettingsSupported');
    });
  });

  describe('SQL Server (no wiring key)', () => {
    class NoWiringRepo extends MemoryRepo {
      override readonly supportsWiring = false;
    }
    let ms: NoWiringRepo;
    let svc: DeviceSettingsService;
    beforeEach(() => {
      ms = new NoWiringRepo();
      svc = new DeviceSettingsService(devices, ms);
    });

    it('a wiring number is a clear 400 and nothing is written, also in a mixed update', async () => {
      await expect(svc.update('mtr-1', { wiring: 3 }, 'u1')).rejects.toBeInstanceOf(
        BadRequestException,
      );
      await expect(svc.update('mtr-1', { ratedKva: 500, wiring: 4 }, 'u1')).rejects.toThrow(
        /not available on SQL Server/,
      );
      expect(ms.calls).toEqual([]);
    });
    it('clearing wiring is ignored, so the other settings in the body still save', async () => {
      const r = await svc.update('mtr-1', { ratedKva: 500, wiring: null }, 'u1');
      expect(ms.calls).toEqual([{ rated_kva: 500 }]);
      expect(r.ratedKva).toBe(500);
      const only = await svc.update('mtr-1', { wiring: null }, 'u1');
      expect(ms.calls).toHaveLength(1);
      expect(only.ratedKva).toBe(500);
    });
    it('ratedKva alone works, and every answer says the wiring is not supported', async () => {
      const r = await svc.update('mtr-1', { ratedKva: 250 }, 'u1');
      expect(r).toMatchObject({ ratedKva: 250, wiringSupported: false });
      expect(await svc.get('mtr-1')).toMatchObject({ wiringSupported: false });
    });
    it('PostgreSQL answers never carry the flag', async () => {
      expect(await service.get('mtr-1')).not.toHaveProperty('wiringSupported');
    });
  });

  it('toChanges drops undefined fields; changeEntries rejects non-positive values', () => {
    const parsed = DeviceSettingsUpdateSchema.parse({ ratedKva: null });
    expect(toChanges(parsed)).toEqual({ rated_kva: null });
    expect(() => changeEntries({ rated_kva: 0 })).toThrow(TypeError);
    expect(() => changeEntries({ rated_kva: Number.NaN })).toThrow(TypeError);
  });
});
