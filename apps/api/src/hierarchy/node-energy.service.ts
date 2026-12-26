import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  COVERAGE_MISSING_BELOW,
  coverageFromIds,
  coverageShare,
  DeviceAmount,
  NODE_ENERGY_COUNTER_UNITS,
  counterToKwh,
  DEFAULT_CALENDAR_RULE,
  planNodeEnergy,
  productionDaysBetween,
  SITE_TIMEZONE,
  type PeriodCut,
  rebucketManyToProductionDays,
  retiredIdsForWindow,
  stoppedIncomerNotes,
  type HierarchyNode,
  type EnergyBucket,
  type MeterCoverage,
  type MissingReason,
  type NodeCoverageIds,
  type NodeEnergy,
  type NodeEnergyDevice,
  type NodeEnergyNode,
  type NodeEnergyUnit,
  fromFeedersNote,
  lostIncomers,
  successorsAsTotals,
} from '@qtech-ems/contracts';
import { HierarchyRepository } from '../app-db/app.repositories';
import { MeterReplacementRepository } from '../app-db/meter-replacement.repositories';
import {
  findPlaceTags,
  inAnyLink,
  placeEnd,
  placeEnergy,
  placeLinks,
  placeRetired,
  placeSpareWarnings,
  placeStarts,
  placeUnallocated,
  placeUnitWarnings,
  placeWithoutCounter,
  metersOf,
} from '../history/place-energy';
import { hourChunks } from '../cost/cost.chunks';
import { AppConfig } from '../config';
import { APP_CONFIG } from '../db/db.service';
import { FIVE_YEARS_MS, QueryReader } from '../common/query-reader';
import { GRAINS, Grain, MAX_HOUR_SPAN_MS } from '../history/dto';
import { DataHourRecord, HistoryRepository } from '../history/history.repository';
import { ProductionCalendarService } from '../production-calendar/production-calendar.service';
import {
  measuredFrom,
  missingReasons,
  onlineThresholdMs,
  type MissingReasonOptions,
} from './coverage-reasons';

export const DEFAULT_NODE_ENERGY_TAG = 'e_act_del';
const MAX_DEVICE_FILTER = 500;
/** The longest window summed per production day (it is read from the database as hours). */
export const MAX_PRODUCTION_DAY_SPAN_MS = MAX_HOUR_SPAN_MS;
const HOUR_MS = 3_600_000;

export interface NodeEnergyQuery {
  siteId?: string;
  tagKey: string;
  from: Date;
  to: Date;
  grain: Grain;
  /** When set the call is device-only: just these devices, no nodes. */
  deviceIds: string[];
  /** `production`: with grain=day a bucket is a production day of the meter's site, summed from its hours. */
  dayCut?: 'production';
  /**
   * false = skip the coverage look-ups (the start of each meter, the reason it has no data): the caller adds the
   * buckets of several calls itself and asks once (cost, F-10). Default true.
   */
  lookups?: boolean;
  /**
   * true = the current meter of a place means the place with its replaced meters (F-11, R5-2), as the
   * energy screens, cost and reports ask.
   */
  places?: boolean;
  /**
   * Meters count only up to this instant, to the minute, as a retired meter counts up to its retirement date (cost:
   * the instant an incomer was lost).
   */
  endAt?: Date;
  /**
   * true = an old meter keeps its own rows also when its place is asked for too. For a caller that picks
   * which meters to add up (the reports); the screens add every row, so there it has none.
   */
  ownRows?: boolean;
}

export function parseNodeEnergyQuery(q: Record<string, unknown>): NodeEnergyQuery {
  const r = new QueryReader(q);
  const siteId = r.id('siteId', false);
  const tagKey = r.id('tagKey', false) ?? DEFAULT_NODE_ENERGY_TAG;
  const deviceIds = r.idList('deviceId', MAX_DEVICE_FILTER, false);
  const from = r.instant('from', true);
  const to = r.instant('to', true);
  const grain = r.oneOf('grain', GRAINS, true);
  r.range(from, to, FIVE_YEARS_MS, '5 years');
  if (r.ok && grain === 'hour' && to!.getTime() - from!.getTime() > MAX_HOUR_SPAN_MS) {
    r.fail('time span must not exceed 62 days for grain=hour');
  }
  const dayCut = r.oneOf('dayCut', ['production'] as const, false);
  // an empty value is a wrong value here: it must not quietly give midnight days
  if (q.dayCut === '') r.fail('dayCut must be one of production');
  if (r.ok && dayCut && grain !== 'day') r.fail('dayCut needs grain=day');
  if (r.ok && dayCut && to!.getTime() - from!.getTime() > MAX_PRODUCTION_DAY_SPAN_MS) {
    r.fail('time span must not exceed 62 days with dayCut=production');
  }
  r.done();
  return {
    siteId,
    tagKey,
    deviceIds,
    from: from!,
    to: to!,
    grain: grain!,
    ...(dayCut ? { dayCut } : {}),
  };
}

const UNITS = NODE_ENERGY_COUNTER_UNITS;

const round = (n: number, dp = 3): number => Math.round(n * 10 ** dp) / 10 ** dp;

export { coverageShare };

@Injectable()
export class NodeEnergyService {
  private readonly thresholdMs: number;

  constructor(
    private readonly hierarchy: HierarchyRepository,
    private readonly history: HistoryRepository,
    @Optional() @Inject(APP_CONFIG) config?: AppConfig,
    @Optional() private readonly calendars?: ProductionCalendarService,
    @Optional() private readonly replacements?: MeterReplacementRepository,
  ) {
    this.thresholdMs = onlineThresholdMs(config);
  }

  /**
   * The hours of [from, to) with energy on at least one of the meters, reduced to one row per hour inside the
   * database (B-1: the time with data an average divides by). A meter that is unknown, has no such counter, is not a
   * counter or has an unsupported unit is left out, as in `nodeEnergy`.
   */
  async dataHours(q: {
    tagKey: string;
    deviceIds: string[];
    from: Date;
    to: Date;
    places?: boolean;
  }): Promise<DataHourRecord[]> {
    const devices = await this.history.listDevices();
    const known = new Set(devices.map((d) => d.id));
    const wanted = q.deviceIds.filter((d) => known.has(d));
    const links = q.places ? await placeLinks(this.replacements) : [];
    const tags = (
      await findPlaceTags(
        this.history,
        links,
        wanted.map((d) => [d, q.tagKey] as const),
      )
    ).filter((t) => t.is_counter && t.unit && UNITS[t.unit]);
    const linked = tags.filter((t) => inAnyLink(t.device_id, links));
    const ids = tags.filter((t) => !linked.includes(t)).map((t) => t.id);
    const hours = ids.length > 0 ? await this.history.dataHours(ids, q.from, q.to) : [];
    if (linked.length === 0) return hours;
    // a place's hour is the sum of its meters' minutes; the best meter or place of the hour counts, as before
    const best = new Map(hours.map((h) => [h.ts.getTime(), h]));
    const from = q.from.getTime();
    const to = q.to.getTime();
    for (const { s, e } of hourChunks(from, to)) {
      const rows = await placeEnergy(
        this.history,
        links,
        linked,
        devices,
        new Date(s),
        new Date(e),
        'hour',
      );
      for (const r of rows) {
        const at = r.ts.getTime();
        const inside = (Math.min(at + HOUR_MS, to) - Math.max(at, from)) / 60_000;
        const minutes = Math.min(Number(r.minutes), inside);
        if (r.energy === null || !(minutes > 0)) continue;
        const estimated = Math.min(Number(r.n_gap), minutes);
        const had = best.get(at);
        if (!had || minutes > had.minutes || (minutes === had.minutes && estimated < had.estimated))
          best.set(at, { ts: r.ts, minutes, estimated });
      }
    }
    return [...best.values()].sort((a, b) => a.ts.getTime() - b.ts.getTime());
  }

  /** The production calendar of a site; a meter of no site is cut with the default calendar. */
  private async periodCut(siteId: string | undefined): Promise<PeriodCut> {
    const cal = siteId && this.calendars ? await this.calendars.calendarOf(siteId) : null;
    return {
      rules: cal?.rules ?? [DEFAULT_CALENDAR_RULE],
      timeZone: cal?.timeZone ?? SITE_TIMEZONE,
    };
  }

  /**
   * Replaces each meter's hour buckets by one bucket per production day of its own site, with the same helper the
   * browser used on the hours, so a day always equals the sum of its stored hours. Totals and coverage were already
   * taken from the hours.
   */
  private async toProductionDays(
    q: NodeEnergyQuery,
    devices: NodeEnergyDevice[],
    onlySite: string | null,
  ): Promise<void> {
    const siteOf = new Map<string, string>();
    const sites = onlySite ? [onlySite] : await this.hierarchy.listSiteIds();
    if (sites.length > 1) {
      for (const s of sites) {
        for (const d of await this.hierarchy.listSiteDevices(s)) siteOf.set(d.id, s);
      }
    }
    const bySite = new Map<string | undefined, NodeEnergyDevice[]>();
    for (const d of devices) {
      const site = sites.length === 1 ? sites[0] : siteOf.get(d.deviceId);
      bySite.set(site, [...(bySite.get(site) ?? []), d]);
    }
    for (const [site, list] of bySite) {
      const cut = await this.periodCut(site);
      const days = productionDaysBetween(cut.rules, cut.timeZone, q.from.getTime(), q.to.getTime());
      if (days.some((d) => d.start % HOUR_MS !== 0 || d.end % HOUR_MS !== 0)) {
        throw new BadRequestException(
          'a production day that does not start on a whole hour cannot be built from hourly data',
        );
      }
      const series = rebucketManyToProductionDays(
        list.map((d) => d.series),
        cut,
      );
      list.forEach((d, i) => (d.series = series[i]!));
    }
  }

  /** Why these meters have no or too little data, asked once (the cost adds the buckets of several calls first). */
  reasonsFor(
    deviceIds: readonly string[],
    opts: MissingReasonOptions,
  ): ReturnType<typeof missingReasons> {
    return missingReasons(this.history, deviceIds, new Date(), this.thresholdMs, opts);
  }

  /** When each of these meters starts to be measured (see `measuredFrom`). */
  startsFor(deviceIds: readonly string[], to: Date): ReturnType<typeof measuredFrom> {
    return measuredFrom(this.history, deviceIds, to);
  }

  /**
   * The notes for incomer totals that stop at a retirement date inside [from, to) (F-11), in site time. `among`: only
   * the incomers of these devices.
   */
  async stoppedNotes(
    siteId: string,
    nodes: readonly HierarchyNode[],
    from: Date,
    to: Date,
    among?: ReadonlySet<string>,
  ): Promise<string[]> {
    const incomers = new Set(nodes.flatMap((n) => (n.isTotal && n.deviceId ? [n.deviceId] : [])));
    if (incomers.size === 0) return [];
    const devices = await this.history.listDevices();
    const stopped = devices.filter(
      (d) =>
        incomers.has(d.id) &&
        !d.enabled &&
        !!d.retired_at &&
        new Date(d.retired_at) > from &&
        new Date(d.retired_at) < to,
    );
    if (stopped.length === 0) return [];
    const links = this.replacements ? await this.replacements.list(siteId) : 'not_available';
    return stoppedIncomerNotes(
      nodes,
      devices.map((d) => ({ id: d.id, enabled: d.enabled, retiredAt: d.retired_at ?? null })),
      links === 'not_available' ? [] : links,
      from.getTime(),
      to.getTime(),
      (await this.periodCut(siteId)).timeZone,
      among,
    );
  }

  /** `stoppedNotes` for a request by meter, which has not read a tree. */
  private async stoppedNotesOfDevices(
    deviceIds: string[],
    from: Date,
    to: Date,
  ): Promise<string[]> {
    const out: string[] = [];
    const among = new Set(deviceIds);
    for (const siteId of await this.hierarchy.listSiteIds()) {
      const { nodes } = await this.hierarchy.getCurrent(siteId);
      out.push(...(await this.stoppedNotes(siteId, nodes, from, to, among)));
    }
    return out;
  }

  async nodeEnergy(q: NodeEnergyQuery): Promise<NodeEnergy> {
    const warnings: string[] = [];
    const deviceOnly = q.deviceIds.length > 0;

    let siteId: string | null = null;
    let nodes: Awaited<ReturnType<HierarchyRepository['getCurrent']>>['nodes'] = [];
    if (!deviceOnly) {
      const ids = q.siteId !== undefined ? [q.siteId] : await this.hierarchy.listSiteIds();
      if (q.siteId !== undefined && !(await this.hierarchy.siteExists(q.siteId))) {
        throw new NotFoundException(`site "${q.siteId}" not found`);
      }
      if (ids.length === 1) {
        siteId = ids[0]!;
        nodes = (await this.hierarchy.getCurrent(siteId)).nodes;
      } else {
        warnings.push(
          ids.length === 0 ? 'no site exists yet' : 'siteId is required (more than one site)',
        );
      }
    }

    const all = await this.history.listDevices();
    const known = new Set(all.map((d) => d.id));
    let wanted: string[];
    if (deviceOnly) {
      const missing = q.deviceIds.filter((d) => !known.has(d));
      if (missing.length > 0) throw new NotFoundException(`device "${missing[0]}" not found`);
      wanted = q.deviceIds;
    } else {
      const placed = nodes.filter((n) => n.deviceId).map((n) => n.deviceId as string);
      wanted = [...new Set([...all.filter((d) => d.enabled).map((d) => d.id), ...placed])];
    }

    const links = q.places ? await placeLinks(this.replacements) : [];
    // a replaced meter has lost its node: a report that picks it alone still needs its figures
    if (q.ownRows && !deviceOnly && siteId !== null) {
      const own = q.places ? await placeLinks(this.replacements, siteId) : [];
      const old = own.map((l) => l.oldDeviceId).filter((d) => known.has(d));
      wanted = [...new Set([...wanted, ...old])];
    }
    // a successor beside the old meter's node holds its Total
    if (links.length > 0)
      nodes = successorsAsTotals(
        nodes,
        links,
        new Set(all.filter((d) => !d.enabled).map((d) => d.id)),
      );
    const tags = await findPlaceTags(
      this.history,
      links,
      wanted.map((d) => [d, q.tagKey] as const),
    );
    const byDevice = new Map(tags.map((t) => [t.device_id, t]));
    let unit: NodeEnergyUnit = 'kWh';
    let unitSet = false;
    const usable = new Map<number, { deviceId: string; factor: number }>();
    // meters left out by their setup: the note says so, it never calls it a lost link (owner answer 22)
    const setup = new Map<string, MissingReason>();
    for (const d of wanted) {
      const t = byDevice.get(d);
      if (!t) {
        if (deviceOnly) throw new NotFoundException(`tag "${q.tagKey}" not found on device "${d}"`);
        setup.set(d, 'setup_no_tag');
        continue; // devices without this counter are simply not measured
      }
      if (!t.is_counter) {
        if (deviceOnly) {
          throw new BadRequestException(
            `energy is only available for counter tags; not a counter: ${d}/${q.tagKey}`,
          );
        }
        warnings.push(`tag "${q.tagKey}" of device "${d}" is not a counter`);
        setup.set(d, 'setup_not_counter');
        continue;
      }
      const u = t.unit ? UNITS[t.unit] : undefined;
      if (!u) {
        warnings.push(`tag "${q.tagKey}" of device "${d}" has unsupported unit "${t.unit}"`);
        setup.set(d, 'setup_unit');
        continue;
      }
      if (!unitSet) {
        unit = u[1];
        unitSet = true;
      } else if (u[1] !== unit) {
        warnings.push(`tag "${q.tagKey}" of device "${d}" is in ${u[1]}, not ${unit}; left out`);
        setup.set(d, 'setup_unit');
        continue;
      }
      usable.set(t.id, { deviceId: d, factor: u[0] });
    }

    // production days are added up from the hour rows below, after totals and coverage are taken from them
    const read = tags.filter((t) => usable.has(t.id));
    const grain = q.dayCut ? 'hour' : q.grain;
    const rows =
      usable.size === 0
        ? []
        : await placeEnergy(this.history, links, read, all, q.from, q.to, grain, q.endAt);
    const series = new Map<string, EnergyBucket[]>();
    // an old meter asked together with its place is already in that place's history: no figures of its own
    const answered = new Set(
      [...usable.values()].flatMap((u) => (q.ownRows ? [] : metersOf(u.deviceId, links).slice(1))),
    );
    for (const r of rows) {
      const u = usable.get(r.tag_id);
      if (!u || answered.has(u.deviceId)) continue;
      const tag = tags.find((t) => t.id === r.tag_id)!;
      const b: EnergyBucket = {
        ts: r.ts.toISOString(),
        energy: r.energy,
        nOk: Number(r.n_ok),
        nGap: Number(r.n_gap),
        nReset: Number(r.n_reset),
        minutes: Number(r.minutes),
        expectedMinutes: Number(r.expected_minutes),
        complete: r.complete,
      };
      const k = r.energy === null ? null : counterToKwh(tag.unit, Number(r.energy));
      if (k !== null) b.energyKwh = k;
      const list = series.get(u.deviceId) ?? [];
      list.push(b);
      series.set(u.deviceId, list);
    }

    warnings.push(
      ...placeUnitWarnings(
        links,
        tags.filter((t) => usable.has(t.id)),
        q.from,
        q.to,
      ),
      ...placeSpareWarnings(links, all, nodes, q.from, q.to),
    );

    const amounts = new Map<string, DeviceAmount>();
    const devices: NodeEnergyDevice[] = [];
    // energy of gaps over 7 days: in no bucket, so in no total; shown beside it (C-2, owner answer 172)
    const unalloc = new Map<string, number>();
    if (usable.size > 0) {
      for (const r of await placeUnallocated(
        this.history,
        links,
        tags.filter((t) => usable.has(t.id)),
        q.from,
        q.to,
      )) {
        const u = usable.get(r.tag_id);
        if (!u || answered.has(u.deviceId) || !(Number(r.energy) > 0)) continue;
        unalloc.set(u.deviceId, round(Number(r.energy) * u.factor));
      }
    }
    // retirement date of a retired meter that falls inside the window (its energy stops there)
    const cutAt = (id: string): { countedUntil?: string } => {
      const d = all.find((x) => x.id === id);
      const at = d ? placeEnd(id, links, d.retired_at, d.enabled) : null;
      return at && at < q.to ? { countedUntil: at.toISOString() } : {};
    };
    const shareOf = new Map<string, number>();
    const lookups = q.lookups !== false;
    // each meter is measured from the later of its enabled_at and its first reading, as data health does (#286)
    const starts = lookups
      ? await placeStarts(
          this.history,
          links,
          [...usable.values()].map((u) => u.deviceId),
          q.to,
        )
      : new Map<string, number>();
    for (const [tagId, u] of usable) {
      const tag = tags.find((t) => t.id === tagId)!;
      const list = series.get(u.deviceId) ?? [];
      const vals = list.filter((b) => b.energy !== null);
      const total = vals.length
        ? round(vals.reduce((a, b) => a + Number(b.energy) * u.factor, 0))
        : null;
      const complete = list.length > 0 && list.every((b) => b.complete);
      // a meter retired inside the window is judged up to its retirement date (owner answer D4)
      const until = cutAt(u.deviceId).countedUntil;
      // an old meter asked for alone that itself took over: its first day or month row carries the label of the whole
      // day or month, but holds only the time from the take-over, so it is measured from there
      const took = links.some((l) => l.oldDeviceId === u.deviceId)
        ? links.find((l) => l.newDeviceId === u.deviceId)
        : undefined;
      const measured = took
        ? list.map((b) => ({
            ...b,
            ts: Math.max(Date.parse(b.ts), new Date(took.newStartAt).getTime()),
          }))
        : list;
      const share =
        total === null
          ? null
          : coverageShare(measured, {
              from: q.from.getTime(),
              to: q.to.getTime(),
              now: Date.now(),
              start: starts.get(u.deviceId) ?? null,
              until: until ? Date.parse(until) : null,
            });
      if (share !== null) shareOf.set(u.deviceId, share);
      amounts.set(u.deviceId, { total, complete, ...(share !== null ? { coverage: share } : {}) });
      const noCounter = placeWithoutCounter(tag, links, all, q.from, q.to);
      devices.push({
        deviceId: u.deviceId,
        tagKey: q.tagKey,
        unit: tag.unit,
        series: list,
        total,
        complete,
        ...cutAt(u.deviceId),
        ...(share !== null ? { coverage: round(share, 4) } : {}),
        ...(unalloc.has(u.deviceId) ? { unallocated: unalloc.get(u.deviceId)! } : {}),
        ...(noCounter.length > 0 ? { noCounter } : {}),
      });
    }
    devices.sort((a, b) => (a.deviceId < b.deviceId ? -1 : a.deviceId > b.deviceId ? 1 : 0));
    if (q.dayCut === 'production') await this.toProductionDays(q, devices, siteId);

    // A retired (disabled) meter counts only for time before its retirement date (OD-05, C-4); with no known date,
    // or when it was retired before the window, it is not counted. The energy read itself stops at the date.
    const retired = placeRetired(
      retiredIdsForWindow(
        all.map((d) => ({ id: d.id, enabled: d.enabled, retiredAt: d.retired_at })),
        q.from,
        q.to,
      ),
      links,
      all,
      nodes,
      q.from,
      q.to,
    );
    const plan = planNodeEnergy(nodes, (d) => amounts.get(d), { retired });
    // the same selection as `total`, applied to the unallocated amounts
    const unallocPlan =
      unalloc.size > 0
        ? planNodeEnergy(nodes, (d) => ({ total: unalloc.get(d) ?? null, complete: true }), {
            retired,
          })
        : null;
    const nodeById = new Map(nodes.map((n) => [n.id, n]));
    const missingNodeIds = new Set(
      [...plan.values()].flatMap((a) => [
        ...a.coverage.missing,
        ...(a.unmeteredCoverage?.missing ?? []),
      ]),
    );
    const reasons = await missingReasons(
      this.history,
      [...missingNodeIds].map((id) => nodeById.get(id)?.deviceId).filter((d): d is string => !!d),
      new Date(),
      this.thresholdMs,
      { tagKey: q.tagKey, setup },
    );
    const coverageOf = (ids: NodeCoverageIds | null): MeterCoverage | null =>
      coverageFromIds(
        ids,
        (id) => nodeById.get(id)?.name ?? id,
        (id) => {
          const d = nodeById.get(id)?.deviceId;
          const r = d ? (reasons.get(d) ?? null) : null;
          // a meter with some data is only "comm lost" when it is offline now; otherwise its share says it
          return d && shareOf.has(d) && r !== 'communication_lost' ? null : r;
        },
        (id) => {
          const d = nodeById.get(id)?.deviceId;
          return d ? (shareOf.get(d) ?? null) : null;
        },
      );
    // device-only calls (cost, reports): say why a meter with no or too little data has it
    if (deviceOnly && lookups) {
      const lacking = devices
        .filter((dv) => dv.total === null || (dv.coverage ?? 1) < COVERAGE_MISSING_BELOW)
        .map((dv) => dv.deviceId);
      const why = await missingReasons(this.history, lacking, new Date(), this.thresholdMs, {
        tagKey: q.tagKey,
      });
      for (const dv of devices) {
        const r = why.get(dv.deviceId);
        if (r && (dv.total === null || r === 'communication_lost')) dv.reason = r;
      }
    }
    const outNodes: NodeEnergyNode[] = nodes.map((n) => {
      const a = plan.get(n.id)!;
      return {
        nodeId: n.id,
        parentId: n.parentId,
        kind: n.kind,
        name: n.name,
        deviceId: n.deviceId,
        isTotal: n.isTotal,
        basis: a.basis,
        total: a.total === null ? null : round(a.total),
        complete: a.complete,
        childrenTotal: a.childrenTotal === null ? null : round(a.childrenTotal),
        unmeteredTotal: a.unmeteredTotal === null ? null : round(a.unmeteredTotal),
        unmeteredPct:
          a.unmeteredTotal !== null && a.total !== null && a.total > 0
            ? round((a.unmeteredTotal / a.total) * 100, 2)
            : null,
        coverage: coverageOf(a.coverage),
        unmeteredCoverage: coverageOf(a.unmeteredCoverage),
        ...((unallocPlan?.get(n.id)?.total ?? 0) > 0
          ? { unallocated: round(unallocPlan!.get(n.id)!.total as number) }
          : {}),
      };
    });
    // a caller that adds pieces of a period together (`lookups: false`) asks once, for the whole period
    if (lookups) {
      const retiredAsked = q.deviceIds.some((id) =>
        all.some((d) => d.id === id && !d.enabled && !!d.retired_at),
      );
      // screens show the feeders' sum where an incomer is missing, and say so (owner decision 2026-12-26)
      warnings.push(...lostIncomers(nodes, null, retired).map((n) => fromFeedersNote(n.name)));
      if (siteId) warnings.push(...(await this.stoppedNotes(siteId, nodes, q.from, q.to)));
      else if (retiredAsked)
        warnings.push(...(await this.stoppedNotesOfDevices(q.deviceIds, q.from, q.to)));
    }
    const placed = new Set(nodes.map((n) => n.deviceId).filter(Boolean));
    return {
      siteId,
      tagKey: q.tagKey,
      grain: q.grain,
      from: q.from.toISOString(),
      to: q.to.toISOString(),
      unit,
      nodes: outNodes,
      devices,
      unassigned: deviceOnly
        ? []
        : all.filter((d) => d.enabled && !placed.has(d.id)).map((d) => d.id),
      warnings,
    };
  }
}
