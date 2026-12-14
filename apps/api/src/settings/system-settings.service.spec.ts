import { BadRequestException, Logger } from '@nestjs/common';
import { SYSTEM_SETTING_DEFAULTS } from '@qtech-ems/contracts';
import type {
  SystemSettingRecord,
  SystemSettingRepository,
} from '../app-db/system-setting.repositories';
import type { AuditService } from '../auth/audit.service';
import { SYSTEM_SETTING_CACHE_MS, SystemSettingsService } from './system-settings.service';

function setup() {
  const rows = new Map<string, unknown>();
  const gets: string[] = [];
  const repo = {
    get: async (key: string): Promise<SystemSettingRecord | undefined> => {
      gets.push(key);
      return rows.has(key)
        ? { key, value: rows.get(key), updatedBy: null, updatedAt: new Date() }
        : undefined;
    },
    put: async (key: string, value: unknown) => {
      rows.set(key, value);
      return { key, value, updatedBy: null, updatedAt: new Date() };
    },
    list: async () => [],
  } as unknown as SystemSettingRepository;
  const record = jest.fn(async () => undefined);
  const svc = new SystemSettingsService(repo, { record } as unknown as AuditService);
  return { svc, rows, gets, record };
}

describe('SystemSettingsService', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => {
    jest.useFakeTimers();
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    warn.mockRestore();
    jest.useRealTimers();
  });

  it('returns the default when nothing is stored', async () => {
    const { svc } = setup();
    expect(await svc.get('alarm_retention_days')).toBe(
      SYSTEM_SETTING_DEFAULTS.alarm_retention_days,
    );
    expect(await svc.get('weather_location')).toBeNull();
  });

  it('returns the default when the stored value is invalid or unwrapped', async () => {
    const { svc, rows } = setup();
    rows.set('alarm_retention_days', { v: 'lots' });
    rows.set('incident_window_s', { nope: 1 });
    expect(await svc.get('alarm_retention_days')).toBe(730);
    expect(await svc.get('incident_window_s')).toBe(10);
  });

  it('warns (key only) and uses the default when a stored value fails its schema', async () => {
    const { svc, rows } = setup();
    rows.set('audit_retention_days', { v: 10 });
    expect(await svc.get('audit_retention_days')).toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"audit_retention_days"'));
  });

  it('reads a stored wrapped value', async () => {
    const { svc, rows } = setup();
    rows.set('alarm_retention_days', { v: 90 });
    expect(await svc.get('alarm_retention_days')).toBe(90);
  });

  it('caches for 60 s then re-reads', async () => {
    const { svc, rows, gets } = setup();
    rows.set('alarm_retention_days', { v: 90 });
    await svc.get('alarm_retention_days');
    rows.set('alarm_retention_days', { v: 91 });
    jest.advanceTimersByTime(SYSTEM_SETTING_CACHE_MS - 1);
    expect(await svc.get('alarm_retention_days')).toBe(90);
    expect(gets).toHaveLength(1);
    jest.advanceTimersByTime(2);
    expect(await svc.get('alarm_retention_days')).toBe(91);
    expect(gets).toHaveLength(2);
  });

  it('set stores { v }, invalidates the cache and audits once', async () => {
    const { svc, rows, record } = setup();
    await svc.get('alarm_retention_days');
    const actor = { id: '11111111-1111-4111-8111-111111111111', username: 'admin' };
    await svc.set('alarm_retention_days', 120, actor, 'tariff_update');
    expect(rows.get('alarm_retention_days')).toEqual({ v: 120 });
    expect(await svc.get('alarm_retention_days')).toBe(120);
    expect(record).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith(
      null,
      expect.objectContaining({ action: 'tariff_update', actor, targetId: 'alarm_retention_days' }),
    );
  });

  it('set passes the request through to the audit record', async () => {
    const { svc, record } = setup();
    const req = { headers: {}, user: { id: 'dev', username: 'dev' } } as never;
    await svc.set('weather_location', null, req, 'weather_location_update');
    expect(record).toHaveBeenCalledWith(
      req,
      expect.objectContaining({ actor: { id: 'dev', username: 'dev' } }),
    );
  });

  it('set rejects an invalid value with 400 and the zod path, without writing or auditing', async () => {
    const { svc, rows, record } = setup();
    await expect(
      svc.set('alarm_retention_days', 0 as never, null, 'tariff_update'),
    ).rejects.toThrow(BadRequestException);
    await expect(
      svc.set('alarm_retention_days', 0 as never, null, 'tariff_update'),
    ).rejects.toThrow(/alarm_retention_days: body/);
    expect(rows.size).toBe(0);
    expect(record).not.toHaveBeenCalled();
  });
});
