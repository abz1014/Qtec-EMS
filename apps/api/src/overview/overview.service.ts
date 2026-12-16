import { counterKwhFactor, counterToKwh } from '@qtech-ems/contracts';
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { AppConfig, DEFAULT_ONLINE_THRESHOLD_S } from '../config';
import { APP_CONFIG } from '../db/db.service';
import { HistoryRepository, LatestRecord } from '../history/history.repository';

/** How far back "latest" looks for a row per tag. */
export const LATEST_LOOKBACK_DAYS = 3;
/** The counter tag whose Asia/Karachi-day energy is shown as today_kwh. */
export const TODAY_ENERGY_TAG = 'e_act_del';
const KARACHI_OFFSET_MS = 5 * 3_600_000; // Asia/Karachi is UTC+5 with no DST
const DAY_MS = 86_400_000;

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

/** Start of the Asia/Karachi calendar day containing `now` (as a UTC instant). */
export function karachiDayStart(now: Date): Date {
  const local = now.getTime() + KARACHI_OFFSET_MS;
  return new Date(Math.floor(local / DAY_MS) * DAY_MS - KARACHI_OFFSET_MS);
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
    const [rows, today] = await Promise.all([
      this.repo.latest(null, LATEST_LOOKBACK_DAYS),
      this.todayEnergy(
        devices.map((d) => d.id),
        now,
      ),
    ]);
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
        // A meter with no good reading has never connected: it measures nothing, so it reports no energy
        // (whatever a stray ems_energy row says) and the web shows it as "not measured".
        const t = lastGood > 0 ? today.get(d.id) : undefined;
        return {
          id: d.id,
          name: d.name,
          online: lastGood > 0 && now.getTime() - lastGood <= this.thresholdMs,
          last_seen: lastGood > 0 ? new Date(lastGood).toISOString() : null,
          values,
          today_kwh: t?.kwh ?? null,
          today_complete: t?.complete ?? false,
        };
      }),
    };
  }

  /** Energy of the active-energy-delivered counter for the current Asia/Karachi day (ems_energy). */
  private async todayEnergy(
    deviceIds: string[],
    now: Date,
  ): Promise<Map<string, { kwh: number; complete: boolean }>> {
    const out = new Map<string, { kwh: number; complete: boolean }>();
    if (deviceIds.length === 0) return out;
    const tags = (
      await this.repo.findTags(deviceIds.map((d) => [d, TODAY_ENERGY_TAG] as const))
    ).filter((t) => t.is_counter && counterKwhFactor(t.unit) !== null);
    if (tags.length === 0) return out;
    const from = karachiDayStart(now);
    const to = new Date(from.getTime() + DAY_MS);
    const rows = await this.repo.energy(
      tags.map((t) => t.id),
      from,
      to,
      'day',
    );
    const deviceOf = new Map(tags.map((t) => [t.id, t.device_id]));
    const unitOf = new Map(tags.map((t) => [t.id, t.unit]));
    for (const r of rows) {
      const dev = deviceOf.get(r.tag_id);
      if (dev === undefined || r.energy === null) continue;
      out.set(dev, {
        kwh: counterToKwh(unitOf.get(r.tag_id), Number(r.energy)) ?? 0,
        complete: r.complete,
      });
    }
    return out;
  }
}
