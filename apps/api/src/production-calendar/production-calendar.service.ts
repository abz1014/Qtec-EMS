import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  NotImplementedException,
} from '@nestjs/common';
import {
  CalendarRuleDeleteSchema,
  CalendarRuleInputSchema,
  calendarEditProblem,
  calendarDateProblem,
  DEFAULT_CALENDAR_RULE,
  SETTING_WEEK_START_DAY,
  WEEKDAY_NAMES,
  SITE_TIMEZONE,
  WeekStartUpdateSchema,
  weekStartDayOf,
  productionDayAt,
  shiftAt,
  type CalendarRule,
  type CalendarRuleRecord,
  type ShiftDef,
  type ProductionCalendarResponse,
  type ProductionDay,
} from '@qtech-ems/contracts';
import { HierarchyRepository, SettingsRepository } from '../app-db/app.repositories';
import {
  CalendarRuleChanged,
  CalendarStartTaken,
  ProductionCalendarRepository,
  type CalendarRuleRow,
} from '../app-db/production-calendar.repositories';
import { AuditService } from '../auth/audit.service';
import type { AuthedRequest } from '../auth/auth.guard';

/** How long the rules of a site and the device-to-site map are reused (a write clears them at once). */
const CACHE_MS = 30_000;

/** The rules and zone a site's days are cut with. */
export interface SiteCalendar {
  siteId: string;
  timeZone: string;
  rules: CalendarRule[];
}

const toRule = (r: CalendarRuleRow): CalendarRule => ({
  effectiveFrom: r.effectiveFrom,
  dayStart: r.dayStart,
  shifts: r.shifts,
});

/** A real `YYYY-MM-DD` date in a sane year; throws 400. */
export function parseCalendarDate(raw: string): string {
  const problem = calendarDateProblem(raw);
  if (problem) throw new BadRequestException(problem);
  return raw;
}

/**
 * The production calendar of a site (F-1): the day start and the shifts, effective-dated. The database holds one row
 * per rule; a site with none stored (and every site on SQL Server) uses the built-in default (06:00, A/B/C). Only
 * rules that start after today's production day can be added, changed or deleted, so a change never rewrites a day
 * that has started.
 */
@Injectable()
export class ProductionCalendarService {
  private readonly log = new Logger('ProductionCalendar');
  private readonly cache = new Map<string, { at: number; value: SiteCalendar }>();
  private devices: { at: number; map: Map<string, string> } | null = null;

  constructor(
    private readonly repo: ProductionCalendarRepository,
    private readonly sites: HierarchyRepository,
    private readonly audit: AuditService,
    private readonly settings: SettingsRepository,
  ) {}

  private forget() {
    this.cache.clear();
    this.devices = null;
  }

  private async zoneOf(siteId: string): Promise<string> {
    const site = (await this.sites.listSites()).find((s) => s.id === siteId);
    if (!site) throw new NotFoundException(`site "${siteId}" not found`);
    const tz = site.timezone || SITE_TIMEZONE;
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: tz });
      return tz;
    } catch {
      this.log.warn(`site ${siteId} has an unknown time zone "${tz}"; using ${SITE_TIMEZONE}`);
      return SITE_TIMEZONE;
    }
  }

  /** Rules and zone of a site for other services (the days they compute). 404 for an unknown site. */
  async calendarOf(siteId: string, now: number = Date.now()): Promise<SiteCalendar> {
    const hit = this.cache.get(siteId);
    if (hit && now - hit.at < CACHE_MS) return hit.value;
    const [timeZone, rows] = await Promise.all([this.zoneOf(siteId), this.repo.list(siteId)]);
    const value: SiteCalendar = {
      siteId,
      timeZone,
      rules: rows.length > 0 ? rows.map(toRule) : [DEFAULT_CALENDAR_RULE],
    };
    this.cache.set(siteId, { at: now, value });
    return value;
  }

  /** The production day of a site running at `at`. */
  async dayAt(siteId: string, at: number = Date.now()): Promise<ProductionDay> {
    const c = await this.calendarOf(siteId, at);
    return productionDayAt(c.rules, c.timeZone, at);
  }

  /**
   * The running production day of every device, by device id (devices of an unknown site are left out). Sites are read
   * once per half minute.
   */
  async todayByDevice(at: number): Promise<Map<string, ProductionDay>> {
    if (!this.devices || at - this.devices.at >= CACHE_MS) {
      const map = new Map<string, string>();
      for (const s of await this.sites.listSites()) {
        for (const d of await this.sites.listSiteDevices(s.id)) map.set(d.id, s.id);
      }
      this.devices = { at, map };
    }
    const bySite = new Map<string, ProductionDay>();
    const out = new Map<string, ProductionDay>();
    for (const [device, siteId] of this.devices.map) {
      let day = bySite.get(siteId);
      if (!day) {
        day = await this.dayAt(siteId, at);
        bySite.set(siteId, day);
      }
      out.set(device, day);
    }
    return out;
  }

  private toDto(r: CalendarRuleRow | null, rule: CalendarRule, state: CalendarRuleRecord['state']) {
    const now = new Date(0).toISOString();
    return {
      id: r?.id ?? 'default',
      ...rule,
      state,
      createdAt: r ? r.createdAt.toISOString() : now,
      createdBy: r?.createdBy ?? null,
      updatedAt: r ? r.updatedAt.toISOString() : now,
      updatedBy: r?.updatedBy ?? null,
    } satisfies CalendarRuleRecord;
  }

  async get(siteId: string, at: number = Date.now()): Promise<ProductionCalendarResponse> {
    const timeZone = await this.zoneOf(siteId);
    const rows = await this.repo.list(siteId);
    const cal: SiteCalendar = {
      siteId,
      timeZone,
      rules: rows.length > 0 ? rows.map(toRule) : [DEFAULT_CALENDAR_RULE],
    };
    const day = productionDayAt(cal.rules, timeZone, at);
    const { shift } = shiftAt(cal.rules, timeZone, at);
    const list: Array<[CalendarRuleRow | null, CalendarRule]> =
      rows.length > 0 ? rows.map((r) => [r, toRule(r)]) : [[null, DEFAULT_CALENDAR_RULE]];
    let current = 0;
    list.forEach(([, rule], i) => {
      if (rule.effectiveFrom !== null && rule.effectiveFrom <= day.label) current = i;
    });
    return {
      siteId,
      timeZone,
      rules: list.map(([row, rule], i) =>
        this.toDto(row, rule, i < current ? 'past' : i === current ? 'current' : 'future'),
      ),
      today: {
        label: day.label,
        start: new Date(day.start).toISOString(),
        end: new Date(day.end).toISOString(),
        dayStart: day.dayStart,
        shift: shift.name,
      },
      weekStartDay: await this.weekStartDay(siteId),
      editable: this.repo.supported,
    };
  }

  private async weekStartDay(siteId: string): Promise<number> {
    return weekStartDayOf((await this.settings.get(siteId, SETTING_WEEK_START_DAY))?.value);
  }

  /**
   * The day the week starts on (owner answer C1), a plain site setting: it is not dated, so it applies to every
   * week shown from now on. Stored like the other site settings; audited with the old and new value.
   */
  async setWeekStart(
    siteId: string,
    body: unknown,
    req: AuthedRequest,
  ): Promise<{ weekStartDay: number }> {
    await this.zoneOf(siteId);
    const p = WeekStartUpdateSchema.safeParse(body);
    if (!p.success) {
      throw new BadRequestException(
        'weekStartDay must be a whole number from 1 (Monday) to 7 (Sunday)',
      );
    }
    const before = await this.weekStartDay(siteId);
    await this.settings.put(siteId, SETTING_WEEK_START_DAY, { v: p.data.weekStartDay });
    await this.audit.record(req, {
      action: 'settings_update',
      targetType: 'site',
      targetId: siteId,
      // day names, so the audit log reads without a key
      detail: {
        weekStartDay: WEEKDAY_NAMES[p.data.weekStartDay - 1],
        before: WEEKDAY_NAMES[before - 1],
      },
    });
    return { weekStartDay: p.data.weekStartDay };
  }

  private needWritable() {
    if (!this.repo.supported) {
      throw new NotImplementedException('The production calendar cannot be changed on SQL Server');
    }
  }

  private parse(body: unknown) {
    const p = CalendarRuleInputSchema.safeParse(body);
    if (!p.success) {
      throw new BadRequestException(
        p.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '),
      );
    }
    parseCalendarDate(p.data.effectiveFrom);
    return p.data;
  }

  /**
   * Adding, changing, moving or deleting a rule must not move time that has already run (`calendarEditProblem`),
   * checked against the whole stored calendar. `old` is the rule being changed or deleted.
   */
  private async needFuture(
    siteId: string,
    next: { effectiveFrom: string; dayStart: string; shifts: ShiftDef[] } | undefined,
    now: number,
    old?: CalendarRuleRow,
  ) {
    const timeZone = (await this.calendarOf(siteId, now)).timeZone;
    const rows = await this.repo.list(siteId);
    const before: CalendarRule[] = rows.length > 0 ? rows.map(toRule) : [DEFAULT_CALENDAR_RULE];
    const problem = calendarEditProblem(
      before,
      { oldFrom: old?.effectiveFrom, next },
      timeZone,
      now,
    );
    if (problem) throw new BadRequestException(problem);
  }

  private async mutable(siteId: string, id: string, now: number): Promise<CalendarRuleRow> {
    const row = (await this.repo.list(siteId)).find((r) => r.id === id);
    if (!row) throw new NotFoundException(`production calendar rule "${id}" not found`);
    if (row.effectiveFrom === null) {
      throw new ConflictException(
        'The first rule applies from the beginning and cannot be changed or deleted',
      );
    }
    const cal = await this.calendarOf(siteId, now);
    const today = productionDayAt(cal.rules, cal.timeZone, now).label;
    if (row.effectiveFrom <= today) {
      throw new ConflictException('This rule has already started, so it is read-only');
    }
    return row;
  }

  private async record(
    req: AuthedRequest,
    action:
      'production_calendar_create' | 'production_calendar_update' | 'production_calendar_delete',
    siteId: string,
    id: string,
    detail: Record<string, unknown>,
  ) {
    await this.audit.record(req, {
      action,
      targetType: 'production_calendar_rule',
      targetId: id,
      detail: { siteId, ...detail },
    });
  }

  async create(siteId: string, body: unknown, req: AuthedRequest, now = Date.now()) {
    await this.zoneOf(siteId);
    this.needWritable();
    const input = this.parse(body);
    await this.needFuture(siteId, input, now);
    const at = new Date(now);
    const by = req.user?.username ?? null;
    const rec: CalendarRuleRow = {
      id: randomUUID(),
      siteId,
      effectiveFrom: input.effectiveFrom,
      dayStart: input.dayStart,
      shifts: input.shifts,
      createdAt: at,
      createdBy: by,
      updatedAt: at,
      updatedBy: by,
    };
    const base: CalendarRuleRow = {
      ...rec,
      id: randomUUID(),
      effectiveFrom: null,
      dayStart: DEFAULT_CALENDAR_RULE.dayStart,
      shifts: DEFAULT_CALENDAR_RULE.shifts,
      createdBy: 'default',
      updatedBy: 'default',
    };
    try {
      await this.repo.insert(rec, base);
    } catch (e) {
      if (e instanceof CalendarStartTaken) throw new ConflictException(e.message);
      throw e;
    }
    this.forget();
    await this.record(req, 'production_calendar_create', siteId, rec.id, {
      after: { effectiveFrom: rec.effectiveFrom, dayStart: rec.dayStart, shifts: rec.shifts },
    });
    return this.one(siteId, rec.id, now);
  }

  private async one(siteId: string, id: string, now: number) {
    return (await this.get(siteId, now)).rules.find((r) => r.id === id)!;
  }

  async update(siteId: string, id: string, body: unknown, req: AuthedRequest, now = Date.now()) {
    await this.zoneOf(siteId);
    this.needWritable();
    const input = this.parse(body);
    const before = await this.mutable(siteId, id, now);
    await this.needFuture(siteId, input, now, before);
    try {
      const ok = await this.repo.update(
        siteId,
        id,
        input.effectiveFrom,
        input.dayStart,
        input.shifts,
        new Date(now),
        req.user?.username ?? null,
        input.was,
      );
      if (!ok) throw new NotFoundException(`production calendar rule "${id}" not found`);
    } catch (e) {
      if (e instanceof CalendarStartTaken || e instanceof CalendarRuleChanged) {
        throw new ConflictException(e.message);
      }
      throw e;
    }
    this.forget();
    // a checked change replaced exactly what it was made from; `before` was read ahead of the transaction
    const old = input.was ?? before;
    await this.record(req, 'production_calendar_update', siteId, id, {
      before: {
        effectiveFrom: old.effectiveFrom,
        dayStart: old.dayStart,
        shifts: old.shifts,
      },
      after: { effectiveFrom: input.effectiveFrom, dayStart: input.dayStart, shifts: input.shifts },
    });
    return this.one(siteId, id, now);
  }

  async remove(
    siteId: string,
    id: string,
    req: AuthedRequest,
    now = Date.now(),
    body?: unknown,
  ): Promise<void> {
    await this.zoneOf(siteId);
    this.needWritable();
    const p = CalendarRuleDeleteSchema.safeParse(body ?? {});
    if (!p.success) throw new BadRequestException('was: not a calendar rule');
    const { was } = p.data;
    const before = await this.mutable(siteId, id, now);
    await this.needFuture(siteId, undefined, now, before);
    let removed: boolean;
    try {
      removed = await this.repo.remove(siteId, id, was);
    } catch (e) {
      if (e instanceof CalendarRuleChanged) throw new ConflictException(e.message);
      throw e;
    }
    // someone else deleted it between the read above and the delete
    if (!removed) throw new NotFoundException(`production calendar rule "${id}" not found`);
    this.forget();
    const old = was ?? before;
    await this.record(req, 'production_calendar_delete', siteId, id, {
      before: {
        effectiveFrom: old.effectiveFrom,
        dayStart: old.dayStart,
        shifts: old.shifts,
      },
    });
  }
}
