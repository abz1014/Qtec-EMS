import { Injectable } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { StatsRecord, StatsRepository, StatsSource } from './stats.repository';

/** PostgreSQL / TimescaleDB implementation (DB_ENGINE=postgres). */
@Injectable()
export class PgStatsRepository extends StatsRepository {
  constructor(private readonly db: DbService) {
    super();
  }

  stats(tagIds: number[], from: Date, to: Date, source: StatsSource): Promise<StatsRecord[]> {
    // Same bucket bounds as ems_trend: the first bucket is the one containing `from`.
    const [table, unit] = source === '1m' ? ['sample_1m', 'minute'] : ['sample_1h', 'hour'];
    return this.db.query<StatsRecord>(
      `SELECT s.tag_id,
              min(s.min) AS min,
              max(s.max) AS max,
              sum(s.avg * s.n_good) / NULLIF(sum(s.n_good), 0) AS avg,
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
