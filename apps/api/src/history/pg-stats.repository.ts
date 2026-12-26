import { Injectable } from '@nestjs/common';
import { DbService } from '../db/db.service';
import {
  MonthDemandRecord,
  StatsRecord,
  StatsRepository,
  StatsSource,
  WindowMaxRecord,
} from './stats.repository';

/** PostgreSQL / TimescaleDB implementation (DB_ENGINE=postgres). */
@Injectable()
export class PgStatsRepository extends StatsRepository {
  constructor(private readonly db: DbService) {
    super();
  }

  demandByMonth(keys: string[], from: Date, to: Date): Promise<MonthDemandRecord[]> {
    // sample_1d, not the sample_1h the cost reads: with 200 meters and 15 months, 0.3 s instead of 5 s. It is
    // refreshed hourly (sample_1h every 15 minutes), so a late reading can reach it later than the cost.
    return this.db.query<MonthDemandRecord>(
      `SELECT date_trunc('month', s.bucket AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi' AS month,
              s.tag_id,
              t.unit,
              max(s.max) AS max,
              sum(s.n_good)::float8 AS n_good,
              sum(s.avg * s.n_good)::float8 AS total
         FROM sample_1d s JOIN tag t ON t.id = s.tag_id
        WHERE t.key = ANY($1::text[])
          AND s.bucket >= $2::timestamptz
          AND s.bucket < $3::timestamptz
          AND s.n_good > 0
        GROUP BY 1, 2, 3
        ORDER BY 1, 2`,
      [keys, from.toISOString(), to.toISOString()],
    );
  }

  stats(tagIds: number[], from: Date, to: Date, source: StatsSource): Promise<StatsRecord[]> {
    // Same bucket bounds as ems_trend: the first bucket is the one containing `from`.
    const [table, unit] = source === '1m' ? ['sample_1m', 'minute'] : ['sample_1h', 'hour'];
    return this.db.query<StatsRecord>(
      `SELECT s.tag_id,
              min(s.min) AS min,
              max(s.max) AS max,
              sum(s.avg * s.n_good) / NULLIF(sum(s.n_good), 0) AS avg,
              sum(s.n_good)::float8 AS n,
              (array_agg(s.bucket ORDER BY s.min ASC, s.bucket ASC))[1] AS min_at,
              (array_agg(s.bucket ORDER BY s.max DESC, s.bucket ASC))[1] AS max_at
         FROM ${table} s
        WHERE s.tag_id = ANY($1::integer[])
          AND s.bucket >= time_bucket('1 ${unit}', $2::timestamptz)
          AND s.bucket < $3::timestamptz
          AND s.n_good > 0
        GROUP BY s.tag_id`,
      [tagIds, from.toISOString(), to.toISOString()],
    );
  }

  async windowMax(
    tagIds: number[],
    windows: ReadonlyArray<{ from: Date; to: Date }>,
    source: StatsSource,
  ): Promise<WindowMaxRecord[]> {
    if (tagIds.length === 0 || windows.length === 0) return [];
    // The `stats` predicates and ordering, once per window (ordinality is 1-based). One aggregate per window
    // (LATERAL) and fixed outer bounds ($4, $5) so Timescale excludes chunks outside the whole grid at plan time.
    const [table, unit] = source === '1m' ? ['sample_1m', 'minute'] : ['sample_1h', 'hour'];
    const unitMs = source === '1m' ? 60_000 : 3_600_000;
    const lo = Math.min(...windows.map((x) => Math.floor(x.from.getTime() / unitMs) * unitMs));
    const hi = Math.max(...windows.map((x) => x.to.getTime()));
    const rows = await this.db.query<{ w: string | number } & Omit<WindowMaxRecord, 'w'>>(
      `SELECT w.i - 1 AS w, r.tag_id, r.max, r.max_at
         FROM unnest($2::timestamptz[], $3::timestamptz[]) WITH ORDINALITY AS w(f, t, i)
        CROSS JOIN LATERAL (
              SELECT s.tag_id,
                     max(s.max) AS max,
                     (array_agg(s.bucket ORDER BY s.max DESC, s.bucket ASC))[1] AS max_at
                FROM ${table} s
               WHERE s.tag_id = ANY($1::integer[])
                 AND s.bucket >= $4::timestamptz
                 AND s.bucket < $5::timestamptz
                 AND s.bucket >= time_bucket('1 ${unit}', w.f)
                 AND s.bucket < w.t
                 AND s.n_good > 0
               GROUP BY s.tag_id) r`,
      [
        tagIds,
        windows.map((x) => x.from.toISOString()),
        windows.map((x) => x.to.toISOString()),
        new Date(lo).toISOString(),
        new Date(hi).toISOString(),
      ],
    );
    return rows.map((r) => ({ ...r, w: Number(r.w) }));
  }

  async refineMinutes(
    items: ReadonlyArray<{ tagId: number; hour: Date; value: number }>,
  ): Promise<Array<Date | null>> {
    if (items.length === 0) return [];
    const rows = await this.db.query<{ i: string | number; bucket: Date }>(
      `SELECT p.i - 1 AS i, r.bucket
         FROM unnest($1::integer[], $2::timestamptz[], $3::double precision[])
              WITH ORDINALITY AS p(tag_id, hour, value, i)
         CROSS JOIN LATERAL (
           SELECT bucket FROM sample_1m
            WHERE tag_id = p.tag_id AND bucket >= p.hour AND bucket < p.hour + INTERVAL '1 hour'
              AND n_good > 0 AND max = p.value
            ORDER BY bucket LIMIT 1) r`,
      [
        items.map((x) => x.tagId),
        items.map((x) => x.hour.toISOString()),
        items.map((x) => x.value),
      ],
    );
    const out: Array<Date | null> = items.map(() => null);
    for (const r of rows) out[Number(r.i)] = r.bucket;
    return out;
  }

  async refineMinute(
    tagId: number,
    hour: Date,
    which: 'min' | 'max',
    value: number,
  ): Promise<Date | null> {
    const col = which === 'min' ? 'min' : 'max';
    const rows = await this.db.query<{ bucket: Date }>(
      `SELECT bucket FROM sample_1m
        WHERE tag_id = $1 AND bucket >= $2::timestamptz AND bucket < $2::timestamptz + INTERVAL '1 hour'
          AND n_good > 0 AND ${col} = $3::double precision
        ORDER BY bucket LIMIT 1`,
      [tagId, hour.toISOString(), value],
    );
    return rows[0]?.bucket ?? null;
  }
}
