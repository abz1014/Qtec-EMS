import { Injectable } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { EventsQuery, Grain } from './dto';
import {
  AnalogTagCount,
  DataHealthRecord,
  FirstSampleRecord,
  DeviceRecord,
  EnergyRecord,
  EventRecord,
  HistoryRepository,
  LatestRecord,
  TagInfo,
  TagRecord,
  TagRef,
  TrendRecord,
} from './history.repository';

const DEVICE_COLUMNS = 'id, name, template, unit_id, connection, enabled';

/** PostgreSQL / TimescaleDB implementation (DB_ENGINE=postgres). */
@Injectable()
export class PgHistoryRepository extends HistoryRepository {
  constructor(private readonly db: DbService) {
    super();
  }

  listDevices(): Promise<DeviceRecord[]> {
    return this.db.query<DeviceRecord>(`SELECT ${DEVICE_COLUMNS} FROM device ORDER BY id`);
  }

  async getDevice(id: string): Promise<DeviceRecord | null> {
    const rows = await this.db.query<DeviceRecord>(
      `SELECT ${DEVICE_COLUMNS} FROM device WHERE id = $1`,
      [id],
    );
    return rows[0] ?? null;
  }

  listTags(deviceId: string): Promise<TagRecord[]> {
    return this.db.query<TagRecord>(
      'SELECT key, unit, is_counter, meta FROM tag WHERE device_id = $1 ORDER BY key',
      [deviceId],
    );
  }

  async findTag(deviceId: string, key: string): Promise<TagRef | null> {
    const rows = await this.db.query<TagRef>(
      'SELECT id, unit FROM tag WHERE device_id = $1 AND key = $2',
      [deviceId, key],
    );
    return rows[0] ?? null;
  }

  findTags(pairs: ReadonlyArray<readonly [string, string]>): Promise<TagInfo[]> {
    return this.db.query<TagInfo>(
      `SELECT t.id, t.device_id, t.key, t.unit, t.is_counter
         FROM unnest($1::text[], $2::text[]) AS p(device_id, key)
         JOIN tag t ON t.device_id = p.device_id AND t.key = p.key`,
      [pairs.map((p) => p[0]), pairs.map((p) => p[1])],
    );
  }

  trend(tagId: number, from: Date, to: Date, maxPoints: number): Promise<TrendRecord[]> {
    return this.db.query<TrendRecord>(
      `SELECT ts, avg, min, max, n_good, resolution
         FROM ems_trend($1::integer, $2::timestamptz, $3::timestamptz, $4::integer)`,
      [tagId, from.toISOString(), to.toISOString(), maxPoints],
    );
  }

  energy(tagIds: number[], from: Date, to: Date, grain: Grain): Promise<EnergyRecord[]> {
    return this.db.query<EnergyRecord>(
      `SELECT tag_id, ts, energy, n_ok, n_gap, n_reset, minutes, expected_minutes, complete
         FROM ems_energy($1::integer[], $2::timestamptz, $3::timestamptz, $4::text)`,
      [tagIds, from.toISOString(), to.toISOString(), grain],
    );
  }

  latest(deviceId: string | null, lookbackDays: number): Promise<LatestRecord[]> {
    // One index probe per tag (PK is (tag_id, time)); the time bound keeps chunk exclusion tight.
    const part = (table: string, counter: boolean): string => `
      SELECT t.device_id, t.key, t.unit, t.is_counter,
             r.value::float8 AS value, r.quality::int AS quality, r.time
        FROM tag t
        CROSS JOIN LATERAL (
          SELECT x.time, x.value, x.quality
            FROM ${table} x
           WHERE x.tag_id = t.id
             AND x.time > now() - make_interval(days => $2::int)
           ORDER BY x.time DESC
           LIMIT 1
        ) r
       WHERE t.is_counter = ${counter} AND ($1::text IS NULL OR t.device_id = $1::text)`;
    return this.db.query<LatestRecord>(
      `${part('sample', false)} UNION ALL ${part('counter_reading', true)} ORDER BY 1, 2`,
      [deviceId, lookbackDays],
    );
  }

  events(q: EventsQuery): Promise<EventRecord[]> {
    const params: unknown[] = [];
    const where: string[] = [];
    const bind = (v: unknown): string => {
      params.push(v);
      return `$${params.length}`;
    };
    if (q.deviceId !== undefined) where.push(`device_id = ${bind(q.deviceId)}`);
    if (q.kind !== undefined) where.push(`kind = ${bind(q.kind)}`);
    if (q.from) where.push(`time >= ${bind(q.from.toISOString())}::timestamptz`);
    if (q.to) where.push(`time < ${bind(q.to.toISOString())}::timestamptz`);
    if (q.cursor) {
      where.push(`(time, id) < (${bind(q.cursor.time)}::timestamptz, ${bind(q.cursor.id)}::uuid)`);
    }
    const limit = bind(q.limit + 1);
    return this.db.query<EventRecord>(
      `SELECT id::text AS id,
              to_char(time AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS time,
              device_id, kind, detail
         FROM event
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY time DESC, id DESC
        LIMIT ${limit}`,
      params,
    );
  }

  eventsSince(
    afterTime: string,
    afterId: string,
    kinds: readonly string[],
    limit = 500,
  ): Promise<EventRecord[]> {
    const cap = Math.min(Math.max(Math.trunc(limit) || 500, 1), 1000);
    return this.db.query<EventRecord>(
      `SELECT id::text AS id,
              to_char(time AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS time,
              device_id, kind, detail
         FROM event
        WHERE (time, id) > ($1::timestamptz, $2::uuid)
          AND (cardinality($3::text[]) = 0 OR kind = ANY($3::text[]))
        ORDER BY time, id
        LIMIT $4`,
      [afterTime, afterId, [...kinds], cap],
    );
  }

  async analogTagCounts(siteId: string | null): Promise<AnalogTagCount[]> {
    const rows = await this.db.query<{ device_id: string; tags: string }>(
      `SELECT d.id AS device_id, count(*) AS tags
         FROM device d JOIN tag t ON t.device_id = d.id
        WHERE d.enabled AND NOT t.is_counter AND ($1::text IS NULL OR d.site_id = $1::text)
        GROUP BY d.id ORDER BY d.id`,
      [siteId],
    );
    return rows.map((r) => ({ device_id: r.device_id, tags: Number(r.tags) }));
  }

  async dataHealth(deviceIds: string[], from: Date, to: Date): Promise<DataHealthRecord[]> {
    if (deviceIds.length === 0) return [];
    // T-SQL equivalent is documented on HistoryRepository.dataHealth.
    const rows = await this.db.query<{
      device_id: string;
      good_slots: string;
      last_good: Date | null;
    }>(
      `SELECT t.device_id,
              SUM(CASE WHEN s.n_good > 0 THEN 1 ELSE 0 END) AS good_slots,
              MAX(CASE WHEN s.n_good > 0 THEN s.bucket END) AS last_good
         FROM sample_1m s
         JOIN tag t ON t.id = s.tag_id
        WHERE NOT t.is_counter
          AND t.device_id = ANY($1::text[])
          AND s.bucket >= $2::timestamptz AND s.bucket < $3::timestamptz
        GROUP BY t.device_id`,
      [deviceIds, from.toISOString(), to.toISOString()],
    );
    return rows.map((r) => ({
      device_id: r.device_id,
      good_slots: Number(r.good_slots),
      last_good: r.last_good,
    }));
  }

  async firstAnalogSamples(deviceIds: string[], before: Date): Promise<FirstSampleRecord[]> {
    if (deviceIds.length === 0) return [];
    // Per tag the first row is an index probe on (tag_id, bucket); only then is it reduced per device.
    const rows = await this.db.query<{ device_id: string; first_bucket: Date }>(
      `SELECT t.device_id, MIN(f.first_bucket) AS first_bucket
         FROM tag t
        CROSS JOIN LATERAL (SELECT MIN(s.bucket) AS first_bucket
                              FROM sample_1m s
                             WHERE s.tag_id = t.id AND s.bucket < $2::timestamptz) f
        WHERE NOT t.is_counter AND t.device_id = ANY($1::text[]) AND f.first_bucket IS NOT NULL
        GROUP BY t.device_id`,
      [deviceIds, before.toISOString()],
    );
    return rows.map((r) => ({ device_id: r.device_id, first_bucket: r.first_bucket }));
  }
}
