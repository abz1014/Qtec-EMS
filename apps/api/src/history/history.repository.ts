import { EventsQuery, Grain, TrendQuery } from './dto';

export interface DeviceRecord {
  id: string;
  name: string;
  template: string;
  unit_id: number;
  connection: string;
  enabled: boolean;
  /** Retirement date of a retired (disabled) device; null/absent = none known (C-4, OD-05). */
  retired_at?: Date | null;
}

export interface TagRecord {
  key: string;
  unit: string | null;
  is_counter: boolean;
  meta: Record<string, unknown>;
}

/** Minimal tag lookup result used by the trend endpoint. */
export interface TagRef {
  id: number;
  unit: string | null;
}

/** Tag lookup result for a (device, key) pair, used by the energy endpoint. */
export interface TagInfo {
  id: number;
  device_id: string;
  key: string;
  unit: string | null;
  is_counter: boolean;
  /** `tag.meta.counter_factor`: what one register step is in the stored unit (decimal string, null = 1). */
  counter_factor: string | null;
}

export type TrendResolution = '1m' | '1h' | '1d';

export interface TrendRecord {
  ts: Date;
  avg: number | null;
  min: number | null;
  max: number | null;
  n_good: string;
  resolution: TrendResolution;
}

export interface EnergyRecord {
  tag_id: number;
  ts: Date;
  energy: string | null;
  n_ok: string;
  n_gap: string;
  n_reset: string;
  minutes: string;
  expected_minutes: string;
  complete: boolean;
}

/** The time a tag counts for: from `start`, up to (not including) `end`. */
export interface MeterBounds {
  start?: Date;
  end?: Date;
}

/** One hour's data time over several tags (B-1): the largest covered minutes of any tag, and the estimated ones in it. */
export interface DataHourRecord {
  ts: Date;
  /** Minutes covered, at most the part of the hour inside the window. */
  minutes: number;
  /** Estimated (gap) minutes among them. */
  estimated: number;
}

/** Energy of gaps over 7 days (in the tag's counter unit), by the end reading of the gap (C-2, owner answer 172). */
export interface UnallocatedRecord {
  tag_id: number;
  energy: string;
}

/** One minute of the summed demand counters (F-2): see `HistoryRepository.demandMinutes`. */
export interface DemandMinuteRecord {
  /** Start of the minute, epoch ms. */
  ms: number;
  kwh: number;
  n_ok: number;
}

export interface EventRecord {
  id: string;
  /** UTC with microsecond precision, so (time, id) cursors are exact. */
  time: string;
  device_id: string | null;
  kind: string;
  detail: unknown;
}

/** Newest stored row of one tag (analog `sample` or `counter_reading`). */
export interface LatestRecord {
  device_id: string;
  key: string;
  unit: string | null;
  is_counter: boolean;
  /** NULL when the quality is not good. Counters are converted to a JS number. */
  value: number | null;
  /** 0 good, 2 comm_fail, 3 bad_value, 4 config_error (1 stale is cache-only). */
  quality: number;
  time: Date;
}

/** Per-device data-health aggregate over `sample_1m` for a time range. */
export interface FirstSampleRecord {
  device_id: string;
  first_bucket: Date;
}

export interface DataHealthRecord {
  device_id: string;
  /** Count of (analog tag, minute) slots with n_good > 0. Minutes without a row are not counted. */
  good_slots: number;
  /** Newest minute bucket with n_good > 0 inside the range, or null when there was none. */
  last_good: Date | null;
}

/** Number of analog (non-counter) tags of one enabled device. */
export interface AnalogTagCount {
  device_id: string;
  tags: number;
  /** When the device was last turned on (device.enabled_at, migration 0022); null = not known (older devices). */
  enabled_at?: Date | null;
}

/** The collector's sign of life (collector_heartbeat, migration 0022; plan item F-17). */
export interface CollectorStatusRecord {
  /** The database clock now: every time compared in the data-health rule is a database time. */
  db_now: Date;
  /** The collector's first ever start; null when it has never written a heartbeat. */
  first_started_at: Date | null;
  /** Seconds since its last beat, by the database clock; null when it has never written a heartbeat. */
  beat_age_s: number | null;
}

/** The last minute with a good reading per device (analog tags only). */
export interface LastGoodRecord {
  device_id: string;
  last_bucket: Date;
}

/**
 * Data access for the read-only API. Services depend on this abstract class (it doubles as the
 * Nest injection token) and never on a database driver. One implementation exists per DB_ENGINE.
 */
export abstract class HistoryRepository {
  abstract listDevices(): Promise<DeviceRecord[]>;
  /** Returns null when the device does not exist. */
  abstract getDevice(id: string): Promise<DeviceRecord | null>;
  abstract listTags(deviceId: string): Promise<TagRecord[]>;
  /** Returns null when the tag does not exist on the device. */
  abstract findTag(deviceId: string, key: string): Promise<TagRef | null>;
  /** Resolves (deviceId, tagKey) pairs; pairs that do not exist are simply absent from the result. */
  abstract findTags(pairs: ReadonlyArray<readonly [string, string]>): Promise<TagInfo[]>;
  abstract trend(
    tagId: number,
    from: Date,
    to: Date,
    maxPoints: TrendQuery['maxPoints'],
  ): Promise<TrendRecord[]>;
  /** `bounds`: the link times of replaced meters (F-11, R5-2); they take the place of a retirement date. */
  abstract energy(
    tagIds: number[],
    from: Date,
    to: Date,
    grain: Grain,
    bounds?: ReadonlyMap<number, MeterBounds>,
  ): Promise<EnergyRecord[]>;
  /**
   * The hours of [from, to) that have energy on at least one of the tags, with the data minutes of the best tag (the
   * hour-grain `energy` rows reduced to one row per hour inside the database, B-1). Same retirement cut as `energy`.
   */
  abstract dataHours(tagIds: number[], from: Date, to: Date): Promise<DataHourRecord[]>;
  /**
   * Energy of gaps longer than 7 days whose end reading lies in [from, to), per tag: in no energy bucket (migration
   * 0021, C-2). Engines without the table return nothing.
   */
  unallocated(
    _tagIds: number[],
    _from: Date,
    _to: Date,
    _bounds?: ReadonlyMap<number, MeterBounds>,
  ): Promise<UnallocatedRecord[]> {
    return Promise.resolve([]);
  }
  /**
   * Per minute of [from, to): the energy in kWh summed over the given counter tags (each converted with its own
   * factor) and how many of those tags had an OK reading for that minute (energy_1m status 0; a gap, reset or missing
   * minute is not counted, F-2). A minute with no row at all is absent. Engines without energy_1m return nothing.
   */
  demandMinutes(
    _tagIds: number[],
    _kwhFactors: number[],
    _from: Date,
    _to: Date,
  ): Promise<DemandMinuteRecord[]> {
    return Promise.resolve([]);
  }
  /** The time of the first good reading of any of these counter tags; null when there is none. */
  firstCounterReading(_tagIds: number[]): Promise<Date | null> {
    return Promise.resolve(null);
  }
  /**
   * Newest row per tag from `sample` and `counter_reading`, looking back at most `lookbackDays`.
   * Restricted to one device when deviceId is given. Tags without a recent row are absent.
   */
  abstract latest(deviceId: string | null, lookbackDays: number): Promise<LatestRecord[]>;
  /** Returns up to query.limit + 1 rows, newest first, so the caller can detect a next page. */
  abstract events(query: EventsQuery): Promise<EventRecord[]>;
  /**
   * Events strictly after the position `(afterTime, afterId)`, oldest first, for the alarm engine's event poll
   * (B1.6). `afterTime` is the microsecond-exact UTC string of an earlier `EventRecord.time`, so no event is skipped
   * or repeated. `kinds` empty = every kind. At most `limit` rows (default 500, capped at 1000).
   *
   * Portable shape; T-SQL for a future MSSQL history repository (`event` keeps `(id, time)` as its key):
   *
   *   SELECT TOP (@limit) id, time, device_id, kind, detail FROM event
   *    WHERE (time > @after_time OR (time = @after_time AND id > @after_id))
   *      AND (@no_kinds = 1 OR kind IN (SELECT value FROM STRING_SPLIT(@kinds, ',')))
   *    ORDER BY time, id;
   */
  abstract eventsSince(
    afterTime: string,
    afterId: string,
    kinds: readonly string[],
    limit?: number,
  ): Promise<EventRecord[]>;
  /**
   * Analog tag count per enabled device, optionally restricted to one site. Devices without
   * analog tags are absent.
   */
  abstract analogTagCounts(siteId: string | null): Promise<AnalogTagCount[]>;
  /** Analog tag count of exactly these devices, enabled or not; devices without analog tags are absent. */
  abstract analogTagCountsOf(
    deviceIds: readonly string[],
  ): Promise<{ device_id: string; tags: number }[]>;
  /**
   * Data health aggregate per device over minute buckets with from <= bucket < to, counting
   * analog tags only. Devices without any row in range may be absent (treated as 0 good slots).
   *
   * Portable SQL shape; T-SQL equivalent for the future MssqlHistoryRepository (device ids passed
   * as a table-valued parameter or `STRING_SPLIT(@ids, ',')`):
   *
   *   SELECT t.device_id,
   *          SUM(CASE WHEN s.n_good > 0 THEN 1 ELSE 0 END) AS good_slots,
   *          MAX(CASE WHEN s.n_good > 0 THEN s.bucket END) AS last_good
   *     FROM sample_1m AS s
   *     JOIN tag AS t ON t.id = s.tag_id
   *    WHERE t.is_counter = 0
   *      AND t.device_id IN (SELECT value FROM STRING_SPLIT(@device_ids, ','))
   *      AND s.bucket >= @from AND s.bucket < @to
   *    GROUP BY t.device_id;
   */
  abstract dataHealth(
    deviceIds: string[],
    from: Date,
    to: Date,
    starts?: ReadonlyMap<string, Date>,
  ): Promise<DataHealthRecord[]>;
  /**
   * Each device's first analog minute row strictly before `before` (any quality, so a meter that reports only bad
   * readings still counts as collecting). Devices with no such row are absent. Data health clips its window to this.
   *
   * T-SQL equivalent:
   *   SELECT t.device_id, MIN(s.bucket) AS first_bucket
   *     FROM sample_1m AS s JOIN tag AS t ON t.id = s.tag_id
   *    WHERE t.is_counter = 0 AND s.bucket < @before
   *      AND t.device_id IN (SELECT value FROM STRING_SPLIT(@device_ids, ','))
   *    GROUP BY t.device_id;
   */
  abstract firstAnalogSamples(deviceIds: string[], before: Date): Promise<FirstSampleRecord[]>;
  /**
   * The stored last minute with a good analog reading per device (`device_last_good`, migration 0026; written by the
   * collector, only forward). A device with none stored is absent. SQL Server is frozen at version 15: no twin.
   */
  abstract lastGoodReadings(deviceIds: string[]): Promise<LastGoodRecord[]>;
  /**
   * The database clock and the collector's heartbeat (first_started_at and beat_age_s are null when the collector
   * has never written one: no collector yet, or one older than migration 0022).
   *
   * T-SQL equivalent (not built: SQL Server is frozen at version 15):
   *   SELECT SYSUTCDATETIME() AS db_now, h.first_started_at, DATEDIFF(second, h.beat_at, SYSUTCDATETIME()) AS beat_age_s
   *     FROM (SELECT 1 AS one) x LEFT JOIN collector_heartbeat h ON 1 = 1;
   */
  abstract collectorStatus(): Promise<CollectorStatusRecord>;
}

/**
 * The newest time a meter is known to have sent a good reading: the newer of the good value among its current
 * rows (`currentMs`, 0 when the newest row of every tag is a failed read) and the stored `device_last_good`
 * time. 0 only when neither exists. It says when the meter was last seen, not that it is answering now.
 */
export function lastSeenMs(currentMs: number, stored: LastGoodRecord | undefined): number {
  return Math.max(currentMs, stored ? stored.last_bucket.getTime() : 0);
}
