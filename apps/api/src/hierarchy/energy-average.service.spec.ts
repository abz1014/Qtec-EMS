import type { AppConfig } from '../config';
import {
  EnergyAverageService,
  EnergyAverageTooBigException,
  type EnergyAverageQuery,
} from './energy-average.service';

describe('Energy Usage average size limit (owner answer B4)', () => {
  const make = (config?: Partial<AppConfig>) =>
    new EnergyAverageService(
      { dataHours: async () => [] } as never,
      { calendarOf: async () => ({ rules: [], timeZone: 'Asia/Karachi' }) } as never,
      {
        listSiteDevices: async () => Array.from({ length: 301 }, (_, i) => ({ id: `m${i}` })),
      } as never,
      config as AppConfig | undefined,
    );
  const query = (meters: number): EnergyAverageQuery => ({
    siteId: 's1',
    deviceIds: Array.from({ length: meters }, (_, i) => `m${i}`),
    from: new Date('2025-01-01T00:00:00Z'),
    to: new Date('2026-01-01T00:00:00Z'), // 365 days
    unit: 'day',
    now: new Date('2026-01-01T00:00:00Z'),
  });

  it('default 109,800 meter-days: 300 meters for a year pass, 301 are refused', async () => {
    await expect(make().average(query(300))).resolves.toBeDefined();
    await expect(make().average(query(301))).rejects.toBeInstanceOf(EnergyAverageTooBigException);
  });

  it('exactly 109,800 meter-days pass; one more day is refused', async () => {
    const leapYear = { ...query(300), to: new Date('2026-01-02T00:00:00Z') }; // 300 x 366
    await expect(make().average(leapYear)).resolves.toBeDefined();
    const longer = { ...leapYear, to: new Date('2026-01-03T00:00:00Z') }; // 300 x 367
    await expect(make().average(longer)).rejects.toBeInstanceOf(EnergyAverageTooBigException);
  });

  it('the setting moves the limit both ways', async () => {
    await expect(make({ maxReportMeterDays: 200_000 }).average(query(301))).resolves.toBeDefined();
    await expect(make({ maxReportMeterDays: 364 }).average(query(1))).rejects.toBeInstanceOf(
      EnergyAverageTooBigException,
    );
  });
});
