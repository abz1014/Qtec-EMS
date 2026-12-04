import { Injectable } from '@nestjs/common';
import {
  CostQuerySchema,
  isTariffConfigured,
  TariffDocSchema,
  type CostResponse,
  type TariffDoc,
} from '@qtech-ems/contracts';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { AuthedRequest } from '../auth/auth.guard';
import { FIVE_YEARS_MS, QueryReader } from '../common/query-reader';
import { HierarchyService } from '../hierarchy/hierarchy.service';
import { NodeEnergyService } from '../hierarchy/node-energy.service';
import { MAX_HOUR_SPAN_MS } from '../history/dto';
import { StatsService } from '../history/stats.service';
import { SystemSettingsService } from '../settings/system-settings.service';
import { computeCost, monthSegments, type CostHour, type MonthPeaks } from './cost.calc';
import { resolveCostDevices } from './cost.sources';

export const COST_ENERGY_TAG = 'e_act_del';
/** Demand keys in order of preference (meter demand register, its peak register, instantaneous power). */
export const COST_DEMAND_KEYS = ['p_dmd_present', 'p_dmd_peak', 'p_total'] as const;
const MAX_NODES = 50;

export interface CostQueryParsed {
  nodeIds: string[];
  from: Date;
  to: Date;
  grain: 'day' | 'month' | 'total';
}

export function parseCostQuery(q: Record<string, unknown>): CostQueryParsed {
  const r = new QueryReader(q);
  const nodeIds = r.idList('nodeIds', MAX_NODES, false);
  const from = r.instant('from', true);
  const to = r.instant('to', true);
  r.range(from, to, FIVE_YEARS_MS, '5 years');
  const grainRaw = q.grain === undefined || q.grain === '' ? 'total' : q.grain;
  const grain = CostQuerySchema.shape.grain.safeParse(grainRaw);
  if (!grain.success) r.fail('grain must be one of day, month, total');
  r.done();
  return { nodeIds, from: from!, to: to!, grain: grain.data! };
}

/** Demand value to kW. A tag without a unit is taken as kW. */
export function toKw(v: number, unit: string | null): number | null {
  switch (unit) {
    case null:
    case 'kW':
    case 'kw':
      return v;
    case 'W':
    case 'w':
      return v / 1000;
    case 'MW':
    case 'mw':
      return v * 1000;
    default:
      return null;
  }
}

@Injectable()
export class CostService {
  constructor(
    private readonly settings: SystemSettingsService,
    private readonly hierarchy: HierarchyService,
    private readonly energy: NodeEnergyService,
    private readonly stats: StatsService,
  ) {}

  getTariff(): Promise<TariffDoc> {
    return this.settings.get('tariff_doc');
  }

  /** Validate (400 with the zod path), store as `tariff_doc` and audit `tariff_update`. */
  async setTariff(body: unknown, req: AuthedRequest): Promise<TariffDoc> {
    const parsed = TariffDocSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(
        parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '),
      );
    }
    return this.settings.set('tariff_doc', parsed.data, req, 'tariff_update');
  }

  async cost(q: CostQueryParsed): Promise<CostResponse> {
    const tariff = await this.getTariff();
    const from = q.from.getTime();
    const to = q.to.getTime();
    if (!isTariffConfigured(tariff)) {
      return computeCost({
        tariff,
        from,
        to,
        grain: q.grain,
        hours: [],
        hasEnergy: false,
        peaks: new Map(),
      });
    }

    const warnings: string[] = [];
    const siteId = await this.hierarchy.resolveSite(undefined);
    const state = await this.hierarchy.get(siteId);
    if (q.nodeIds.length > 0) {
      const missing = q.nodeIds.find((id) => !state.nodes.some((n) => n.id === id));
      if (missing) throw new NotFoundException(`node "${missing}" not found`);
    }
    const sel = resolveCostDevices(state.nodes, state.retired, q.nodeIds);
    if (sel.droppedIds.length > 0) {
      warnings.push(
        `Nodes ${sel.droppedIds.join(', ')} are inside another selected node and were not added again`,
      );
    }
    if (sel.deviceIds.length === 0) warnings.push('The selection has no active meter');

    const { hours, hasEnergy, incomplete } = await this.hourlyEnergy(
      sel.deviceIds,
      q.from,
      q.to,
      warnings,
    );
    if (incomplete) warnings.push('Energy data is incomplete for part of the period');
    const peaks = await this.monthPeaks(sel.deviceIds, from, to, warnings);
    return computeCost({ tariff, from, to, grain: q.grain, hours, hasEnergy, peaks, warnings });
  }

  /** Hourly kWh summed over the devices, in windows of at most 62 days (the hour-grain limit). */
  private async hourlyEnergy(deviceIds: string[], from: Date, to: Date, warnings: string[]) {
    const sums = new Map<number, number>();
    let hasEnergy = false;
    let incomplete = false;
    for (const deviceId of deviceIds) {
      for (let s = from.getTime(); s < to.getTime(); s += MAX_HOUR_SPAN_MS) {
        const e = Math.min(s + MAX_HOUR_SPAN_MS, to.getTime());
        try {
          const r = await this.energy.nodeEnergy({
            tagKey: COST_ENERGY_TAG,
            from: new Date(s),
            to: new Date(e),
            grain: 'hour',
            deviceIds: [deviceId],
          });
          for (const w of r.warnings) warnings.push(w);
          for (const b of r.devices[0]?.series ?? []) {
            if (b.energy === null) {
              incomplete = true;
              continue;
            }
            const kwh = b.energyKwh ?? Number(b.energy);
            const t = Date.parse(b.ts);
            sums.set(t, (sums.get(t) ?? 0) + kwh);
            hasEnergy = true;
            if (!b.complete) incomplete = true;
          }
        } catch (err) {
          if (err instanceof NotFoundException || err instanceof BadRequestException) {
            warnings.push(`Meter "${deviceId}": ${err.message}`);
            break;
          }
          throw err;
        }
      }
    }
    const hours: CostHour[] = [...sums].map(([t, kwh]) => ({ t, kwh })).sort((a, b) => a.t - b.t);
    return { hours, hasEnergy, incomplete };
  }

  /**
   * Peak demand per month segment from StatsService. One meter: its peak. Several (a sum selection): the
   * sum of the meter peaks, an upper bound of the coincident peak, reported in a warning.
   */
  private async monthPeaks(
    deviceIds: string[],
    from: number,
    to: number,
    warnings: string[],
  ): Promise<MonthPeaks> {
    const peaks: MonthPeaks = new Map();
    if (deviceIds.length > 1) {
      warnings.push('MDI of a multi-meter selection is the sum of the meter peaks (upper bound)');
    }
    for (const seg of monthSegments(from, to)) {
      let total: number | null = null;
      for (const d of deviceIds) {
        try {
          const st = await this.stats.stats(
            d,
            [...COST_DEMAND_KEYS],
            new Date(seg.s),
            new Date(seg.e),
          );
          const hit = COST_DEMAND_KEYS.map((k) => st.stats.find((x) => x.key === k)).find(
            (x) => x && x.max !== null,
          );
          if (hit && hit.max !== null) {
            const kw = toKw(hit.max, hit.unit);
            if (kw === null)
              warnings.push(`Meter "${d}": demand unit "${hit.unit}" is not W, kW or MW`);
            else total = (total ?? 0) + kw;
          }
        } catch (err) {
          if (!(err instanceof NotFoundException)) throw err;
        }
      }
      peaks.set(seg.monthStart, total);
    }
    return peaks;
  }
}
