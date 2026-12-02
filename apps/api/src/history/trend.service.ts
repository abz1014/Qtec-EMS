import { Injectable, NotFoundException } from '@nestjs/common';
import { TrendQuery } from './dto';
import { HistoryRepository, TrendResolution } from './history.repository';

export type Resolution = TrendResolution;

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

/** Mirror of the resolution rule in ems_trend (0004), used when the query returns no rows. */
export function pickResolution(spanSeconds: number, maxPoints: number): Resolution {
  let res: Resolution = spanSeconds <= 2 * 86400 ? '1m' : spanSeconds <= 60 * 86400 ? '1h' : '1d';
  if (res === '1m' && spanSeconds / 60 > maxPoints) res = '1h';
  if (res === '1h' && spanSeconds / 3600 > maxPoints) res = '1d';
  return res;
}

@Injectable()
export class TrendService {
  constructor(private readonly repo: HistoryRepository) {}

  async trend(deviceId: string, tagKey: string, q: TrendQuery): Promise<TrendDto> {
    const device = await this.repo.getDevice(deviceId);
    if (!device) throw new NotFoundException(`device "${deviceId}" not found`);
    const tag = await this.repo.findTag(deviceId, tagKey);
    if (!tag) {
      throw new NotFoundException(`tag "${tagKey}" not found on device "${deviceId}"`);
    }
    const rows = await this.repo.trend(tag.id, q.from, q.to, q.maxPoints);
    const spanSeconds = (q.to.getTime() - q.from.getTime()) / 1000;
    return {
      deviceId,
      tagKey,
      unit: tag.unit,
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
