import { BadRequestException, NotFoundException, NotImplementedException } from '@nestjs/common';
import { HierarchyRepository, SettingsRepository } from '../app-db/app.repositories';
import {
  UnsupportedProductionCalendarRepository,
  type ProductionCalendarRepository,
} from '../app-db/production-calendar.repositories';
import { AuditService } from '../auth/audit.service';
import type { AuthedRequest } from '../auth/auth.guard';
import { ProductionCalendarService, parseCalendarDate } from './production-calendar.service';

const NOW = Date.parse('2026-12-17T16:30:00Z'); // 21:30 site time on 17 Dec (shift B... C starts 22:00)

function make(opts: { tz?: string; supported?: boolean; rows?: unknown[] } = {}) {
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
          list: jest.fn(async () => opts.rows ?? []),
          insert: jest.fn(async () => undefined),
          update: jest.fn(async () => true),
          remove: jest.fn(async () => true),
        } as unknown as ProductionCalendarRepository);
  const audit = { record: jest.fn() };
  const stored = new Map<string, unknown>();
  const settings = {
    get: jest.fn(async (_s: string, k: string) =>
      stored.has(k) ? { value: stored.get(k) } : null,
    ),
    put: jest.fn(async (_s: string, k: string, v: unknown) => void stored.set(k, v)),
  };
  const svc = new ProductionCalendarService(
    repo,
    sites as unknown as HierarchyRepository,
    audit as unknown as AuditService,
    settings as unknown as SettingsRepository,
  );
  return { svc, sites, repo, audit, settings };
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

    it("refuses, at 05:30, a rule from today's date with an earlier day start", async () => {
      const { svc, repo } = make();
      const body = { effectiveFrom: '2026-12-19', dayStart: '00:00', shifts: shifts('00:00') };
      await expect(svc.create('s1', body, req, EARLY)).rejects.toThrow(/already run/);
      await expect(svc.create('s1', body, req, EARLY)).rejects.toBeInstanceOf(BadRequestException);
      expect((repo as unknown as { insert: jest.Mock }).insert).not.toHaveBeenCalled();
    });

    it("refuses a rule from today's date once that day has started", async () => {
      const { svc } = make();
      const body = { effectiveFrom: '2026-12-19', dayStart: '07:00', shifts: shifts('07:00') };
      await expect(svc.create('s1', body, req, Date.parse('2026-12-19T01:30:00Z'))).rejects.toThrow(
        /after today's production day/,
      );
    });

    describe('a delete or a move later is checked from the old date', () => {
      const at = new Date('2026-12-01T00:00:00Z');
      const row = (id: string, from: string | null, start: string) => ({
        id,
        siteId: 's1',
        effectiveFrom: from,
        dayStart: start,
        shifts: shifts(start),
        createdAt: at,
        createdBy: 'a',
        updatedAt: at,
        updatedBy: 'a',
      });
      const rows = [row('base', null, '06:00'), row('r1', '2026-12-20', '23:00')];
      // 07:00 on 20 Dec site time: production day 19 Dec; 06:30 would move from day 19 to day 20
      const NOW_20 = Date.parse('2026-12-20T02:00:00Z');

      it('refuses the delete', async () => {
        const { svc, repo } = make({ rows });
        await expect(svc.remove('s1', 'r1', req, NOW_20)).rejects.toThrow(/already run/);
        expect((repo as unknown as { remove: jest.Mock }).remove).not.toHaveBeenCalled();
      });

      it('refuses moving the rule later', async () => {
        const { svc } = make({ rows });
        const body = { effectiveFrom: '2026-12-22', dayStart: '23:00', shifts: shifts('23:00') };
        await expect(svc.update('s1', 'r1', body, req, NOW_20)).rejects.toThrow(/already run/);
      });

      it('lets a rename (same date and start) through', async () => {
        const { svc, repo } = make({ rows });
        const body = {
          effectiveFrom: '2026-12-20',
          dayStart: '23:00',
          shifts: [{ name: 'Day', start: '23:00', lengthMinutes: 1440 }],
        };
        await svc.update('s1', 'r1', body, req, NOW_20).catch(() => undefined);
        expect((repo as unknown as { update: jest.Mock }).update).toHaveBeenCalledTimes(1);
      });

      it('lets a delete through while the rule is still a day away', async () => {
        const { svc, repo } = make({ rows });
        await svc.remove('s1', 'r1', req, Date.parse('2026-12-18T05:00:00Z'));
        expect((repo as unknown as { remove: jest.Mock }).remove).toHaveBeenCalledTimes(1);
      });
    });

    it('accepts the same change from the next date', async () => {
      const { svc, repo } = make();
      const body = { effectiveFrom: '2026-12-20', dayStart: '00:00', shifts: shifts('00:00') };
      await svc.create('s1', body, req, EARLY).catch(() => undefined); // the stub list has no new row to show back
      expect((repo as unknown as { insert: jest.Mock }).insert).toHaveBeenCalledTimes(1);
    });
  });

  it('keeps the week start as a site setting, Monday until one is saved (C1)', async () => {
    const { svc, settings, audit } = make();
    const req = { user: { username: 'a' } } as unknown as AuthedRequest;
    expect((await svc.get('s1', NOW)).weekStartDay).toBe(1);
    await expect(svc.setWeekStart('s1', { weekStartDay: 7 }, req)).resolves.toEqual({
      weekStartDay: 7,
    });
    expect(settings.put).toHaveBeenCalledWith('s1', 'week_start_day', { v: 7 });
    expect((await svc.get('s1', NOW)).weekStartDay).toBe(7);
    expect(audit.record).toHaveBeenCalledWith(
      req,
      expect.objectContaining({ detail: { weekStartDay: 'Sunday', before: 'Monday' } }),
    );
    for (const bad of [0, 8, 1.5, '2', undefined])
      await expect(svc.setWeekStart('s1', { weekStartDay: bad }, req)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    await expect(svc.setWeekStart('nope', { weekStartDay: 1 }, req)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(settings.put).toHaveBeenCalledTimes(1);
  });

  it('refuses a new rule with a half-hour day start, and still reads a stored one (C6)', async () => {
    const at = new Date('2026-12-01T00:00:00Z');
    const half = {
      id: 'base',
      siteId: 's1',
      effectiveFrom: null,
      dayStart: '06:30',
      shifts: [{ name: 'A', start: '06:30', lengthMinutes: 1440 }],
      createdAt: at,
      createdBy: 'a',
      updatedAt: at,
      updatedBy: 'a',
    };
    const { svc, repo } = make({ rows: [half] });
    expect((await svc.get('s1', NOW)).today.dayStart).toBe('06:30');
    const req = { user: { username: 'a' } } as unknown as AuthedRequest;
    const body = { effectiveFrom: '2026-12-20', dayStart: '06:30', shifts: half.shifts };
    await expect(svc.create('s1', body, req, NOW)).rejects.toThrow(/whole hour/);
    expect((repo as unknown as { insert: jest.Mock }).insert).not.toHaveBeenCalled();
  });

  it('parses only real dates', () => {
    expect(parseCalendarDate('2026-12-20')).toBe('2026-12-20');
    for (const bad of ['2026-02-30', '2026-13-01', '1999-01-01', '20-12-2026'])
      expect(() => parseCalendarDate(bad)).toThrow();
  });
});

describe('ProductionCalendarService: a change or delete from an out-of-date page', () => {
  const row = {
    id: 'r1',
    siteId: 's1',
    effectiveFrom: '2027-01-10',
    dayStart: '06:00',
    shifts: [{ name: 'A', start: '06:00', lengthMinutes: 1440 }],
    createdAt: new Date(0),
    createdBy: 'a',
    updatedAt: new Date(0),
    updatedBy: 'a',
  };
  // what the person saw, and what the repository finds stored in its transaction, although `list` read `row`
  const was = {
    effectiveFrom: '2027-01-10',
    dayStart: '07:00',
    shifts: [{ name: 'B', start: '07:00', lengthMinutes: 1440 }],
  };
  const req = { user: { username: 'a' } } as AuthedRequest;

  it('audits what a checked change really replaced, not what was read before it', async () => {
    const { svc, audit } = make({ rows: [row] });
    await svc.update('s1', 'r1', { ...was, was }, req, NOW);
    expect(audit.record.mock.calls[0]![1].detail.before).toEqual(was);
    await svc.update('s1', 'r1', was, req, NOW);
    expect(audit.record.mock.calls[1]![1].detail.before).toMatchObject({ dayStart: '06:00' });
  });

  it('audits what a checked delete really removed, and nothing when it was already gone', async () => {
    const { svc, repo, audit } = make({ rows: [row] });
    await svc.remove('s1', 'r1', req, NOW, { was });
    expect(audit.record.mock.calls[0]![1].detail.before).toEqual(was);
    (repo.remove as jest.Mock).mockResolvedValueOnce(false);
    await expect(svc.remove('s1', 'r1', req, NOW)).rejects.toThrow(NotFoundException);
    expect(audit.record).toHaveBeenCalledTimes(1);
  });
});
