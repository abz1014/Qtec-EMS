import { Injectable } from '@nestjs/common';
import { DbService } from '../db/db.service';
import type { BucketRow } from './engine/catchup';

/**
 * Stored 1-minute readings for the alarm catch-up (D-3). Kept apart from `HistoryRepository` on purpose: it has one
 * reader and no REST surface. Only complete minutes in `[from, to)` are asked for.
 */
export abstract class CatchUpHistory {
  abstract buckets(
    pairs: readonly { deviceId: string; tagKey: string }[],
    from: Date,
    to: Date,
  ): Promise<BucketRow[]>;
}

/** PostgreSQL / TimescaleDB (the only history engine today). */
@Injectable()
export class PgCatchUpHistory extends CatchUpHistory {
  constructor(private readonly db: DbService) {
    super();
  }

  async buckets(
    pairs: readonly { deviceId: string; tagKey: string }[],
    from: Date,
    to: Date,
  ): Promise<BucketRow[]> {
    if (pairs.length === 0) return [];
    const rows = await this.db.query<{
      bucket: Date;
      device_id: string;
      key: string;
      avg: number | null;
      min: number | null;
      max: number | null;
      quality: number;
    }>(
      `SELECT s.bucket, t.device_id, t.key, s.avg, s.min, s.max, s.quality
         FROM unnest($1::text[], $2::text[]) AS p(device_id, key)
         JOIN tag t ON t.device_id = p.device_id AND t.key = p.key AND NOT t.is_counter
         JOIN sample_1m s ON s.tag_id = t.id
        WHERE s.bucket >= $3::timestamptz AND s.bucket < $4::timestamptz
        ORDER BY s.bucket`,
      [
        pairs.map((p) => p.deviceId),
        pairs.map((p) => p.tagKey),
        from.toISOString(),
        to.toISOString(),
      ],
    );
    return rows.map((r) => ({
      bucketMs: r.bucket.getTime(),
      deviceId: r.device_id,
      tagKey: r.key,
      avg: r.avg,
      min: r.min,
      max: r.max,
      quality: r.quality,
    }));
  }
}
