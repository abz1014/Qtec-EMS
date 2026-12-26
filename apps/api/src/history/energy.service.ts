import { BadRequestException, Injectable, Optional, NotFoundException } from '@nestjs/common';
import { counterToKwh } from '@qtech-ems/contracts';
import { EnergyQuery, Grain } from './dto';
import { HistoryRepository } from './history.repository';
import { MeterReplacementRepository } from '../app-db/meter-replacement.repositories';
import {
  findPlaceTags,
  placeEnergy,
  placeLinks,
  placeUnallocated,
  placeUnitWarnings,
  type PlaceTag,
} from './place-energy';

export interface EnergyPoint {
  ts: string;
  /** Interval energy in the tag unit; a decimal string so no precision is lost. */
  energy: string | null;
  /** energy converted to kWh from the tag's own unit (Wh, kWh, MWh); absent for other units. */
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
  /** Energy of gaps over 7 days that end in the range, in kWh (kept out of every bucket); absent when none. */
  unallocatedKwh?: number;
  /** Replaced meters whose values are left out because of their unit (F-11); absent when none. */
  warnings?: string[];
}

export interface EnergyDto {
  grain: Grain;
  from: string;
  to: string;
  tags: EnergySeries[];
}

@Injectable()
export class EnergyService {
  constructor(
    private readonly repo: HistoryRepository,
    @Optional() private readonly replacements?: MeterReplacementRepository,
  ) {}

  async energy(q: EnergyQuery): Promise<EnergyDto> {
    const pairs = q.deviceIds.flatMap((d) => q.tagKeys.map((k) => [d, k] as const));
    // the current meter of a place means the place with its replaced meters (F-11, R5-2)
    const links = await placeLinks(this.replacements);
    const found = await findPlaceTags(this.repo, links, pairs);
    const byPair = new Map(found.map((t) => [`${t.device_id}\u0000${t.key}`, t]));
    const tags: PlaceTag[] = [];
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

    const devices = links.length > 0 ? await this.repo.listDevices() : [];
    const rows = await placeEnergy(this.repo, links, tags, devices, q.from, q.to, q.grain);
    const unalloc = new Map(
      (await placeUnallocated(this.repo, links, tags, q.from, q.to)).map(
        (u) => [u.tag_id, Number(u.energy)] as const,
      ),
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
        for (const p of series) {
          const k = p.energy === null ? null : counterToKwh(t.unit, Number(p.energy));
          if (k !== null) p.energyKwh = k;
        }
        const u = unalloc.get(t.id);
        const warnings = placeUnitWarnings(links, [t], q.from, q.to);
        const uk = u === undefined ? null : counterToKwh(t.unit, u);
        return {
          deviceId: t.device_id,
          tagKey: t.key,
          unit: t.unit,
          series,
          ...(uk !== null && uk > 0 ? { unallocatedKwh: uk } : {}),
          ...(warnings.length > 0 ? { warnings } : {}),
        };
      }),
    };
  }
}
