import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { EnergyQuery, Grain } from './dto';

export interface EnergyPoint {
  ts: string;
  /** Interval energy in the tag unit; a decimal string so no precision is lost. */
  energy: string | null;
  /** energy / 1000; only present when the tag unit is Wh. */
  energyKwh?: number;
  nOk: number;
  nGap: number;
  nReset: number;
  minutes: number;
  expectedMinutes: number;
  complete: boolean;
}

export interface EnergySeries {
  deviceId: string;
  tagKey: string;
  unit: string | null;
  series: EnergyPoint[];
}

export interface EnergyDto {
  grain: Grain;
  from: string;
  to: string;
  tags: EnergySeries[];
}

interface TagRow {
  id: number;
  device_id: string;
  key: string;
  unit: string | null;
  is_counter: boolean;
}

interface EnergyRow {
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

@Injectable()
export class EnergyService {
  constructor(private readonly db: DbService) {}

  async energy(q: EnergyQuery): Promise<EnergyDto> {
    const pairs = q.deviceIds.flatMap((d) => q.tagKeys.map((k) => [d, k] as const));
    const found = await this.db.query<TagRow>(
      `SELECT t.id, t.device_id, t.key, t.unit, t.is_counter
         FROM unnest($1::text[], $2::text[]) AS p(device_id, key)
         JOIN tag t ON t.device_id = p.device_id AND t.key = p.key`,
      [pairs.map((p) => p[0]), pairs.map((p) => p[1])],
    );
    const byPair = new Map(found.map((t) => [`${t.device_id}\u0000${t.key}`, t]));
    const tags: TagRow[] = [];
    for (const [d, k] of pairs) {
      const t = byPair.get(`${d}\u0000${k}`);
      if (!t) throw new NotFoundException(`tag "${k}" not found on device "${d}"`);
      tags.push(t);
    }
    const notCounter = tags.filter((t) => !t.is_counter);
    if (notCounter.length > 0) {
      throw new BadRequestException(
        `energy is only available for counter tags; not a counter: ${notCounter
          .map((t) => `${t.device_id}/${t.key}`)
          .join(', ')}`,
      );
    }

    const rows = await this.db.query<EnergyRow>(
      `SELECT tag_id, ts, energy, n_ok, n_gap, n_reset, minutes, expected_minutes, complete
         FROM ems_energy($1::integer[], $2::timestamptz, $3::timestamptz, $4::text)`,
      [tags.map((t) => t.id), q.from.toISOString(), q.to.toISOString(), q.grain],
    );
    const byTag = new Map<number, EnergyPoint[]>();
    for (const r of rows) {
      const point: EnergyPoint = {
        ts: r.ts.toISOString(),
        energy: r.energy,
        nOk: Number(r.n_ok),
        nGap: Number(r.n_gap),
        nReset: Number(r.n_reset),
        minutes: Number(r.minutes),
        expectedMinutes: Number(r.expected_minutes),
        complete: r.complete,
      };
      const list = byTag.get(r.tag_id) ?? [];
      list.push(point);
      byTag.set(r.tag_id, list);
    }
    return {
      grain: q.grain,
      from: q.from.toISOString(),
      to: q.to.toISOString(),
      tags: tags.map((t) => {
        const series = byTag.get(t.id) ?? [];
        if (t.unit === 'Wh') {
          for (const p of series) if (p.energy !== null) p.energyKwh = Number(p.energy) / 1000;
        }
        return { deviceId: t.device_id, tagKey: t.key, unit: t.unit, series };
      }),
    };
  }
}
