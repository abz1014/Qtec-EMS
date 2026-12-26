import { Injectable } from '@nestjs/common';
import type { EnergyReviewDecision } from '@qtech-ems/contracts';
import { AppDbService } from './app-db.service';

/**
 * Held energy readings (migration PG 0029, docs/db-contract.md 3.9). PostgreSQL only: SQL Server is frozen, the
 * service answers there before anything is read. Times are compared and passed as whole microseconds, so no
 * precision is lost on the way through JavaScript.
 */

/** A held jump by its tag and the times of its two readings (microseconds since 1970). */
export interface HeldKey {
  tagId: number;
  prevUs: string;
  curUs: string;
}

export interface HeldRow {
  tag_id: number;
  prev_us: string;
  cur_us: string;
  prev_time: Date;
  cur_time: Date;
  prev_value: string;
  cur_value: string;
  /** The energy of the jump and the limit, in `jump_unit` and the matching power unit. */
  jump_kwh: string;
  jump_unit: 'kWh' | 'kvarh' | 'kVAh';
  limit_kw: string;
  tolerance: string;
  limit_source: 'entered' | 'derived' | 'default' | null;
  held_at: Date | null;
  tag_key: string;
  unit: string | null;
  device_id: string;
  device_name: string;
  enabled: boolean;
  site_id: string;
  site_name: string;
  retired_at: Date | null;
  review_id: string | null;
  decision: EnergyReviewDecision | null;
  rejected_us: string | null;
  reviewed_by: string | null;
  reviewed_at: Date | null;
  note: string | null;
  /** The recount of a reviewed jump has not finished: it is still queued, or the held row is still there. */
  recount_waiting: boolean;
  /** The id of the jump that is held again (see the contract), and whether it still waits for a decision. */
  held_again_id: string | null;
  held_again_open: boolean;
}

export interface ReadingRow {
  time: Date;
  us: string;
  value: string;
  /** The tag's unit now, which the stored readings are in. */
  unit: string | null;
  rejected: boolean;
}

export interface HeldFilter {
  siteId?: string;
  deviceId?: string;
  /** Any of these; empty = no restriction. */
  deviceIds?: readonly string[];
  from?: Date;
  to?: Date;
}

/** What was saved, read in the same transaction: the jump as it was, so the audit entry needs no later read. */
export interface SavedReview {
  reviewId: string;
  held: HeldRow;
  /** Reject: the other open jumps that had the rejected reading. */
  alsoClosed: string[];
}

export type ReviewOutcome = SavedReview | 'not_held' | 'changed' | 'already' | 'bad' | 'busy';

export interface ReviewRequest {
  decision: EnergyReviewDecision;
  wrongReading: 'previous' | 'current' | null;
  by: string;
  note: string;
  /** The counter values the user was shown. */
  previousValue: number;
  currentValue: number;
}

/** The advisory lock of the energy calculation (and of ems_energy_review). */
const ENERGY_LOCK = '297650028545';
/**
 * Pauses before trying for the lock again. No connection is held during a pause: the pool has only a few, and
 * sign-in and the session check use them too, so a decision never queues for the lock.
 */
const LOCK_RETRY_MS = [300, 700];

const us = (column: string) => `(extract(epoch FROM ${column}) * 1000000)::bigint`;

const METER = `t.key AS tag_key, t.unit, d.id AS device_id, d.name AS device_name, d.enabled,
  s.id AS site_id, s.name AS site_name, CASE WHEN NOT d.enabled THEN r.retired_at END AS retired_at`;
const METER_JOIN = (alias: string) => `JOIN public.tag t ON t.id = ${alias}.tag_id
  JOIN public.device d ON d.id = t.device_id
  JOIN public.site s ON s.id = d.site_id
  LEFT JOIN app.device_retirement r ON r.device_id = d.id`;

const columns = (
  a: string,
) => `${a}.tag_id, ${us(`${a}.prev_time`)} AS prev_us, ${us(`${a}.cur_time`)} AS cur_us,
  ${a}.prev_time, ${a}.cur_time, ${a}.prev_value, ${a}.cur_value, ${a}.jump_kwh, ${a}.limit_kw, ${a}.tolerance`;

const OPEN = `SELECT ${columns('h')}, h.jump_unit, h.limit_source, h.held_at, ${METER},
    NULL::bigint AS review_id, NULL::text AS decision, NULL::bigint AS rejected_us, NULL::text AS reviewed_by,
    NULL::timestamptz AS reviewed_at, NULL::text AS note, false AS recount_waiting, NULL::text AS held_again_id,
    false AS held_again_open
  FROM public.energy_held_open h ${METER_JOIN('h')}`;

/**
 * The counter's unit when the jump was reviewed (a unit can be corrected later); the tag's unit only for a record
 * without one. The second expression is the unit of jump_kwh, derived from it as energy_held_open does.
 */
const REVIEW_UNIT = `coalesce(v.unit, t.unit)`;
const JUMP_UNIT = `CASE WHEN ${REVIEW_UNIT} ~* 'varh$' THEN 'kvarh' WHEN ${REVIEW_UNIT} ~* 'vah$' THEN 'kVAh' ELSE 'kWh' END`;

const itemId = (a: string) =>
  `${a}.tag_id || '.' || ${us(`${a}.prev_time`)} || '.' || ${us(`${a}.cur_time`)}`;

/**
 * A later jump of the same tag that spans a rejected one: the stretch between the good readings. `rank` puts one
 * that still waits for a decision first.
 */
const spanning = (
  table: string,
  rank: string,
) => `SELECT ${rank} AS rank, x.prev_time, x.cur_time, ${itemId('x')} AS id
  FROM public.${table} x
 WHERE x.tag_id = v.tag_id AND x.prev_time <= v.prev_time AND x.cur_time >= v.cur_time
   AND (x.prev_time, x.cur_time) <> (v.prev_time, v.cur_time) AND v.decision = 'reject'`;

/**
 * An accepted jump that is out of the totals again: a held jump that overlaps it in time and is not the very jump
 * that was accepted (a later reading in the same minute, or a changed value, gives another jump).
 */
const overlapping = (
  table: string,
  rank: string,
) => `SELECT ${rank} AS rank, x.prev_time, x.cur_time, ${itemId('x')} AS id
  FROM public.${table} x
 WHERE x.tag_id = v.tag_id AND x.prev_time < v.cur_time AND x.cur_time > v.prev_time
   AND (x.prev_time, x.cur_time, x.prev_value, x.cur_value)
       IS DISTINCT FROM (v.prev_time, v.cur_time, v.prev_value, v.cur_value) AND v.decision = 'accept'`;

/** 1: the held jump x still waits for a decision (energy_held has one row per counter and earlier reading). */
const HELD_RANK = `CASE WHEN EXISTS (SELECT 1 FROM public.energy_held_open o
    WHERE o.tag_id = x.tag_id AND o.prev_time = x.prev_time) THEN 1 ELSE 2 END`;

const first = (arms: string[]) =>
  `(SELECT a.id, a.rank FROM (${arms.join(' UNION ALL ')}) a ORDER BY a.rank, a.prev_time, a.cur_time DESC LIMIT 1)`;

/**
 * A recount counts as finished only when its row has left ems_late_range: the job deletes it after the hourly and
 * daily rollups are refreshed, while the 5-minute calculation can drop the held row long before that.
 */
const REVIEWED = `SELECT ${columns('v')}, ${JUMP_UNIT} AS jump_unit, v.limit_source, v.held_at,
    ${METER.replace('t.unit', `${REVIEW_UNIT} AS unit`)},
    v.id AS review_id, v.decision, ${us('v.rejected_time')} AS rejected_us, v.reviewed_by, v.reviewed_at, v.note,
    (h.tag_id IS NOT NULL OR EXISTS (SELECT 1 FROM public.ems_late_range l
       WHERE l.kind = 'counter' AND l.tag_id = v.tag_id AND l.t_from <= v.cur_time AND l.t_to >= v.prev_time)
    ) AS recount_waiting,
    again.id AS held_again_id,
    coalesce(again.rank = 1, false) AS held_again_open
  FROM public.energy_guard_review v ${METER_JOIN('v')}
  LEFT JOIN LATERAL ${first([
    spanning('energy_held', HELD_RANK),
    spanning('energy_guard_review', '3'),
    overlapping('energy_held', HELD_RANK),
  ])} again ON true
  LEFT JOIN public.energy_held h ON h.tag_id = v.tag_id AND h.prev_time = v.prev_time AND h.cur_time = v.cur_time
    AND h.prev_value = v.prev_value AND h.cur_value = v.cur_value`;

/**
 * The decisions with what the list filters and orders by, and nothing that has to be worked out per row: the page is
 * picked from these, and REVIEWED ("held again" and the rest) runs for its rows only.
 */
const REVIEW_KEYS = `SELECT v.id AS review_id, s.id AS site_id, d.id AS device_id, v.cur_time, v.reviewed_at,
    v.tag_id, ${us('v.prev_time')} AS prev_us
  FROM public.energy_guard_review v ${METER_JOIN('v')}`;

const keyMatch = (a: string) =>
  `${a}.tag_id = $1 AND ${us(`${a}.prev_time`)} = $2::bigint AND ${us(`${a}.cur_time`)} = $3::bigint`;
const params = (k: HeldKey) => [k.tagId, k.prevUs, k.curUs];

@Injectable()
export class PgEnergyReviewRepository {
  constructor(private readonly db: AppDbService) {}

  /**
   * One page of open or reviewed jumps. `timeColumn` is what `from`/`to` filter and what the page is ordered by
   * (newest first): the later reading of the jump, or the time of the decision.
   */
  async list(
    status: 'open' | 'reviewed',
    timeColumn: 'cur_time' | 'reviewed_at',
    filter: HeldFilter,
    limit: number,
    offset: number,
  ): Promise<{ rows: HeldRow[]; total: number }> {
    const where: string[] = [];
    const args: unknown[] = [];
    const add = (sql: string, v: unknown) => {
      args.push(v);
      where.push(sql.replace('?', `$${args.length}`));
    };
    if (filter.siteId) add('site_id = ?', filter.siteId);
    if (filter.deviceId) add('device_id = ?', filter.deviceId);
    if (filter.deviceIds?.length) add('device_id = ANY(?::text[])', filter.deviceIds);
    if (filter.from) add(`${timeColumn} >= ?::timestamptz`, filter.from.toISOString());
    if (filter.to) add(`${timeColumn} < ?::timestamptz`, filter.to.toISOString());
    const from = `FROM (${status === 'open' ? OPEN : REVIEW_KEYS}) x ${
      where.length ? `WHERE ${where.join(' AND ')}` : ''
    }`;
    const [count] = await this.db.query<{ n: string }>(`SELECT count(*) AS n ${from}`, args);
    // two decisions can share the time, the counter and the earlier reading: the newer one comes first
    const order = `${timeColumn} DESC, tag_id, prev_us DESC${status === 'open' ? '' : ', review_id DESC'}`;
    const page = <T extends object>(columns: string) =>
      this.db.query<T>(
        `SELECT ${columns} ${from} ORDER BY ${order}
          LIMIT $${args.length + 1} OFFSET $${args.length + 2}`,
        [...args, limit, offset],
      );
    const rows =
      status === 'open' ? await page<HeldRow>('*') : await this.reviewed(await page('review_id'));
    return { rows, total: Number(count.n) };
  }

  /** The full rows of these decisions, in the order given. */
  private async reviewed(keys: { review_id?: string }[]): Promise<HeldRow[]> {
    if (keys.length === 0) return [];
    return this.db.query<HeldRow>(
      `${REVIEWED} WHERE v.id = ANY($1::bigint[]) ORDER BY array_position($1::bigint[], v.id)`,
      [keys.map((k) => k.review_id)],
    );
  }

  /**
   * What the figures of a report leave out: the open jumps of these meters and counters that touch the period, per
   * meter, and the decisions on such jumps the totals do not include yet. Two statements, whatever the number of
   * meters. A jump is placed by its minute (one ending at 06:00:05 is in the period that ends at 06:00), and a
   * retired meter counts up to its retirement only, as its energy does.
   */
  async heldInPeriod(q: {
    deviceIds: readonly string[];
    tagKeys: readonly string[];
    from: Date;
    to: Date;
  }): Promise<{ open: { name: string; readings: number }[]; waiting: number }> {
    const args = [q.deviceIds, q.tagKeys, q.from.toISOString(), q.to.toISOString()];
    const scope = (a: string) => `d.id = ANY($1::text[]) AND t.key = ANY($2::text[])
      AND ${a}.cur_time > $3::timestamptz AND date_trunc('minute', ${a}.cur_time) > $3::timestamptz
      AND (${a}.prev_time < $4::timestamptz OR date_trunc('minute', ${a}.cur_time) <= $4::timestamptz)
      AND (d.enabled OR r.retired_at IS NULL
           OR (r.retired_at > $3::timestamptz AND ${a}.prev_time < r.retired_at))
      -- a figure made from several counters (power factor) leaves out a meter that lacks one of them
      AND (SELECT count(DISTINCT k.key) FROM public.tag k
            WHERE k.device_id = d.id AND k.key = ANY($2::text[])) = cardinality($2::text[])`;
    // the name in the plant tree, which is what a report calls the meter
    const NAMED = `LEFT JOIN app.hierarchy_node n ON n.site_id = d.site_id AND n.device_id = d.id`;
    const [open, waiting] = await Promise.all([
      this.db.query<{ name: string; readings: string }>(
        `SELECT COALESCE(n.name, d.name) AS name, count(*) AS readings
           FROM public.energy_held_open h ${METER_JOIN('h')} ${NAMED}
          WHERE ${scope('h')} GROUP BY d.id, d.name, n.name ORDER BY 1, d.id`,
        args,
      ),
      // waiting as in REVIEWED: still queued for the recount, or the held row is still there
      this.db.query<{ n: string }>(
        `SELECT count(*) AS n FROM public.energy_guard_review v ${METER_JOIN('v')}
          -- the queue is read once, as one set of time spans per counter: not once for each decision, and not
          -- joined with every decision there is, so one busy counter does not slow the report of another meter
          LEFT JOIN (SELECT l.tag_id, range_agg(tstzrange(l.t_from, l.t_to, '[]')) AS spans
              FROM public.ems_late_range l WHERE l.kind = 'counter' GROUP BY l.tag_id) q ON q.tag_id = v.tag_id
          WHERE ${scope('v')} AND v.decision <> 'meter_replaced'
            AND (EXISTS (SELECT 1 FROM public.energy_held h WHERE h.tag_id = v.tag_id
                   AND h.prev_time = v.prev_time AND h.cur_time = v.cur_time
                   AND h.prev_value = v.prev_value AND h.cur_value = v.cur_value)
              OR q.spans && tstzrange(v.prev_time, v.cur_time, '[]'))`,
        args,
      ),
    ]);
    return {
      open: open.map((o) => ({ name: o.name, readings: Number(o.readings) })),
      waiting: Number(waiting[0]?.n ?? 0),
    };
  }

  /** The jump with exactly these two readings: open first, else its review. */
  async find(key: HeldKey): Promise<HeldRow | null> {
    const open = await this.db.query<HeldRow>(`${OPEN} WHERE ${keyMatch('h')}`, params(key));
    if (open[0]) return open[0];
    const done = await this.db.query<HeldRow>(
      `${REVIEWED} WHERE ${keyMatch('v')} ORDER BY v.id DESC LIMIT 1`,
      params(key),
    );
    return done[0] ?? null;
  }

  async byReviewId(reviewId: string): Promise<HeldRow | null> {
    const rows = await this.db.query<HeldRow>(`${REVIEWED} WHERE v.id = $1::bigint`, [reviewId]);
    return rows[0] ?? null;
  }

  /**
   * The review that decided this jump: its own, or the rejection of one of its two readings through the jump
   * next to it.
   */
  async decidedBy(key: HeldKey): Promise<HeldRow | null> {
    const rows = await this.db.query<HeldRow>(
      `${REVIEWED} WHERE (${keyMatch('v')}) OR (v.tag_id = $1 AND v.decision = 'reject'
         AND ${us('v.rejected_time')} IN ($2::bigint, $3::bigint)) ORDER BY v.id DESC LIMIT 1`,
      params(key),
    );
    return rows[0] ?? null;
  }

  /**
   * Good readings of the tag around the jump, in time order: `each` before it and after it, and between the two
   * readings of the jump the first 48. The two readings themselves are always there.
   */
  readings(key: HeldKey, each: number): Promise<ReadingRow[]> {
    const side = (cond: string, order: 'ASC' | 'DESC', limit: number) => `(
      SELECT c.time, c.value FROM public.counter_reading c
       WHERE c.tag_id = $1 AND c.quality = 0 AND c.value IS NOT NULL AND ${cond}
       ORDER BY c.time ${order} LIMIT ${limit})`;
    const at = (p: string) => `(timestamptz 'epoch' + ${p}::bigint * interval '1 microsecond')`;
    return this.db.query<ReadingRow>(
      `SELECT x.time, ${us('x.time')} AS us, x.value,
          (SELECT t.unit FROM public.tag t WHERE t.id = $1) AS unit,
          EXISTS (SELECT 1 FROM public.energy_guard_review v WHERE v.decision = 'reject' AND v.tag_id = $1
                     AND v.rejected_time = x.time AND v.rejected_value = x.value) AS rejected
         FROM (${side(`c.time < ${at('$2')}`, 'DESC', each)}
               UNION ALL ${side(`c.time = ${at('$2')}`, 'ASC', 1)}
               UNION ALL ${side(`c.time > ${at('$2')} AND c.time < ${at('$3')}`, 'ASC', 48)}
               UNION ALL ${side(`c.time = ${at('$3')}`, 'ASC', 1)}
               UNION ALL ${side(`c.time > ${at('$3')}`, 'ASC', each)}) x
        ORDER BY x.time`,
      params(key),
    );
  }

  /**
   * Records the decision with ems_energy_review, which also queues the recount. The lock of the energy
   * calculation is taken first, so the row that is checked is the row that is reviewed. When it is taken, the
   * connection is given back and the lock is tried again after a pause; then the answer is "busy".
   */
  async review(key: HeldKey, request: ReviewRequest): Promise<ReviewOutcome> {
    for (let attempt = 0; ; attempt++) {
      const outcome = await this.tryReview(key, request);
      if (outcome !== 'locked') return outcome;
      if (attempt >= LOCK_RETRY_MS.length) return 'busy';
      await new Promise((resolve) => setTimeout(resolve, LOCK_RETRY_MS[attempt]));
    }
  }

  private async tryReview(key: HeldKey, request: ReviewRequest): Promise<ReviewOutcome | 'locked'> {
    const { decision, wrongReading, by, note } = request;
    try {
      return await this.db.transaction(async (tx) => {
        const [lock] = await tx.query<{ got: boolean }>(
          `SELECT pg_try_advisory_xact_lock(${ENERGY_LOCK}) AS got`,
        );
        if (!lock.got) return 'locked';
        // ems_energy_review takes the same lock, which this transaction now holds, so it does not wait for it.
        // This limit is for any other lock it meets.
        await tx.execute(`SET LOCAL lock_timeout = '2s'`);
        // the times as text too: a Date would lose the microseconds
        const [held] = await tx.query<HeldRow & { prev_text: string; cur_text: string }>(
          `SELECT o.*, x.prev_time::text AS prev_text, x.cur_time::text AS cur_text
             FROM (${OPEN} WHERE ${keyMatch('h')}) o
             JOIN public.energy_held x ON x.tag_id = o.tag_id AND x.prev_time = o.prev_time`,
          params(key),
        );
        if (!held) return 'not_held';
        if (
          Number(held.prev_value) !== request.previousValue ||
          Number(held.cur_value) !== request.currentValue
        ) {
          return 'changed';
        }
        let rejected: string | null = null;
        let alsoClosed: string[] = [];
        if (wrongReading !== null) {
          rejected = wrongReading === 'previous' ? held.prev_text : held.cur_text;
          const others = await tx.query<{ id: string }>(
            `SELECT ${itemId('h')} AS id FROM public.energy_held_open h
              WHERE h.tag_id = $1 AND $2::timestamptz IN (h.prev_time, h.cur_time) AND h.prev_time <> $3::timestamptz
              ORDER BY h.prev_time`,
            [key.tagId, rejected, held.prev_text],
          );
          alsoClosed = others.map((x) => x.id);
        }
        const [saved] = await tx.query<{ review_id: string }>(
          `SELECT review_id FROM public.ems_energy_review($1, $2::timestamptz, $3, $4::timestamptz, $5, $6)`,
          [key.tagId, held.prev_text, decision, rejected, by, note],
        );
        return { reviewId: String(saved.review_id), held, alsoClosed };
      });
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === 'P0002') return 'not_held';
      if (code === '23505') return 'already';
      if (code === '22023' || code === '23514') return 'bad';
      if (code === '55P03' || code === '57014') return 'busy';
      throw err;
    }
  }
}
