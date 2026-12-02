import { EventsQuery, Grain, TrendQuery } from './dto';

export interface DeviceRecord {
  id: string;
  name: string;
  template: string;
  unit_id: number;
  connection: string;
  enabled: boolean;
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
  abstract energy(tagIds: number[], from: Date, to: Date, grain: Grain): Promise<EnergyRecord[]>;
  /**
   * Newest row per tag from `sample` and `counter_reading`, looking back at most `lookbackDays`.
   * Restricted to one device when deviceId is given. Tags without a recent row are absent.
   */
  abstract latest(deviceId: string | null, lookbackDays: number): Promise<LatestRecord[]>;
  /** Returns up to query.limit + 1 rows, newest first, so the caller can detect a next page. */
  abstract events(query: EventsQuery): Promise<EventRecord[]>;
}
