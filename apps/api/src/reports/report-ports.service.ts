import { setupReasonOfError, setupReasonOfWarnings } from '../hierarchy/coverage-reasons';
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import {
  ALARM_KIND_INFO,
  ENERGY_HELD_TEXT,
  type AverageBasis,
  type CostResponse,
  NODE_ENERGY_COUNTER_UNITS,
  type MissingReason,
  type NodeEnergy,
  type NodeEnergyDevice,
  type PeriodCut,
  type PlaceLink,
} from '@qtech-ems/contracts';
import {
  ALARM_LIST_MAX,
  AlarmInstanceRepository,
  type AlarmInstanceRecord,
  type AlarmListFilter,
} from '../app-db/alarm.repositories';
import { HierarchyRepository } from '../app-db/app.repositories';
import { MeterReplacementRepository } from '../app-db/meter-replacement.repositories';
import { HistoryRepository } from '../history/history.repository';
import { metersWithCounter } from '../history/place-energy';
import { withQuerySignal } from '../db/query-cancel';
import { CostService, COST_ENERGY_TAG } from '../cost/cost.service';
import { EnergyGuardService } from '../energy-guard/energy-guard.service';
import { HierarchyService } from '../hierarchy/hierarchy.service';
import { NodeEnergyService } from '../hierarchy/node-energy.service';
import { DataHealthService } from '../history/data-health.service';
import { StatsService } from '../history/stats.service';
import {
  EnergyAverageService,
  EnergyAverageTooBigException,
} from '../hierarchy/energy-average.service';
import { ReportError } from './report.model';
import { ProductionCalendarService } from '../production-calendar/production-calendar.service';
import { SettingsService } from '../settings/settings.service';
import { TopologyService } from '../topology/topology.service';
import {
  hierarchySnapshot,
  type AlarmPage,
  type AlarmRow,
  type AvailabilityRow,
  type DeviceLiveStatus,
  type HierarchySnapshot,
  type PortStatEntry,
  type ReportDataPorts,
} from './templates/report-scope';

const round3 = (n: number): number => Math.round(n * 1000) / 1000;

/** The alarm rule's name or kind label, as the alarm list shows it (`ruleName`). */
function alarmType(r: AlarmInstanceRecord): string {
  const name = r.detail['ruleName'];
  // the held-reading alarm carries the number waiting: one type whatever it is
  if (typeof name === 'string' && name.startsWith(ENERGY_HELD_TEXT)) return ENERGY_HELD_TEXT;
  if (typeof name === 'string' && name !== '') return name;
  return (
    (ALARM_KIND_INFO as Record<string, { label: string } | undefined>)[r.kind]?.label ?? r.kind
  );
}

/** One line for the report list: the worst value against its limit when the alarm has them. */
function alarmMessage(r: AlarmInstanceRecord, type: string): string {
  if (r.extremeValue === null) return type;
  const unit = r.unit ? ` ${r.unit}` : '';
  const limit = r.setpoint === null ? '' : ` (limit ${round3(r.setpoint)}${unit})`;
  return `${type}: worst ${round3(r.extremeValue)}${unit}${limit}`;
}

/**
 * The single `ReportDataPorts` implementation (B5.4e): every template reaches the existing services only
 * through it, and never edits them. Each call runs inside the run's query scope, so when the run's signal aborts
 * (a preview over 10 s, a run past 60 s) the database statements that are in flight are cancelled at the server
 * (`common/query-cancel`), not only abandoned.
 */
@Injectable()
export class ReportPortsService implements ReportDataPorts {
  constructor(
    private readonly hierarchyService: HierarchyService,
    private readonly hierarchyRepo: HierarchyRepository,
    private readonly energy: NodeEnergyService,
    private readonly statsService: StatsService,
    private readonly costService: CostService,
    private readonly settings: SettingsService,
    private readonly health: DataHealthService,
    private readonly topology: TopologyService,
    private readonly alarms: AlarmInstanceRepository,
    private readonly average: EnergyAverageService,
    private readonly calendar: ProductionCalendarService,
    private readonly guard: EnergyGuardService,
    private readonly replacements: MeterReplacementRepository,
    private readonly history: HistoryRepository,
  ) {}

  now(): number {
    return Date.now();
  }

  /** The site's production calendar, the cut a report's days and months are made on (F-1c). */
  productionCut(siteId: string | undefined, signal: AbortSignal): Promise<PeriodCut> {
    return withQuerySignal(signal, async () => {
      const site = await this.hierarchyService.resolveSite(siteId);
      const c = await this.calendar.calendarOf(site);
      return { rules: c.rules, timeZone: c.timeZone };
    });
  }

  heldNotes(
    q: Parameters<NonNullable<ReportDataPorts['heldNotes']>>[0],
    signal: AbortSignal,
  ): Promise<string[]> {
    return withQuerySignal(signal, () =>
      this.guard.reportNotes({ ...q, from: new Date(q.from), to: new Date(q.to) }),
    );
  }

  hierarchy(siteId: string | undefined, signal: AbortSignal): Promise<HierarchySnapshot> {
    return withQuerySignal(signal, async () => {
      const site = await this.hierarchyService.resolveSite(siteId);
      const [h, devices, sites] = await Promise.all([
        this.hierarchyService.get(site),
        this.hierarchyRepo.listSiteDevices(site),
        this.hierarchyService.listSites(),
      ]);
      const name = sites.find((s) => s.id === site)?.name ?? site;
      return hierarchySnapshot(h, name, devices);
    });
  }

  nodeEnergy(
    q: Parameters<ReportDataPorts['nodeEnergy']>[0],
    signal: AbortSignal,
  ): Promise<NodeEnergy> {
    return withQuerySignal(signal, () =>
      this.energy.nodeEnergy({
        siteId: q.siteId,
        tagKey: q.tagKey,
        from: q.from,
        to: q.to,
        grain: q.grain,
        deviceIds: [],
        places: true,
        // a report picks its own meters and never adds an old one to its place: an old meter asked for alone needs its rows
        ownRows: true,
      }),
    );
  }

  places(siteId: string, signal: AbortSignal): Promise<PlaceLink[]> {
    return withQuerySignal(signal, async () => {
      const stored = await this.replacements.list(siteId);
      return stored === 'not_available' ? [] : stored.filter((l) => !l.undoneAt);
    });
  }

  countersOf(meters: readonly string[], tagKey: string, signal: AbortSignal): Promise<string[]> {
    return withQuerySignal(signal, async () => {
      const found = await this.history.findTags(meters.map((d) => [d, tagKey] as const));
      // newest first, so that the units are judged against the newest counter, as the screens do
      const counters = meters.flatMap(
        (d) => found.find((t) => t.device_id === d && t.is_counter) ?? [],
      );
      const newest = counters[0];
      if (!newest) return [];
      const counting = metersWithCounter({ key: tagKey, unit: newest.unit, members: counters });
      return counters
        .filter((t) => t.unit && NODE_ENERGY_COUNTER_UNITS[t.unit] && counting.has(t.device_id))
        .map((t) => t.device_id);
    });
  }

  deviceEnergy(
    q: Parameters<ReportDataPorts['deviceEnergy']>[0],
    signal: AbortSignal,
  ): Promise<{ device: NodeEnergyDevice | null; warnings: string[]; reason?: MissingReason }> {
    return withQuerySignal(signal, async () => {
      try {
        const r = await this.energy.nodeEnergy({
          siteId: q.siteId,
          tagKey: COST_ENERGY_TAG,
          from: q.from,
          to: q.to,
          grain: q.grain,
          deviceIds: [q.deviceId],
          places: true,
        });
        const reason = r.devices[0] ? undefined : setupReasonOfWarnings(r.warnings);
        return {
          device: r.devices[0] ?? null,
          warnings: r.warnings,
          ...(reason ? { reason } : {}),
        };
      } catch (e) {
        // A meter without a kWh counter is not an error (the service answers 404 or 400 for it): its setup is
        // incomplete, never "communication lost" (owner answer 22)
        if (e instanceof NotFoundException || e instanceof BadRequestException)
          return {
            device: null,
            warnings: [`Meter "${q.deviceId}": ${e.message}`],
            ...(setupReasonOfError(e.message) ? { reason: setupReasonOfError(e.message)! } : {}),
          };
        throw e;
      }
    });
  }

  energyAverage(
    q: Parameters<ReportDataPorts['energyAverage']>[0],
    signal: AbortSignal,
  ): Promise<AverageBasis> {
    return withQuerySignal(signal, async () => {
      try {
        return await this.average.average(
          {
            siteId: q.siteId,
            deviceIds: q.deviceIds,
            tagKey: COST_ENERGY_TAG,
            from: new Date(q.from),
            to: new Date(q.to),
            unit: q.unit,
            places: true,
          },
          q.now,
        );
      } catch (e) {
        // too big for one report: the plain words, a 422 like the other report refusals
        if (e instanceof EnergyAverageTooBigException) throw new ReportError(e.message, 422);
        throw e;
      }
    });
  }

  stats(
    deviceId: string,
    keys: string[],
    from: Date,
    to: Date,
    signal: AbortSignal,
  ): Promise<{ stats: PortStatEntry[] }> {
    return withQuerySignal(signal, async () => {
      const r = await this.statsService.stats(deviceId, keys, from, to);
      return {
        stats: r.stats.map((s) => ({ key: s.key, unit: s.unit, max: s.max, maxAt: s.maxAt })),
      };
    });
  }

  bucketPeaks(
    q: Parameters<ReportDataPorts['bucketPeaks']>[0],
    signal: AbortSignal,
  ): Promise<PortStatEntry[][][]> {
    return withQuerySignal(signal, () =>
      this.statsService.bucketMax(q.deviceIds, q.keys, q.windows),
    );
  }

  cost(q: Parameters<ReportDataPorts['cost']>[0], signal: AbortSignal): Promise<CostResponse> {
    return withQuerySignal(signal, () =>
      this.costService.cost({ nodeIds: q.nodeIds, from: q.from, to: q.to, grain: 'total' }),
    );
  }

  siteSettings(siteId: string, signal: AbortSignal): ReturnType<ReportDataPorts['siteSettings']> {
    return withQuerySignal(signal, async () => {
      const s = await this.settings.getSite(siteId);
      return {
        contractMdiKw: s.contractMdiKw,
        emissionFactorKgPerKwh: s.emissionFactorKgPerKwh,
        pfAlarmMin: s.pfAlarmMin,
        mdiAlarmPct: s.mdiAlarmPct,
      };
    });
  }

  availability(
    q: { siteId: string; from: Date; to: Date },
    signal: AbortSignal,
  ): Promise<AvailabilityRow[]> {
    return withQuerySignal(signal, async () => {
      const r = await this.health.summary({ siteId: q.siteId, from: q.from, to: q.to });
      return r.devices
        .filter((d): d is typeof d & { pct: number } => d.pct !== null)
        .map((d) => ({ id: d.id, pct: d.pct, lastGood: d.lastGood }));
    });
  }

  liveStatus(siteId: string, signal: AbortSignal): Promise<DeviceLiveStatus[]> {
    return withQuerySignal(signal, async () => {
      // Role 'viewer': the report shows the connection id only, never an endpoint.
      const t = await this.topology.get(siteId, 'viewer');
      return t.connections.flatMap((c) =>
        c.devices.map((d) => ({
          id: d.id,
          gateway: c.id,
          online: d.online,
          lastSeen: d.lastSeen,
        })),
      );
    });
  }

  alarmPage(
    q: { siteId: string; from: Date; to: Date; deviceIds?: string[]; after: unknown },
    signal: AbortSignal,
  ): Promise<AlarmPage> {
    return withQuerySignal(signal, async () => {
      const page = await this.alarms.list(q.siteId, {
        view: 'all',
        shelved: 'include',
        startedFrom: q.from,
        startedTo: q.to,
        ...(q.deviceIds ? { deviceIds: q.deviceIds } : {}),
        limit: ALARM_LIST_MAX,
        ...(q.after ? { after: q.after as NonNullable<AlarmListFilter['after']> } : {}),
      });
      const items: AlarmRow[] = page.items.map((r) => {
        const type = alarmType(r);
        return {
          id: r.id,
          deviceId: r.deviceId,
          priority: r.priority,
          state: r.state,
          startedAt: r.startedAt,
          acknowledgedAt: r.acknowledgedAt,
          shelvedUntil: r.shelvedUntil,
          suppressed: r.suppressed,
          type,
          message: alarmMessage(r, type),
        };
      });
      return { items, next: page.next };
    });
  }
}
