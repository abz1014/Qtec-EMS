import { BadRequestException, NotFoundException, NotImplementedException } from '@nestjs/common';
import { HierarchyRepository } from '../app-db/app.repositories';
import {
  UnsupportedProductionCalendarRepository,
  type ProductionCalendarRepository,
} from '../app-db/production-calendar.repositories';
import { AuditService } from '../auth/audit.service';
import type { AuthedRequest } from '../auth/auth.guard';
import { ProductionCalendarService, parseCalendarDate } from './production-calendar.service';

const NOW = Date.parse('2026-12-17T16:30:00Z'); // 21:30 site time on 17 Dec (shift B... C starts 22:00)

function make(opts: { tz?: string; supported?: boolean } = {}) {
  const sites = {
    listSites: jest.fn(async () => [
      { id: 's1', name: 'Site', timezone: opts.tz ?? 'Asia/Karachi' },
    ]),
    listSiteDevices: jest.fn(async () => [{ id: 'm1' }, { id: 'm2' }]),
  };
  const repo =
    opts.supported === false
      ? new UnsupportedProductionCalendarRepository()
      : ({
          supported: true,
          list: jest.fn(async () => []),
          insert: jest.fn(async () => undefined),
        } as unknown as ProductionCalendarRepository);
  const audit = { record: jest.fn() };
  const svc = new ProductionCalendarService(
    repo,
    sites as unknown as HierarchyRepository,
    audit as unknown as AuditService,
  );
  return { svc, sites, repo, audit };
}

describe('ProductionCalendarService', () => {
  it('uses the built-in default for a site with no stored rule', async () => {
    const { svc } = make();
    const r = await svc.get('s1', NOW);
    expect(r.rules).toHaveLength(1);
    expect(r.rules[0]).toMatchObject({
      id: 'default',
      effectiveFrom: null,
      dayStart: '06:00',
      state: 'current',
    });
    expect(r.today).toMatchObject({ label: '2026-12-17', dayStart: '06:00', shift: 'B' });
    expect(r.today.start).toBe('2026-12-17T01:00:00.000Z');
    expect(r.today.end).toBe('2026-12-18T01:00:00.000Z');
  });

  it('cuts in the zone of the site, not in a fixed one', async () => {
    const { svc } = make({ tz: 'UTC' });
    const r = await svc.get('s1', NOW);
    expect(r.timeZone).toBe('UTC');
    expect(r.today.start).toBe('2026-12-17T06:00:00.000Z');
  });

  it('falls back to the default zone for an unknown zone name', async () => {
    const { svc } = make({ tz: 'Not/AZone' });
    expect((await svc.get('s1', NOW)).timeZone).toBe('Asia/Karachi');
  });

  it('404s an unknown site', async () => {
    const { svc } = make();
    await expect(svc.get('nope', NOW)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('gives every device of the site the running production day, reading the site once', async () => {
    const { svc, sites } = make();
    const days = await svc.todayByDevice(NOW);
    expect([...days.keys()]).toEqual(['m1', 'm2']);
    expect(days.get('m1')!.label).toBe('2026-12-17');
    await svc.todayByDevice(NOW + 1000);
    expect(sites.listSiteDevices).toHaveBeenCalledTimes(1);
  });

  it('is read-only on SQL Server: the default is served and writes answer 501', async () => {
    const { svc } = make({ supported: false });
    const r = await svc.get('s1', NOW);
    expect(r.editable).toBe(false);
    expect(r.rules[0]!.dayStart).toBe('06:00');
    const req = { user: { username: 'a' } } as unknown as AuthedRequest;
    await expect(svc.create('s1', {}, req, NOW)).rejects.toBeInstanceOf(NotImplementedException);
    await expect(svc.remove('s1', 'x', req, NOW)).rejects.toBeInstanceOf(NotImplementedException);
  });

  describe('a change never rewrites time that has already run', () => {
    const shifts = (start: string) => [{ name: 'A', start, lengthMinutes: 1440 }];
    const req = { user: { username: 'a' } } as unknown as AuthedRequest;
    // 05:30 on 19 Dec site time: still production day 18 Dec
    const EARLY = Date.parse('2026-12-19T00:30:00Z');

    it('refuses, at 05:30, a rule from today\'s date with an earlier day start', async () => {
      const { svc, repo } = make();
      const body = { effectiveFrom: '2026-12-19', dayStart: '00:00', shifts: shifts('00:00') };
      await expect(svc.create('s1', body, req, EARLY)).rejects.toThrow(/already run/);
      await expect(svc.create('s1', body, req, EARLY)).rejects.toBeInstanceOf(BadRequestException);
      expect((repo as unknown as { insert: jest.Mock }).insert).not.toHaveBeenCalled();
    });

    it('refuses a rule from today\'s date once that day has started', async () => {
      const { svc } = make();
      const body = { effectiveFrom: '2026-12-19', dayStart: '07:00', shifts: shifts('07:00') };
      await expect(svc.create('s1', body, req, Date.parse('2026-12-19T01:30:00Z'))).rejects.toThrow(
        /after today's production day/,
      );
    });

    it('accepts the same change from the next date', async () => {
      const { svc, repo } = make();
      const body = { effectiveFrom: '2026-12-20', dayStart: '00:00', shifts: shifts('00:00') };
      await svc.create('s1', body, req, EARLY).catch(() => undefined); // the stub list has no new row to show back
      expect((repo as unknown as { insert: jest.Mock }).insert).toHaveBeenCalledTimes(1);
    });
  });

  it('parses only real dates', () => {
    expect(parseCalendarDate('2026-12-20')).toBe('2026-12-20');
    for (const bad of ['2026-02-30', '2026-13-01', '1999-01-01', '20-12-2026'])
      expect(() => parseCalendarDate(bad)).toThrow();
  });
});
