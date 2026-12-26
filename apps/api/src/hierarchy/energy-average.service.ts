import { BadRequestException, Inject, Injectable, Optional } from '@nestjs/common';
import {
  averageBasis,
  type AverageBasis,
  type AverageUnit,
  type HourCell,
} from '@qtech-ems/contracts';
import { DEFAULT_MAX_REPORT_METER_DAYS, type AppConfig } from '../config';
import { APP_CONFIG } from '../db/db.service';
import { HierarchyRepository } from '../app-db/app.repositories';
import { FIVE_YEARS_MS, QueryReader } from '../common/query-reader';
import { ProductionCalendarService } from '../production-calendar/production-calendar.service';
import { NodeEnergyService } from './node-energy.service';

const UNITS: readonly AverageUnit[] = ['hour', 'day', 'month'];
const MAX_DEVICES = 500;
const DAY_MS = 86_400_000;
/** The request is bigger than the cap: the same plain words everywhere (screen, PDF, Excel); `details.code` tells the web. */
export const TOO_BIG_CODE = 'too_big';
export const TOO_BIG_MESSAGE =
  'This selection is too big for one report. Choose a shorter period or fewer areas.';

export class EnergyAverageTooBigException extends BadRequestException {
  constructor() {
    super({ message: TOO_BIG_MESSAGE, details: { code: TOO_BIG_CODE } });
  }
}

export const AVERAGE_TAG = 'e_act_del';

export interface EnergyAverageQuery {
  siteId?: string;
  tagKey?: string;
  deviceIds: string[];
  from: Date;
  to: Date;
  unit: AverageUnit;
  /** The time the report is made (default: now); the running period is counted to it. */
  now?: Date;
  /** See `NodeEnergyQuery.places`. */
  places?: boolean;
}

export function parseEnergyAverageQuery(q: Record<string, unknown>): EnergyAverageQuery {
  const r = new QueryReader(q);
  const siteId = r.id('siteId', false);
  const tagKey = r.id('tagKey', false);
  const deviceIds = r.idList('deviceId', MAX_DEVICES, true);
  const from = r.instant('from', true);
  const to = r.instant('to', true);
  const unit = r.oneOf('unit', UNITS, true);
  const now = r.instant('now', false);
  r.range(from, to, FIVE_YEARS_MS, '5 years');
  r.done();
  return {
    siteId,
    ...(tagKey ? { tagKey } : {}),
    deviceIds,
    from: from!,
    to: to!,
    unit: unit!,
    ...(now ? { now } : {}),
  };
}

/**
 * B-1: the time with data an average divides by (`averageBasis` in the contracts; owner answers 2 and 2a to 2c),
 * counted where the data is, so a long period never sends its hour rows to the browser or even to this process: the
 * database reduces the selected meters' hour-grain energy to one row per hour (the best meter's covered minutes, the
 * union rule of `dataMinutesByHour`), and the contracts count the production days or months from those hours.
 */
@Injectable()
export class EnergyAverageService {
  /** A request above this (meters x days) gets a plain 400 instead of a long read (MAX_REPORT_METER_DAYS). */
  private readonly maxMeterDays: number;

  constructor(
    private readonly energy: NodeEnergyService,
    private readonly calendar: ProductionCalendarService,
    private readonly hierarchy: HierarchyRepository,
    @Optional() @Inject(APP_CONFIG) config?: AppConfig,
  ) {
    this.maxMeterDays = config?.maxReportMeterDays ?? DEFAULT_MAX_REPORT_METER_DAYS;
  }

  async average(q: EnergyAverageQuery, at?: number): Promise<AverageBasis> {
    const now = at ?? q.now?.getTime() ?? Date.now();
    const siteId = q.siteId ?? (await this.soleSite());
    await this.checkRequest(siteId, q);
    const cut = await this.calendar.calendarOf(siteId);
    const from = q.from.getTime();
    const to = q.to.getTime();
    // the running period counts to the time of the call; nothing later has data
    const end = Math.min(to, now);
    const hours =
      end > from && q.deviceIds.length > 0
        ? await this.energy.dataHours({
            tagKey: q.tagKey ?? AVERAGE_TAG,
            deviceIds: q.deviceIds,
            from: q.from,
            to: new Date(end),
            ...(q.places ? { places: true } : {}),
          })
        : [];
    // the hours of the best meter of each hour are one "meter": counting them is the union of the meters' hours
    const cells = new Map<number, HourCell>(
      hours.map((h) => [
        h.ts.getTime(),
        { value: 1, minutes: h.minutes, estimatedMinutes: h.estimated },
      ]),
    );
    return averageBasis({
      unit: q.unit,
      meters: [cells],
      from,
      to,
      now,
      cut: { rules: cut.rules, timeZone: cut.timeZone },
    });
  }

  /** Every meter must belong to the site (an unknown one, or one of another site, is a 400) and the request must be of a sane size. */
  private async checkRequest(siteId: string, q: EnergyAverageQuery): Promise<void> {
    const own = new Set((await this.hierarchy.listSiteDevices(siteId)).map((d) => d.id));
    const stray = q.deviceIds.find((id) => !own.has(id));
    if (stray !== undefined)
      throw new BadRequestException(`meter "${stray}" does not belong to site "${siteId}"`);
    const days = Math.ceil((q.to.getTime() - q.from.getTime()) / DAY_MS);
    if (q.deviceIds.length * days > this.maxMeterDays) throw new EnergyAverageTooBigException();
  }

  private async soleSite(): Promise<string> {
    const ids = await this.hierarchy.listSiteIds();
    if (ids.length !== 1) throw new BadRequestException('siteId is required');
    return ids[0]!;
  }
}
