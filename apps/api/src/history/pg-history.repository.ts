import { Injectable } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { EventsQuery, Grain } from './dto';
import {
  AnalogTagCount,
  DataHealthRecord,
  CollectorStatusRecord,
  FirstSampleRecord,
  LastGoodRecord,
  DeviceRecord,
  DataHourRecord,
  DemandMinuteRecord,
  EnergyRecord,
  UnallocatedRecord,
  EventRecord,
  HistoryRepository,
  LatestRecord,
  TagInfo,
  TagRecord,
  TagRef,
  TrendRecord,
} from './history.repository';

const DEVICE_COLUMNS = `device.id, device.name, device.template, device.unit_id, device.connection, device.enabled,
       r.retired_at`;
const DEVICE_FROM = 'device LEFT JOIN app.device_retirement r ON r.device_id = device.id';

/**
 * The summed minutes of [fromMs, toMs) from the packed rows of `demandMinutes`. A record: first minute (epoch minutes,
 * int4), span (int4), delta (float8), big endian. The tags are added in the order of their ids, so a figure never
 * depends on the order the database returns rows in.
 */
function minutesOfRecords(
  data: ReadonlyMap<number, Buffer>,
  tags: readonly { id: number; factor: number; upto: number }[],
  fromMs: number,
  toMs: number,
): DemandMinuteRecord[] {
  const first = Math.ceil(fromMs / 60_000);
  const size = Math.max(0, Math.ceil(toMs / 60_000) - first);
  const kwh = new Float64Array(size);
  const nOk = new Int32Array(size);
  /** The last tag that was counted in each minute. */
  const seen = new Int32Array(size);
  [...tags]
    .sort((a, b) => a.id - b.id)
    .forEach(({ id, factor, upto }, n) => {
      const buf = data.get(id);
      if (!buf) return;
      const end = Math.min(size, Math.ceil(upto / 60_000) - first);
      for (let at = 0; at < buf.length; at += 16) {
        const start = buf.readInt32BE(at) - first;
        const span = buf.readInt32BE(at + 4);
        const perMinute = (buf.readDoubleBE(at + 8) * factor) / span;
        for (let i = Math.max(0, start); i < Math.min(start + span, end); i++) {
          kwh[i]! += perMinute;
          if (seen[i] !== n + 1) {
            seen[i] = n + 1;
            nOk[i]! += 1;
          }
        }
      }
    });
  const out: DemandMinuteRecord[] = [];
  for (let i = 0; i < size; i++)
    if (nOk[i]! > 0) out.push({ ms: (first + i) * 60_000, kwh: kwh[i]!, n_ok: nOk[i]! });
  return out;
}

/**
 * `ems_energy` for a meter that counts only from `start` and/or up to `end` (retired at 10:30 counts to 10:30, owner
 * answers 80, 89 and 91). Whole hours come from the rollups as ever; the part of an hour next to a cut comes from the
 * stored minutes, and a row that covers several minutes is split by time at the cut.
 *   $1 tags, $2/$3 the whole hours, $4 grain, $5/$6/$7 the part hours (from, to, "starts at a cut"),
 *   $8 where the meter stops, $9 where the part hour at the end begins, $10/$11 the counted range.
 */
const CUT_ENERGY_SQL = `
WITH t AS (SELECT unnest($1::integer[]) AS id),
p AS (SELECT * FROM unnest($5::timestamptz[], $6::timestamptz[], $7::boolean[]) AS u(a, b, head)),
base AS (
  SELECT tag_id, ts, energy, n_ok, n_gap, n_reset, minutes
    FROM ems_energy($1::integer[], $2::timestamptz, $3::timestamptz, $4::text)
),
-- the stored rows of the part hours; at a start cut also the last row before it, when it reaches over
piece AS (
  SELECT t.id AS tag_id, p.a, greatest(e.bucket, p.a) AS s,
         least(e.bucket + e.span_minutes * INTERVAL '1 minute', $8::timestamptz) AS f,
         e.span_minutes AS span, e.delta, e.status
    FROM p CROSS JOIN t
   CROSS JOIN LATERAL (
     SELECT m.bucket, m.span_minutes, m.delta, m.status FROM energy_1m m
      WHERE m.tag_id = t.id AND m.bucket >= p.a AND m.bucket < p.b
     UNION ALL
     (SELECT m.bucket, m.span_minutes, m.delta, m.status FROM energy_1m m
       WHERE p.head AND m.tag_id = t.id AND m.bucket < p.a ORDER BY m.bucket DESC LIMIT 1)
   ) e
   WHERE e.span_minutes = 1 OR NOT EXISTS (
     SELECT 1 FROM energy_zero_stretch z WHERE z.tag_id = t.id AND z.bucket = e.bucket)
  UNION ALL
  -- measured-zero stretches: only their minutes inside the part hour (ems_energy counts the rest)
  SELECT z.tag_id, p.a, greatest(z.bucket, p.a),
         least(z.bucket + z.span_minutes * INTERVAL '1 minute', p.b, $8::timestamptz), 1, NULL, 0
    FROM p JOIN energy_zero_stretch z
      ON z.tag_id = ANY ($1::integer[]) AND z.bucket < p.b AND z.cur_time > p.a
),
sized AS (
  SELECT piece.*, floor(extract(epoch FROM (f - s)) / 60)::bigint AS ov FROM piece WHERE f > s
),
added AS (
  SELECT tag_id, a AS at,
         sum(CASE WHEN delta IS NULL THEN 0 ELSE delta * least(ov, span) / span END)
           FILTER (WHERE status IN (0, 1, 3)) AS energy,
         count(*) FILTER (WHERE status = 0) AS n_ok, count(*) FILTER (WHERE status = 1) AS n_gap,
         count(*) FILTER (WHERE status = 2) AS n_reset, sum(ov)::bigint AS minutes
    FROM sized GROUP BY tag_id, a
),
-- a row of several minutes that began in the whole hours and reaches past the end: what lies after it comes off
over AS (
  SELECT t.id AS tag_id, e.bucket AS at, -(e.delta * e.after / e.span_minutes) AS energy,
         0::bigint AS n_ok, 0::bigint AS n_gap, 0::bigint AS n_reset, -e.after AS minutes
    FROM t
   CROSS JOIN LATERAL (
     SELECT m.bucket, m.span_minutes, m.delta,
            floor(extract(epoch FROM (m.bucket + m.span_minutes * INTERVAL '1 minute' - $8::timestamptz)) / 60)::bigint
              AS after
       FROM energy_1m m WHERE m.tag_id = t.id AND m.bucket < $9::timestamptz ORDER BY m.bucket DESC LIMIT 1
   ) e
   WHERE $2::timestamptz < $3::timestamptz AND e.bucket >= time_bucket('1 hour', $2::timestamptz) AND e.after > 0
     AND NOT EXISTS (SELECT 1 FROM energy_zero_stretch z WHERE z.tag_id = t.id AND z.bucket = e.bucket)
),
extra AS (
  SELECT x.tag_id,
         CASE $4::text WHEN 'hour' THEN time_bucket('1 hour', x.at)
                       WHEN 'day' THEN time_bucket('1 day', x.at, 'Asia/Karachi')
                       ELSE time_bucket('1 month', x.at, 'Asia/Karachi') END AS ts,
         x.energy, x.n_ok, x.n_gap, x.n_reset, x.minutes
    FROM (SELECT * FROM added UNION ALL SELECT * FROM over) x
),
merged AS (
  SELECT tag_id, ts, sum(energy) AS energy, sum(n_ok) AS n_ok, sum(n_gap) AS n_gap, sum(n_reset) AS n_reset,
         sum(minutes) AS minutes
    FROM (SELECT * FROM base UNION ALL SELECT * FROM extra) u
   GROUP BY tag_id, ts
),
expd AS (
  SELECT m.*, greatest(0, floor(extract(epoch FROM (
           least(CASE $4::text
                   WHEN 'hour' THEN m.ts + INTERVAL '1 hour'
                   WHEN 'day' THEN ((m.ts AT TIME ZONE 'Asia/Karachi') + INTERVAL '1 day') AT TIME ZONE 'Asia/Karachi'
                   ELSE ((m.ts AT TIME ZONE 'Asia/Karachi') + INTERVAL '1 month') AT TIME ZONE 'Asia/Karachi'
                 END, $11::timestamptz, now()) - greatest(m.ts, $10::timestamptz))) / 60))::bigint AS expected
    FROM merged m
)
SELECT tag_id, ts, trim_scale(round(energy, 6)) AS energy, n_ok::bigint AS n_ok, n_gap::bigint AS n_gap,
       n_reset::bigint AS n_reset, minutes::bigint AS minutes, expected AS expected_minutes,
       (n_reset = 0 AND n_gap = 0 AND minutes = expected) AS complete
  FROM expd
 ORDER BY tag_id, ts`;

const HOUR = 3_600_000;
const hourFloor = (ms: number) => Math.floor(ms / HOUR) * HOUR;
const hourCeil = (ms: number) => Math.ceil(ms / HOUR) * HOUR;
/** A stored minute counts when it starts before the cut, so a cut inside a minute keeps that minute. */
const minuteCeil = (ms: number) => Math.ceil(ms / 60_000) * 60_000;

/** PostgreSQL / TimescaleDB implementation (DB_ENGINE=postgres). */
/** The energy rollups cut days at site midnight (Asia/Karachi, UTC+5 all year). */
const SITE_OFFSET_MS = 5 * 3_600_000;

@Injectable()
export class PgHistoryRepository extends HistoryRepository {
  constructor(private readonly db: DbService) {
    super();
  }

  listDevices(): Promise<DeviceRecord[]> {
    return this.db.query<DeviceRecord>(
      `SELECT ${DEVICE_COLUMNS} FROM ${DEVICE_FROM} ORDER BY device.id`,
    );
  }

  async getDevice(id: string): Promise<DeviceRecord | null> {
    const rows = await this.db.query<DeviceRecord>(
      `SELECT ${DEVICE_COLUMNS} FROM ${DEVICE_FROM} WHERE device.id = $1`,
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
      `SELECT t.id, t.device_id, t.key, t.unit, t.is_counter, t.meta->>'counter_factor' AS counter_factor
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

  /**
   * Energy per tag. A tag of a retired device with a retirement date before `to` is read only up to that minute (C-4,
   * OD-05: counted for time before it; F-11: to the minute); every other tag reads the whole window. Callers that sum
   * decide which retired devices count at all (`retiredIdsForWindow`); this only cuts the end.
   */
  async energy(tagIds: number[], from: Date, to: Date, grain: Grain): Promise<EnergyRecord[]> {
    const cuts = await this.retirementCuts(tagIds, to);
    const groups = new Map<string | undefined, number[]>();
    for (const id of tagIds) {
      const end = cuts.get(id);
      groups.set(end, [...(groups.get(end) ?? []), id]);
    }
    const parts = await Promise.all(
      [...groups].map(([end, ids]) =>
        this.energyBetween(ids, from, to, grain, end ? { end: new Date(end) } : {}),
      ),
    );
    return parts.flat();
  }

  /**
   * Energy of tags that count from `cut.start` and up to `cut.end`, both to the minute. Without a cut inside the window
   * this is `ems_energy` over the window, whose edges are whole hours (the hour is the finest piece of the rollups).
   */
  async energyBetween(
    tagIds: number[],
    from: Date,
    to: Date,
    grain: Grain,
    cut: { start?: Date; end?: Date },
  ): Promise<EnergyRecord[]> {
    const f = from.getTime();
    const t = to.getTime();
    const start = cut.start && minuteCeil(cut.start.getTime());
    const end = cut.end && minuteCeil(cut.end.getTime());
    const startCut = start !== undefined && start > f ? start : undefined;
    const endCut = end !== undefined && end < t ? end : undefined;
    const lo = startCut ?? f;
    const hi = endCut ?? t;
    if ((end !== undefined && end <= f) || hi <= lo) return [];
    const iso = (ms: number) => new Date(ms).toISOString();
    if (startCut === undefined && endCut === undefined) {
      return this.db.query<EnergyRecord>(
        `SELECT tag_id, ts, energy, n_ok, n_gap, n_reset, minutes, expected_minutes, complete
           FROM ems_energy($1::integer[], $2::timestamptz, $3::timestamptz, $4::text)`,
        [tagIds, from.toISOString(), to.toISOString(), grain],
      );
    }
    const wholeFrom = startCut === undefined ? f : hourCeil(startCut);
    const wholeTo = endCut === undefined ? t : hourFloor(endCut);
    const parts: { a: number; b: number; head: boolean }[] = [];
    if (startCut !== undefined && startCut < wholeFrom)
      parts.push({ a: startCut, b: Math.min(wholeFrom, hi), head: true });
    // the part hour at the end, unless the part at the start already reaches it
    let tail = hi;
    if (endCut !== undefined) {
      tail = Math.max(wholeTo, hourFloor(f));
      if (tail < endCut && !(parts[0] && parts[0].b >= endCut))
        parts.push({ a: tail, b: endCut, head: false });
    }
    return this.db.query<EnergyRecord>(CUT_ENERGY_SQL, [
      tagIds,
      iso(wholeFrom),
      iso(Math.max(wholeFrom, wholeTo)),
      grain,
      parts.map((p) => iso(p.a)),
      parts.map((p) => iso(p.b)),
      parts.map((p) => p.head),
      iso(hi),
      iso(tail),
      iso(lo),
      iso(hi),
    ]);
  }

  async dataHours(tagIds: number[], from: Date, to: Date): Promise<DataHourRecord[]> {
    const cuts = await this.retirementCuts(tagIds, to);
    const groups = new Map<string, number[]>();
    for (const id of tagIds) {
      const end = cuts.get(id) ?? to.toISOString();
      groups.set(end, [...(groups.get(end) ?? []), id]);
    }
    const parts: DataHourRecord[][] = [];
    for (const [end, ids] of groups) {
      const cut = cuts.has(ids[0]!) ? minuteCeil(Date.parse(end)) : null;
      if (cut === null || cut >= to.getTime()) {
        parts.push(await this.groupHours(ids, from, to, to));
        continue;
      }
      // the hours before the cut one as ever, and of the cut one only the minutes before the cut
      const hour = hourFloor(cut);
      parts.push(await this.groupHours(ids, from, new Date(Math.max(from.getTime(), hour)), to));
      if (cut === hour) continue;
      const lo = new Date(Math.max(from.getTime(), hour));
      const rows = await this.energyBetween(ids, lo, to, 'hour', { end: new Date(cut) });
      parts.push(
        rows
          .filter((r) => r.energy !== null)
          .map((r) => {
            const inside = (cut - Math.max(r.ts.getTime(), from.getTime())) / 60_000;
            const minutes = Math.max(0, Math.min(Number(r.minutes), inside));
            return { ts: r.ts, minutes, estimated: Math.min(Number(r.n_gap), minutes) };
          })
          .filter((r) => r.minutes > 0),
      );
    }
    const best = new Map<number, DataHourRecord>();
    for (const r of parts.flat()) {
      const k = r.ts.getTime();
      const had = best.get(k);
      if (
        !had ||
        r.minutes > had.minutes ||
        (r.minutes === had.minutes && r.estimated < had.estimated)
      )
        best.set(k, r);
    }
    return [...best.values()].sort((a, b) => a.ts.getTime() - b.ts.getTime());
  }

  /**
   * The hours of tags that are read to the same end. A whole day (site midnight to midnight) on which one tag has
   * every minute measured (1,440 minutes, every one of them an ok minute: no gap, no reset, no counter rollover) is 24 hours of 60 minutes with nothing estimated, whatever
   * the other tags did: those days are read as day rows and never as hour rows (B-1; most days of a healthy meter).
   * The hour rows are read only for the other days, in runs.
   */
  private async groupHours(
    ids: number[],
    from: Date,
    end: Date,
    windowTo: Date,
  ): Promise<DataHourRecord[]> {
    const DAY = 86_400_000;
    const HOUR = 3_600_000;
    const dayStart = (ms: number) => Math.floor((ms + SITE_OFFSET_MS) / DAY) * DAY - SITE_OFFSET_MS;
    const f = from.getTime();
    const e = end.getTime();
    if (!(e > f)) return [];
    const firstFull = dayStart(f) < f ? dayStart(f) + DAY : dayStart(f);
    const lastFullEnd = dayStart(e);
    const full = new Set<number>();
    if (lastFullEnd - firstFull >= DAY) {
      const rows = await this.db.query<{ ts: Date }>(
        `SELECT DISTINCT x.ts
           FROM ems_energy($1::integer[], $2::timestamptz, $3::timestamptz, 'day') x
          WHERE x.complete AND x.minutes = 1440 AND x.n_ok = 1440 AND x.n_gap = 0 AND x.n_reset = 0 AND x.energy IS NOT NULL`,
        [ids, new Date(firstFull).toISOString(), new Date(lastFullEnd).toISOString()],
      );
      for (const r of rows) full.add(r.ts.getTime());
    }
    // the days that still need their hours, as runs of days
    const runs: [number, number][] = [];
    for (let d = dayStart(f); d < e; d += DAY) {
      if (full.has(d)) continue;
      const a = Math.max(d, f);
      const b = Math.min(d + DAY, e);
      const last = runs[runs.length - 1];
      if (last && last[1] === a) last[1] = b;
      else runs.push([a, b]);
    }
    const spans: [number, number][] =
      runs.length > 24 ? [[runs[0]![0], runs[runs.length - 1]![1]]] : runs;
    const out: DataHourRecord[] = [];
    for (const [a, b] of spans) {
      const rows = await this.db.query<{ ts: Date; minutes: number; estimated: number }>(
        // one row per hour: the tag with the most covered minutes (inside the window), the fewest estimated on a tie
        `SELECT DISTINCT ON (x.ts) x.ts, c.minutes::float8 AS minutes, least(x.n_gap, c.minutes)::float8 AS estimated
           FROM ems_energy($1::integer[], $2::timestamptz, $3::timestamptz, 'hour') x
          CROSS JOIN LATERAL (
            SELECT least(x.minutes, greatest(0, extract(epoch FROM (
                     least(x.ts + INTERVAL '1 hour', $4::timestamptz) - greatest(x.ts, $5::timestamptz))) / 60)) AS minutes
          ) c
          WHERE x.energy IS NOT NULL AND c.minutes > 0
          ORDER BY x.ts, c.minutes DESC, least(x.n_gap, c.minutes) ASC`,
        [
          ids,
          new Date(a).toISOString(),
          new Date(b).toISOString(),
          windowTo.toISOString(),
          from.toISOString(),
        ],
      );
      for (const r of rows)
        if (!full.has(dayStart(r.ts.getTime())))
          out.push({ ts: r.ts, minutes: Number(r.minutes), estimated: Number(r.estimated) });
    }
    for (const d of full)
      for (let h = 0; h < 24; h++)
        out.push({ ts: new Date(d + h * HOUR), minutes: 60, estimated: 0 });
    return out;
  }

  /** Gaps over 7 days (energy_unallocated): read with the same retirement cut as `energy`. A database that is not
   * migrated to 0021 yet has no such table and no such gaps. */
  async unallocated(tagIds: number[], from: Date, to: Date): Promise<UnallocatedRecord[]> {
    const cuts = await this.retirementCuts(tagIds, to);
    const groups = new Map<string, number[]>();
    for (const id of tagIds) {
      const end = cuts.get(id) ?? to.toISOString();
      groups.set(end, [...(groups.get(end) ?? []), id]);
    }
    try {
      const parts = await Promise.all(
        [...groups].map(([end, ids]) =>
          this.db.query<UnallocatedRecord>(
            `SELECT tag_id, energy::text AS energy
               FROM ems_energy_unallocated($1::integer[], $2::timestamptz, $3::timestamptz)`,
            [ids, from.toISOString(), end],
          ),
        ),
      );
      return parts.flat();
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (code === '42883' || code === '42P01') return [];
      throw e;
    }
  }

  async demandMinutes(
    tagIds: number[],
    kwhFactors: number[],
    from: Date,
    to: Date,
  ): Promise<DemandMinuteRecord[]> {
    if (tagIds.length === 0) return [];
    // A retired meter is read only up to its retirement date (OD-05), like `energy`.
    const cuts = await this.retirementCuts(tagIds, to);
    const upto = tagIds.map((id) => cuts.get(id) ?? to.toISOString());
    // Status 0 only: an estimated (gap), reset or rollover minute is never used for demand. Rows are read from the
    // window itself. A measured-zero stretch is one status 0 row of span_minutes; one that began before the window is
    // found through energy_zero_stretch (0021), however long it is.
    // Each tag comes back as ONE value of 16-byte records (first minute, span, delta) and the minutes are built here:
    // unpacking, joining and sorting a row per minute in the database took most of the time of a long range.
    const rows = await this.db.query<{ tag_id: number; data: Buffer }>(
      `SELECT tag_id, string_agg(rec, ''::bytea) AS data
         FROM (
           SELECT e.tag_id, int4send((date_part('epoch', e.bucket) / 60)::integer) || int4send(e.span_minutes)
                              || float8send(e.delta::float8) AS rec
             FROM energy_1m e
            WHERE e.tag_id = ANY($1::integer[]) AND e.status = 0
              AND e.bucket >= $2::timestamptz AND e.bucket < $3::timestamptz
           UNION ALL
           SELECT z.tag_id, int4send((date_part('epoch', z.bucket) / 60)::integer) || int4send(z.span_minutes)
                              || float8send(0::float8)
             FROM energy_zero_stretch z
            WHERE z.tag_id = ANY($1::integer[]) AND z.cur_time > $2::timestamptz AND z.bucket < $2::timestamptz
         ) r
        GROUP BY tag_id`,
      [tagIds, from.toISOString(), to.toISOString()],
    );
    return minutesOfRecords(
      new Map(rows.map((r) => [Number(r.tag_id), r.data])),
      tagIds.map((id, i) => ({ id, factor: kwhFactors[i]!, upto: Date.parse(upto[i]!) })),
      from.getTime(),
      to.getTime(),
    );
  }

  async firstCounterReading(tagIds: number[]): Promise<Date | null> {
    if (tagIds.length === 0) return null;
    // per tag the first row is an index probe on (tag_id, time); a reading a reviewer rejected is not a reading
    const rows = await this.db.query<{ first: Date | null }>(
      `SELECT min(f.time) AS first
         FROM unnest($1::integer[]) AS t(id)
        CROSS JOIN LATERAL (SELECT r.time FROM counter_reading r
                             WHERE r.tag_id = t.id AND r.quality = 0
                               AND NOT EXISTS (SELECT 1 FROM energy_guard_review v
                                                WHERE v.decision = 'reject' AND v.tag_id = r.tag_id
                                                  AND v.rejected_time = r.time AND v.rejected_value = r.value)
                             ORDER BY r.time LIMIT 1) f`,
      [tagIds],
    );
    return rows[0]?.first ?? null;
  }

  /** tag id -> ISO end for the tags of retired devices whose date is before the window end
   * (a date at or before the window start leaves nothing to read: the meter's own view is cut too). */
  private async retirementCuts(tagIds: number[], to: Date): Promise<Map<number, string>> {
    if (tagIds.length === 0) return new Map();
    const rows = await this.db.query<{ id: number; retired_at: Date }>(
      `SELECT t.id, r.retired_at
         FROM tag t
         JOIN device d ON d.id = t.device_id AND NOT d.enabled
         JOIN app.device_retirement r ON r.device_id = d.id
        WHERE t.id = ANY($1::integer[]) AND r.retired_at < $2::timestamptz`,
      [tagIds, to.toISOString()],
    );
    return new Map(rows.map((r) => [Number(r.id), r.retired_at.toISOString()]));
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
    const rows = await this.db.query<{ device_id: string; tags: string; enabled_at: Date | null }>(
      `SELECT d.id AS device_id, count(*) AS tags, d.enabled_at
         FROM device d JOIN tag t ON t.device_id = d.id
        WHERE d.enabled AND NOT t.is_counter AND ($1::text IS NULL OR d.site_id = $1::text)
        GROUP BY d.id ORDER BY d.id`,
      [siteId],
    );
    return rows.map((r) => ({
      device_id: r.device_id,
      tags: Number(r.tags),
      enabled_at: r.enabled_at,
    }));
  }

  /**
   * `starts` (optional) gives a device its own lower bound: it is counted from max(from, starts[device]), the same
   * start its expected minutes use (a meter switched on later must not count good minutes from before that).
   */
  async dataHealth(
    deviceIds: string[],
    from: Date,
    to: Date,
    starts?: ReadonlyMap<string, Date>,
  ): Promise<DataHealthRecord[]> {
    if (deviceIds.length === 0) return [];
    // T-SQL equivalent is documented on HistoryRepository.dataHealth (add the per-device start as a join).
    // `s.bucket >= $4` (the fixed window start) is redundant with the per-meter start (every start is >= from) but is
    // what lets the planner exclude whole chunks at plan time; without it a long history is scanned.
    const fromMs = from.getTime();
    const fromAt = deviceIds.map(
      (id) => new Date(Math.max(fromMs, starts?.get(id)?.getTime() ?? fromMs)),
    );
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
         JOIN unnest($1::text[], $3::timestamptz[]) AS w(device_id, from_at) ON w.device_id = t.device_id
        WHERE NOT t.is_counter
          AND s.bucket >= $4::timestamptz AND s.bucket >= w.from_at AND s.bucket < $2::timestamptz
        GROUP BY t.device_id`,
      [deviceIds, to.toISOString(), fromAt.map((d) => d.toISOString()), from.toISOString()],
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

  /**
   * Read from device_last_good (migration 0026), which the collector keeps: no history search. A value later than the
   * database clock (left by a clock that has since been corrected) is ignored, so it cannot hide an outage.
   */
  async lastGoodReadings(deviceIds: string[]): Promise<LastGoodRecord[]> {
    if (deviceIds.length === 0) return [];
    return this.db.query<LastGoodRecord>(
      `SELECT device_id, last_good_at AS last_bucket FROM device_last_good
        WHERE device_id = ANY($1::text[]) AND last_good_at <= now()`,
      [deviceIds],
    );
  }

  async collectorStatus(): Promise<CollectorStatusRecord> {
    const rows = await this.db.query<{
      db_now: Date;
      first_started_at: Date | null;
      beat_age_s: string | null;
    }>(
      `SELECT now() AS db_now, h.first_started_at,
              extract(epoch FROM (now() - h.beat_at)) AS beat_age_s
         FROM (SELECT 1) x LEFT JOIN collector_heartbeat h ON true`,
    );
    const r = rows[0]!;
    return {
      db_now: r.db_now,
      first_started_at: r.first_started_at,
      beat_age_s: r.beat_age_s === null ? null : Number(r.beat_age_s),
    };
  }
}
