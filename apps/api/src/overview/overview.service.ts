import {
  SITE_TIMEZONE,
  counterKwhFactor,
  counterToKwh,
  productionDayAt,
  type ProductionDay,
  metersBefore,
} from '@qtech-ems/contracts';
import { Inject, Injectable, Optional, NotFoundException } from '@nestjs/common';
import { AppConfig, DEFAULT_ONLINE_THRESHOLD_S } from '../config';
import { APP_CONFIG } from '../db/db.service';
import {
  EnergyRecord,
  HistoryRepository,
  LatestRecord,
  lastSeenMs,
} from '../history/history.repository';
import { MeterReplacementRepository } from '../app-db/meter-replacement.repositories';
import { findPlaceTags, placeEnergy, placeLinks } from '../history/place-energy';
import { ProductionCalendarService } from '../production-calendar/production-calendar.service';

/** How far back "latest" looks for a row per tag. */
export const LATEST_LOOKBACK_DAYS = 3;
/** The counter tag whose production-day energy is shown as today_kwh (the day runs from the site's day start, F-1). */
export const TODAY_ENERGY_TAG = 'e_act_del';
const HOUR_MS = 3_600_000;

export interface LatestValueDto {
  key: string;
  unit: string | null;
  value: number | null;
  quality: number;
  time: string;
}

export interface DeviceLatestDto {
  device_id: string;
  values: LatestValueDto[];
}

export interface OverviewDeviceDto {
  id: string;
  name: string;
  online: boolean;
  last_seen: string | null;
  values: Record<
    string,
    { value: number | null; quality: number; time: string; unit: string | null }
  >;
  today_kwh: number | null;
  today_complete: boolean;
}

export interface OverviewDto {
  generated_at: string;
  devices: OverviewDeviceDto[];
}

const toValue = (r: LatestRecord): LatestValueDto => ({
  key: r.key,
  unit: r.unit,
  value: r.value,
  quality: r.quality,
  time: r.time.toISOString(),
});

@Injectable()
export class OverviewService {
  private readonly thresholdMs: number;

  constructor(
    private readonly repo: HistoryRepository,
    @Inject(APP_CONFIG) config: AppConfig,
    private readonly calendar: ProductionCalendarService,
    @Optional() private readonly replacements?: MeterReplacementRepository,
  ) {
    this.thresholdMs = (config.onlineThresholdS ?? DEFAULT_ONLINE_THRESHOLD_S) * 1000;
  }

  async latest(deviceId: string): Promise<DeviceLatestDto> {
    if (!(await this.repo.getDevice(deviceId))) {
      throw new NotFoundException(`device "${deviceId}" not found`);
    }
    const rows = await this.repo.latest(deviceId, LATEST_LOOKBACK_DAYS);
    return { device_id: deviceId, values: rows.map(toValue) };
  }

  async overview(now: Date = new Date()): Promise<OverviewDto> {
    const devices = await this.repo.listDevices();
    const ids = devices.map((d) => d.id);
    const [rows, today, lastGoodRows] = await Promise.all([
      this.repo.latest(null, LATEST_LOOKBACK_DAYS),
      this.todayEnergy(ids, now),
      this.repo.lastGoodReadings(ids),
    ]);
    const stored = new Map(lastGoodRows.map((r) => [r.device_id, r]));
    const byDevice = new Map<string, LatestRecord[]>();
    for (const r of rows) {
      const list = byDevice.get(r.device_id) ?? [];
      list.push(r);
      byDevice.set(r.device_id, list);
    }
    return {
      generated_at: now.toISOString(),
      devices: devices.map((d) => {
        const recs = byDevice.get(d.id) ?? [];
        let lastGood = 0;
        const values: OverviewDeviceDto['values'] = {};
        for (const r of recs) {
          values[r.key] = {
            value: r.value,
            quality: r.quality,
            time: r.time.toISOString(),
            unit: r.unit,
          };
          if (r.quality === 0) lastGood = Math.max(lastGood, r.time.getTime());
        }
        // A meter with no current good value reports no energy (whatever a stray ems_energy row says). This
        // looks at the current rows only, never at the stored last-good time.
        const t = lastGood > 0 ? today.get(d.id) : undefined;
        const seen = lastSeenMs(lastGood, stored.get(d.id));
        return {
          id: d.id,
          name: d.name,
          online: lastGood > 0 && now.getTime() - lastGood <= this.thresholdMs,
          last_seen: seen > 0 ? new Date(seen).toISOString() : null,
          values,
          today_kwh: t?.kwh ?? null,
          today_complete: t?.complete ?? false,
        };
      }),
    };
  }

  /**
   * Energy of the active-energy-delivered counter for the running production day of the device's site (ems_energy).
   * The day runs from the site's day start (default 06:00) to the next one, so "today" and its label say so.
   */
  private async todayEnergy(
    deviceIds: string[],
    now: Date,
  ): Promise<Map<string, { kwh: number; complete: boolean }>> {
    const out = new Map<string, { kwh: number; complete: boolean }>();
    if (deviceIds.length === 0) return out;
    // the current meter of a place means the place with its replaced meters (F-11, R5-2)
    const links = await placeLinks(this.replacements);
    const tags = (
      await findPlaceTags(
        this.repo,
        links,
        deviceIds.map((d) => [d, TODAY_ENERGY_TAG] as const),
      )
    ).filter((t) => t.is_counter && counterKwhFactor(t.unit) !== null);
    if (tags.length === 0) return out;
    const days = await this.calendar.todayByDevice(now.getTime());
    const fallback = productionDayAt([], SITE_TIMEZONE, now.getTime());
    // one query per distinct production day (normally one: every site on the same day start)
    const groups = new Map<string, { day: ProductionDay; tags: typeof tags }>();
    for (const t of tags) {
      const day = days.get(t.device_id) ?? fallback;
      // the hourly rollups can only cut a day that starts and ends on a whole hour; a half-hour day start needs
      // 15-minute data (a later PR), so such a device shows no energy for today rather than a wrong figure
      if (day.start % HOUR_MS !== 0 || day.end % HOUR_MS !== 0) continue;
      const key = `${day.start}-${day.end}`;
      const g = groups.get(key) ?? { day, tags: [] };
      g.tags.push(t);
      groups.set(key, g);
    }
    // an old meter asked together with its place is already in that place's figure
    const answered = new Set(tags.flatMap((t) => metersBefore(t.device_id, links)));
    for (const g of groups.values()) {
      // hour grain: a production day is not a Karachi calendar day, so the day grain would split it in two
      const rows = await placeEnergy(
        this.repo,
        links,
        g.tags,
        links.length > 0 ? await this.repo.listDevices() : [],
        new Date(g.day.start),
        new Date(g.day.end),
        'hour',
      );
      // hours that have run for at least one whole minute (a new hour needs a minute of data before its row can be
      // complete, so it does not flag the day incomplete in its first minute): each needs a complete row
      const elapsed = Math.min(now.getTime(), g.day.end) - g.day.start;
      const hours = elapsed < 60_000 ? 0 : Math.floor((elapsed - 60_000) / HOUR_MS) + 1;
      const byTag = new Map<number, EnergyRecord[]>();
      for (const r of rows) byTag.set(r.tag_id, [...(byTag.get(r.tag_id) ?? []), r]);
      for (const t of g.tags) {
        if (answered.has(t.device_id)) continue;
        const mine = (byTag.get(t.id) ?? []).filter((r) => r.energy !== null);
        if (mine.length === 0) continue;
        const raw = mine.reduce((a, r) => a + Number(r.energy), 0);
        out.set(t.device_id, {
          kwh: counterToKwh(t.unit, raw) ?? 0,
          complete: mine.length >= hours && mine.every((r) => r.complete),
        });
      }
    }
    return out;
  }
}
