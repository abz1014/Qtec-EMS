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
  jump_kwh: string;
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
  /** The held row of a reviewed jump is still there: the recount has not run yet. */
  still_held: boolean;
}

export interface ReadingRow {
  time: Date;
  us: string;
  value: string;
  rejected: boolean;
}

export interface HeldFilter {
  siteId?: string;
  deviceId?: string;
  from?: Date;
  to?: Date;
}

export type ReviewOutcome = 'done' | 'not_held' | 'already' | 'bad' | 'busy';

/** The advisory lock of the energy calculation (and of ems_energy_review). */
const ENERGY_LOCK = '297650028545';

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

const OPEN = `SELECT ${columns('h')}, h.limit_source, h.held_at, ${METER},
    NULL::bigint AS review_id, NULL::text AS decision, NULL::bigint AS rejected_us, NULL::text AS reviewed_by,
    NULL::timestamptz AS reviewed_at, NULL::text AS note, true AS still_held
  FROM public.energy_held_open h ${METER_JOIN('h')}`;

const REVIEWED = `SELECT ${columns('v')}, h.limit_source, h.held_at, ${METER},
    v.id AS review_id, v.decision, ${us('v.rejected_time')} AS rejected_us, v.reviewed_by, v.reviewed_at, v.note,
    h.tag_id IS NOT NULL AS still_held
  FROM public.energy_guard_review v ${METER_JOIN('v')}
  LEFT JOIN public.energy_held h ON h.tag_id = v.tag_id AND h.prev_time = v.prev_time AND h.cur_time = v.cur_time
    AND h.prev_value = v.prev_value AND h.cur_value = v.cur_value`;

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
    if (filter.from) add(`${timeColumn} >= ?::timestamptz`, filter.from.toISOString());
    if (filter.to) add(`${timeColumn} < ?::timestamptz`, filter.to.toISOString());
    const from = `FROM (${status === 'open' ? OPEN : REVIEWED}) x ${
      where.length ? `WHERE ${where.join(' AND ')}` : ''
    }`;
    const [count] = await this.db.query<{ n: string }>(`SELECT count(*) AS n ${from}`, args);
    const rows = await this.db.query<HeldRow>(
      `SELECT * ${from} ORDER BY ${timeColumn} DESC, tag_id, prev_us DESC
        LIMIT $${args.length + 1} OFFSET $${args.length + 2}`,
      [...args, limit, offset],
    );
    return { rows, total: Number(count.n) };
  }

  /** The jump with exactly these two readings: open first, else its review. */
  async find(key: HeldKey): Promise<HeldRow | null> {
    const open = await this.db.query<HeldRow>(`${OPEN} WHERE ${keyMatch('h')}`, params(key));
    if (open[0]) return open[0];
    const done = await this.db.query<HeldRow>(
      `${REVIEWED} WHERE ${keyMatch('v')} ORDER BY v.id LIMIT 1`,
      params(key),
    );
    return done[0] ?? null;
  }

  /**
   * The review that decided this jump: its own, or the rejection of one of its two readings through the jump
   * next to it.
   */
  async decidedBy(key: HeldKey): Promise<HeldRow | null> {
    const rows = await this.db.query<HeldRow>(
      `${REVIEWED} WHERE (${keyMatch('v')}) OR (v.tag_id = $1 AND v.decision = 'reject'
         AND ${us('v.rejected_time')} IN ($2::bigint, $3::bigint)) ORDER BY v.id LIMIT 1`,
      params(key),
    );
    return rows[0] ?? null;
  }

  /** Good readings of the tag around the jump, in time order: `each` before it and after it. */
  readings(key: HeldKey, each: number): Promise<ReadingRow[]> {
    const side = (cond: string, order: 'ASC' | 'DESC', limit: number) => `(
      SELECT c.time, c.value FROM public.counter_reading c
       WHERE c.tag_id = $1 AND c.quality = 0 AND c.value IS NOT NULL AND ${cond}
       ORDER BY c.time ${order} LIMIT ${limit})`;
    const at = (p: string) => `(timestamptz 'epoch' + ${p}::bigint * interval '1 microsecond')`;
    return this.db.query<ReadingRow>(
      `SELECT x.time, ${us('x.time')} AS us, x.value,
          EXISTS (SELECT 1 FROM public.energy_guard_review v WHERE v.decision = 'reject' AND v.tag_id = $1
                     AND v.rejected_time = x.time AND v.rejected_value = x.value) AS rejected
         FROM (${side(`c.time < ${at('$2')}`, 'DESC', each)}
               UNION ALL ${side(`c.time >= ${at('$2')} AND c.time <= ${at('$3')}`, 'ASC', 50)}
               UNION ALL ${side(`c.time > ${at('$3')}`, 'ASC', each)}) x
        ORDER BY x.time`,
      params(key),
    );
  }

  /**
   * Records the decision with ems_energy_review, which also queues the recount. The lock of the energy
   * calculation is taken first, so the row that is checked is the row that is reviewed.
   */
  async review(
    key: HeldKey,
    decision: EnergyReviewDecision,
    wrongReading: 'previous' | 'current' | null,
    by: string,
    note: string,
  ): Promise<ReviewOutcome> {
    try {
      return await this.db.transaction(async (tx) => {
        // below the pool's statement_timeout, so a long energy job gives a clear "busy" answer
        await tx.execute(`SET LOCAL lock_timeout = '8s'`);
        await tx.execute(`SELECT pg_advisory_xact_lock(${ENERGY_LOCK})`);
        const [held] = await tx.query<{ prev_time: string; cur_time: string }>(
          `SELECT h.prev_time::text AS prev_time, h.cur_time::text AS cur_time
             FROM public.energy_held h WHERE ${keyMatch('h')}`,
          params(key),
        );
        if (!held) return 'not_held';
        const rejected =
          wrongReading === null
            ? null
            : wrongReading === 'previous'
              ? held.prev_time
              : held.cur_time;
        await tx.execute(
          `SELECT review_id FROM public.ems_energy_review($1, $2::timestamptz, $3, $4::timestamptz, $5, $6)`,
          [key.tagId, held.prev_time, decision, rejected, by, note],
        );
        return 'done';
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

  /** The next start of the job that runs the queued recounts, when it is scheduled ahead. */
  async nextRecount(): Promise<Date | null> {
    const rows = await this.db.query<{ next_start: Date | null }>(
      `SELECT CASE WHEN s.next_start > now() THEN s.next_start END AS next_start
         FROM timescaledb_information.jobs j
         JOIN timescaledb_information.job_stats s ON s.job_id = j.job_id
        WHERE j.proc_name = 'ems_late_data_job'
        LIMIT 1`,
    );
    return rows[0]?.next_start ?? null;
  }
}
