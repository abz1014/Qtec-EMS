/**
 * Energy of a place with replaced meters (plan item F-11, piece R5-2). Which meter counted when is the rule of
 * `placeSegments` in the contracts: the CURRENT meter of a place means the place with its history, an OLD meter means
 * only itself for its own time there, and the time between two meters belongs to none. Each meter is read with the
 * link's times as its start and end (the exact cut of R3-1) and the parts of a place are added per bucket.
 *
 * With no links every function here is the plain repository call.
 */
import {
  metersBefore,
  NODE_ENERGY_COUNTER_UNITS,
  placeSegments,
  type NoCounterTime,
  type PlaceLink,
  type RetirementLike,
} from '@qtech-ems/contracts';
import type { MeterReplacementRepository } from '../app-db/meter-replacement.repositories';
import { measuredFrom } from '../hierarchy/coverage-reasons';
import type { Grain } from './dto';
import type {
  DeviceRecord,
  EnergyRecord,
  HistoryRepository,
  MeterBounds,
  TagInfo,
  UnallocatedRecord,
} from './history.repository';

/** A requested (device, key) with the tags that hold its energy: its own, then those of the meters before it. */
export interface PlaceTag extends TagInfo {
  members: TagInfo[];
}

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
/** Site time (Asia/Karachi, UTC+5 all year), as the energy rollups cut days and months. */
const SITE_OFFSET_MS = 5 * HOUR_MS;

/** The links that are not undone; none where the database cannot hold them. */
export async function placeLinks(
  repo?: MeterReplacementRepository,
  siteId?: string,
): Promise<PlaceLink[]> {
  const stored = repo ? await repo.list(siteId) : 'not_available';
  return stored === 'not_available' ? [] : stored.filter((l) => !l.undoneAt);
}

/** The meters whose energy `deviceId` means, itself first. */
export function metersOf(deviceId: string, links: readonly PlaceLink[]): string[] {
  return links.some((l) => l.oldDeviceId === deviceId)
    ? [deviceId]
    : [deviceId, ...metersBefore(deviceId, links)];
}

export const inAnyLink = (deviceId: string, links: readonly PlaceLink[]): boolean =>
  links.some((l) => l.oldDeviceId === deviceId || l.newDeviceId === deviceId);

/** The link times of one meter: it counts from `start` and up to `end`. */
function boundsOf(deviceId: string, links: readonly PlaceLink[]): MeterBounds {
  const start = links.find((l) => l.newDeviceId === deviceId)?.newStartAt;
  const end = links.find((l) => l.oldDeviceId === deviceId)?.oldEndAt;
  return {
    ...(start ? { start: new Date(start) } : {}),
    ...(end ? { end: new Date(end) } : {}),
  };
}

/**
 * The tags asked for, as `findTags`; a meter with earlier meters at its place also carries theirs. Where the newest
 * meter has no such value but an earlier one had it, the request is still answered (the value is missing from the
 * change on): the entry then has a negative id of its own and the earlier tag's unit.
 */
export async function findPlaceTags(
  history: HistoryRepository,
  links: readonly PlaceLink[],
  pairs: ReadonlyArray<readonly [string, string]>,
): Promise<PlaceTag[]> {
  if (links.length === 0)
    return (await history.findTags(pairs)).map((t) => ({ ...t, members: [t] }));
  const all = pairs.flatMap(([d, k]) => metersOf(d, links).map((m) => [m, k] as const));
  const found = await history.findTags(all);
  const byPair = new Map(found.map((t) => [`${t.device_id}\u0000${t.key}`, t]));
  return pairs.flatMap(([d, k]) => {
    const members = metersOf(d, links).flatMap((m) => byPair.get(`${m}\u0000${k}`) ?? []);
    const own = byPair.get(`${d}\u0000${k}`);
    if (own)
      return [{ ...own, members: own.is_counter ? members.filter((t) => t.is_counter) : [own] }];
    const earlier = members.find((t) => t.is_counter);
    if (!earlier) return [];
    return [
      { ...earlier, id: -earlier.id, device_id: d, members: members.filter((t) => t.is_counter) },
    ];
  });
}

/** Multiplies a part's counter values into the unit of `tag`; null = the two units cannot be added. */
function scaleOf(part: TagInfo, tag: TagInfo): number | null {
  if (part.unit === tag.unit) return 1;
  const a = NODE_ENERGY_COUNTER_UNITS[part.unit ?? ''];
  const b = NODE_ENERGY_COUNTER_UNITS[tag.unit ?? ''];
  return !a || !b || a[1] !== b[1] ? null : a[0] / b[0];
}

/** One line per meter of a place whose values are left out of the period because of their unit. */
export function placeUnitWarnings(
  links: readonly PlaceLink[],
  tags: readonly PlaceTag[],
  from: Date,
  to: Date,
): string[] {
  return tags.flatMap((tag) =>
    tag.members
      .filter((m) => {
        const { start, end } = boundsOf(m.device_id, links);
        return scaleOf(m, tag) === null && !(end && end <= from) && !(start && start >= to);
      })
      .map(
        (m) =>
          `the ${tag.key} of "${m.device_id}" is in ${m.unit} and cannot be added to ${tag.unit}; it is not counted for "${tag.device_id}"`,
      ),
  );
}

/**
 * The meters of a place whose counter counts: one whose unit cannot be added to the newest one's is no counter, as its
 * amounts are not in the place's series. When the newest meter's own unit is the odd one, every meter keeps counting.
 */
export function metersWithCounter(tag: Pick<PlaceTag, 'key' | 'unit' | 'members'>): Set<string> {
  const readable =
    NODE_ENERGY_COUNTER_UNITS[tag.unit ?? '']?.[1] ===
    (tag.key.includes('react') ? 'kvarh' : 'kWh');
  return new Set(
    tag.members
      .filter((m) => !readable || scaleOf(m, tag as PlaceTag) !== null)
      .map((m) => m.device_id),
  );
}

/**
 * The times of `[from, to)` in which the meter at the place of `tag` had no counter for it. None for a meter that
 * stands for itself only.
 */
export function placeWithoutCounter(
  tag: PlaceTag,
  links: readonly PlaceLink[],
  devices: readonly DeviceRecord[],
  from: Date,
  to: Date,
): NoCounterTime[] {
  if (metersOf(tag.device_id, links).length < 2) return [];
  const meters = new Map<string, RetirementLike>(
    devices.map((d) => [d.id, { enabled: d.enabled, retiredAt: d.retired_at }]),
  );
  const has = metersWithCounter(tag);
  return placeSegments(tag.device_id, links, meters, from, to)
    .filter((s) => !has.has(s.deviceId))
    .map((s) => ({ from: s.from.toISOString(), to: s.to.toISOString(), deviceId: s.deviceId }));
}

const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
/** `10 Nov 15:30`, site time. */
const siteTime = (at: Date): string => {
  const d = new Date(at.getTime() + SITE_OFFSET_MS);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.toISOString().slice(11, 16)}`;
};

/**
 * One line per replaced meter that was in use after its end (switched on, or retired later) and
 * still has a node: under its own id it counts only up to its end, so what it measures afterwards is
 * in no figure of that node. `only`: the nodes to look at (default all).
 */
export function placeSpareWarnings(
  links: readonly PlaceLink[],
  devices: readonly DeviceRecord[],
  nodes: ReadonlyArray<{ id: string; name: string; deviceId?: string | null }>,
  from: Date,
  to: Date,
  only?: ReadonlySet<string>,
): string[] {
  return links.flatMap((l) => {
    const end = new Date(l.oldEndAt);
    const meter = devices.find((d) => d.id === l.oldDeviceId);
    const off = meter?.retired_at ? new Date(meter.retired_at) : null;
    const used = meter?.enabled || (off !== null && off > end && off > from);
    if (!meter || !used || end >= to) return [];
    return nodes
      .filter((n) => n.deviceId === meter.id && (!only || only.has(n.id)))
      .map(
        (n) =>
          `"${meter.name}" was replaced on ${siteTime(end)}; what it measured after that is not counted at "${n.name}".`,
      );
  });
}

// energy strings carry at most 6 decimals: added as whole millionths, so no float error
const micro = (s: string): bigint => {
  const [int, frac = ''] = s.replace('-', '').split('.');
  const v = BigInt(int!) * 1_000_000n + BigInt(frac.padEnd(6, '0').slice(0, 6));
  return s.startsWith('-') ? -v : v;
};
const scaled = (v: bigint, factor: number): bigint =>
  factor >= 1 ? v * BigInt(Math.round(factor)) : v / BigInt(Math.round(1 / factor));
const decimal = (v: bigint): string => {
  const a = v < 0n ? -v : v;
  const frac = String(a % 1_000_000n)
    .padStart(6, '0')
    .replace(/0+$/, '');
  return `${v < 0n ? '-' : ''}${a / 1_000_000n}${frac ? `.${frac}` : ''}`;
};

function bucketEnd(start: number, grain: Grain): number {
  if (grain === 'hour') return start + HOUR_MS;
  if (grain === 'day') return start + DAY_MS;
  const local = new Date(start + SITE_OFFSET_MS);
  return Date.UTC(local.getUTCFullYear(), local.getUTCMonth() + 1, 1) - SITE_OFFSET_MS;
}

/**
 * The time each tag counts for when everything stops at `endAt` (an incomer was lost then): its link times, and as
 * its end the earliest of `endAt`, its link's end and its own retirement minute.
 */
function cutAt(
  tags: readonly TagInfo[],
  links: readonly PlaceLink[],
  devices: readonly DeviceRecord[],
  endAt: Date,
): Map<number, MeterBounds> {
  return new Map(
    tags.map((t) => {
      const link = boundsOf(t.device_id, links);
      const d = devices.find((x) => x.id === t.device_id);
      const own =
        d && !d.enabled && d.retired_at
          ? new Date(Math.ceil(new Date(d.retired_at).getTime() / 60_000) * 60_000)
          : undefined;
      const end = link.end ?? own;
      return [t.id, { ...link, end: end && end < endAt ? end : endAt }] as const;
    }),
  );
}

/**
 * `history.energy` for these tags: one row per tag and bucket, the parts of a place added up under the tag asked for.
 * A bucket in which the meter changes expects its whole time, so the gap is missing and the bucket is not complete.
 */
export async function placeEnergy(
  history: HistoryRepository,
  links: readonly PlaceLink[],
  tags: readonly PlaceTag[],
  devices: readonly DeviceRecord[],
  from: Date,
  to: Date,
  grain: Grain,
  /** every meter counts only up to here, to the minute */
  endAt?: Date,
): Promise<EnergyRecord[]> {
  if (links.length === 0) {
    const ids = tags.map((t) => t.id);
    return endAt
      ? history.energy(ids, from, to, grain, cutAt(tags, links, devices, endAt))
      : history.energy(ids, from, to, grain);
  }
  const device = new Map(devices.map((d) => [d.id, d]));
  // a current meter that is retired with no date counts for nothing at its place
  const counts = (tag: PlaceTag, m: TagInfo): boolean => {
    if (tag.members.length < 2 || m.device_id !== tag.device_id) return true;
    const d = device.get(m.device_id);
    return !d || d.enabled || !!d.retired_at;
  };
  const members = tags.flatMap((t) => t.members);
  const bounds = endAt
    ? cutAt(members, links, devices, endAt)
    : new Map(members.map((m) => [m.id, boundsOf(m.device_id, links)] as const));
  const rows =
    bounds.size > 0 ? await history.energy([...bounds.keys()], from, to, grain, bounds) : [];
  const byId = new Map<number, EnergyRecord[]>();
  for (const r of rows) {
    const list = byId.get(r.tag_id);
    if (list) list.push(r);
    else byId.set(r.tag_id, [r]);
  }

  const out: EnergyRecord[] = [];
  const now = Date.now();
  for (const tag of tags) {
    const chain = new Set(tag.members.map((m) => m.device_id).concat(tag.device_id));
    // the changes of this place, when the tag asked for means the place
    const changes = links
      .filter((l) => metersOf(tag.device_id, links).length > 1 && chain.has(l.newDeviceId))
      .map((l) => [new Date(l.oldEndAt).getTime(), new Date(l.newStartAt).getTime()] as const);
    const own = device.get(tag.device_id);
    const retiredAt =
      own && !own.enabled && own.retired_at
        ? Math.ceil(new Date(own.retired_at).getTime() / 60_000) * 60_000
        : to.getTime();

    const buckets = new Map<number, { r: EnergyRecord; scale: number }[]>();
    for (const m of tag.members) {
      const scale = scaleOf(m, tag);
      if (scale === null || !counts(tag, m)) continue;
      for (const r of byId.get(m.id) ?? []) {
        const list = buckets.get(r.ts.getTime());
        if (list) list.push({ r, scale });
        else buckets.set(r.ts.getTime(), [{ r, scale }]);
      }
    }
    for (const [ts, parts] of [...buckets].sort((a, b) => a[0] - b[0])) {
      const end = bucketEnd(ts, grain);
      const changed = changes.some(([a, b]) => a < end && b > ts);
      if (parts.length === 1 && parts[0]!.scale === 1 && !changed) {
        out.push({ ...parts[0]!.r, tag_id: tag.id });
        continue;
      }
      let energy: bigint | null = null;
      let nOk = 0;
      let nGap = 0;
      let nReset = 0;
      let minutes = 0;
      for (const { r, scale } of parts) {
        if (r.energy !== null) energy = (energy ?? 0n) + scaled(micro(r.energy), scale);
        nOk += Number(r.n_ok);
        nGap += Number(r.n_gap);
        nReset += Number(r.n_reset);
        minutes += Number(r.minutes);
      }
      const expected = changed
        ? Math.max(
            0,
            Math.floor(
              (Math.min(end, to.getTime(), retiredAt, endAt?.getTime() ?? now, now) -
                Math.max(ts, from.getTime())) /
                60_000,
            ),
          )
        : parts.reduce((a, p) => a + Number(p.r.expected_minutes), 0);
      out.push({
        tag_id: tag.id,
        ts: parts[0]!.r.ts,
        energy: energy === null ? null : decimal(energy),
        n_ok: String(nOk),
        n_gap: String(nGap),
        n_reset: String(nReset),
        minutes: String(minutes),
        expected_minutes: String(expected),
        complete: nReset === 0 && nGap === 0 && minutes === expected,
      });
    }
  }
  return out;
}

/** `history.unallocated` for these tags: the long gaps of each meter inside its own time, under the tag asked for. */
export async function placeUnallocated(
  history: HistoryRepository,
  links: readonly PlaceLink[],
  tags: readonly PlaceTag[],
  from: Date,
  to: Date,
): Promise<UnallocatedRecord[]> {
  if (links.length === 0)
    return history.unallocated(
      tags.map((t) => t.id),
      from,
      to,
    );
  const bounds = new Map<number, MeterBounds>();
  for (const t of tags) for (const m of t.members) bounds.set(m.id, boundsOf(m.device_id, links));
  if (bounds.size === 0) return [];
  const rows = await history.unallocated([...bounds.keys()], from, to, bounds);
  const byId = new Map(rows.map((r) => [r.tag_id, r.energy]));
  return tags.flatMap((tag) => {
    let sum: bigint | null = null;
    for (const m of tag.members) {
      const e = byId.get(m.id);
      const scale = scaleOf(m, tag);
      if (e !== undefined && scale !== null) sum = (sum ?? 0n) + scaled(micro(e), scale);
    }
    return sum === null ? [] : [{ tag_id: tag.id, energy: decimal(sum) }];
  });
}

/**
 * The meters a period does not count, adjusted for places: a current meter is counted while any meter of its place
 * counts, and an old meter that still has its own node beside its place is not counted a second time there.
 */
export function placeRetired(
  retired: Set<string>,
  links: readonly PlaceLink[],
  devices: readonly DeviceRecord[],
  nodes: ReadonlyArray<{ deviceId?: string | null }>,
  from: Date,
  to: Date,
): Set<string> {
  if (links.length === 0) return retired;
  const meters = new Map<string, RetirementLike>(
    devices.map((d) => [d.id, { enabled: d.enabled, retiredAt: d.retired_at }]),
  );
  const placed = new Set(nodes.map((n) => n.deviceId));
  const out = new Set(retired);
  for (const id of new Set(links.map((l) => l.newDeviceId))) {
    if (links.some((l) => l.oldDeviceId === id)) continue;
    if (placeSegments(id, links, meters, from, to).length > 0) out.delete(id);
    if (placed.has(id)) for (const old of metersBefore(id, links)) out.add(old);
  }
  return out;
}

/**
 * Since when the meters of a place measure (`members`, newest first): the earliest first reading of any of them, each
 * not before it took over, and none made after it left. Without such a reading: the take-over of the oldest, if any.
 * The same rule as the data health lines of replaced meters (#399).
 */
export function placeFirstReading(
  members: readonly string[],
  links: readonly PlaceLink[],
  firsts: ReadonlyMap<string, Date>,
): number | undefined {
  const found = members.flatMap((m) => {
    const { start, end } = boundsOf(m, links);
    const first = firsts.get(m);
    if (!first || (end && first >= end)) return [];
    return [Math.max(first.getTime(), start?.getTime() ?? 0)];
  });
  return found.length > 0 ? Math.min(...found) : boundsOf(members.at(-1)!, links).start?.getTime();
}

/**
 * When each meter's data is expected from. A meter in no link: `measuredFrom`, as ever. A meter in a link: the first
 * reading of its place (`placeFirstReading`), whatever the meters' "enabled" dates say now.
 */
export async function placeStarts(
  history: HistoryRepository,
  links: readonly PlaceLink[],
  deviceIds: readonly string[],
  to: Date,
): Promise<Map<string, number>> {
  const linked = deviceIds.filter((d) => inAnyLink(d, links));
  const out = await measuredFrom(
    history,
    deviceIds.filter((d) => !linked.includes(d)),
    to,
  );
  if (linked.length === 0) return out;
  try {
    const members = [...new Set(linked.flatMap((d) => metersOf(d, links)))];
    const firsts = new Map(
      (await history.firstAnalogSamples(members, to)).map((f) => [f.device_id, f.first_bucket]),
    );
    for (const d of linked) {
      const start = placeFirstReading(metersOf(d, links), links, firsts);
      if (start !== undefined) out.set(d, start);
    }
  } catch {
    // as `measuredFrom`: a failed lookup leaves the start unknown
  }
  return out;
}

/** The instant up to which an id is judged: an old meter's end, else its retirement date (null = none). */
export function placeEnd(
  deviceId: string,
  links: readonly PlaceLink[],
  retiredAt: Date | string | null | undefined,
  enabled: boolean,
): Date | null {
  const link = links.find((l) => l.oldDeviceId === deviceId);
  if (link) return new Date(link.oldEndAt);
  return !enabled && retiredAt ? new Date(retiredAt) : null;
}
