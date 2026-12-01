import { Injectable, NotFoundException } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { TrendQuery } from './dto';

export type Resolution = '1m' | '1h' | '1d';

export interface TrendPoint {
  ts: string;
  avg: number | null;
  min: number | null;
  max: number | null;
  nGood: number;
}

export interface TrendDto {
  deviceId: string;
  tagKey: string;
  unit: string | null;
  from: string;
  to: string;
  resolution: Resolution;
  points: TrendPoint[];
}

interface TrendRow {
  ts: Date;
  avg: number | null;
  min: number | null;
  max: number | null;
  n_good: string;
  resolution: Resolution;
}

/** Mirror of the resolution rule in ems_trend (0004), used when the query returns no rows. */
export function pickResolution(spanSeconds: number, maxPoints: number): Resolution {
  let res: Resolution = spanSeconds <= 2 * 86400 ? '1m' : spanSeconds <= 60 * 86400 ? '1h' : '1d';
  if (res === '1m' && spanSeconds / 60 > maxPoints) res = '1h';
  if (res === '1h' && spanSeconds / 3600 > maxPoints) res = '1d';
  return res;
}

@Injectable()
export class TrendService {
  constructor(private readonly db: DbService) {}

  async trend(deviceId: string, tagKey: string, q: TrendQuery): Promise<TrendDto> {
    const devices = await this.db.query<{ id: string }>('SELECT id FROM device WHERE id = $1', [
      deviceId,
    ]);
    if (devices.length === 0) throw new NotFoundException(`device "${deviceId}" not found`);
    const tags = await this.db.query<{ id: number; unit: string | null }>(
      'SELECT id, unit FROM tag WHERE device_id = $1 AND key = $2',
      [deviceId, tagKey],
    );
    if (tags.length === 0) {
      throw new NotFoundException(`tag "${tagKey}" not found on device "${deviceId}"`);
    }
    const rows = await this.db.query<TrendRow>(
      `SELECT ts, avg, min, max, n_good, resolution
         FROM ems_trend($1::integer, $2::timestamptz, $3::timestamptz, $4::integer)`,
      [tags[0].id, q.from.toISOString(), q.to.toISOString(), q.maxPoints],
    );
    const spanSeconds = (q.to.getTime() - q.from.getTime()) / 1000;
    return {
      deviceId,
      tagKey,
      unit: tags[0].unit,
      from: q.from.toISOString(),
      to: q.to.toISOString(),
      resolution: rows[0]?.resolution ?? pickResolution(spanSeconds, q.maxPoints),
      points: rows.map((r) => ({
        ts: r.ts.toISOString(),
        avg: r.avg,
        min: r.min,
        max: r.max,
        nGood: Number(r.n_good),
      })),
    };
  }
}
