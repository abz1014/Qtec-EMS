import { Client } from 'pg';

/**
 * Database side of `counters correct-unit` (migration 0030, F-5). PostgreSQL only. It uses a plain client on
 * purpose: the API pools have a statement timeout and a long history takes longer than that.
 */
export interface CounterTag {
  id: number;
  unit: string | null;
  name: string;
  /** The unit and factor the collector wants; set while it holds the counter. */
  pending_unit: string | null;
  pending_factor: string | null;
  counter_factor: string;
}

export interface UnitCorrection {
  id: string;
  factor: string;
  t_from: Date;
  t_to: Date;
  completed_at: Date | null;
}

export interface CorrectionPreview {
  readings: string;
  energy: string;
  unallocated: string;
  jumps: string;
  reviews: string;
  first: Date | null;
  last: Date | null;
}

export interface SampleReading {
  time: Date;
  value: string;
  after: string;
}

const CORRECTION = `SELECT id, factor::text, t_from, t_to, completed_at FROM ems_unit_correction`;

export class PgUnitCorrectionRepository {
  private constructor(private readonly db: Client) {}

  static async connect(connectionString: string): Promise<PgUnitCorrectionRepository> {
    const db = new Client({ connectionString, application_name: 'qtech-ems-correction' });
    await db.connect();
    return new PgUnitCorrectionRepository(db);
  }

  close(): Promise<void> {
    return this.db.end();
  }

  async counter(meter: string, key: string): Promise<CounterTag | undefined> {
    const r = await this.db.query<CounterTag>(
      `SELECT t.id, t.unit, d.name, t.meta->>'pending_unit' AS pending_unit,
              t.meta->>'pending_factor' AS pending_factor, coalesce(t.meta->>'counter_factor', '1') AS counter_factor
         FROM tag t JOIN device d ON d.id = t.device_id
        WHERE t.device_id = $1 AND t.key = $2 AND t.is_counter`,
      [meter, key],
    );
    return r.rows[0];
  }

  async correctionOfTag(tagId: number): Promise<UnitCorrection | undefined> {
    const r = await this.db.query<UnitCorrection>(
      `${CORRECTION} WHERE tag_id = $1 ORDER BY id DESC LIMIT 1`,
      [tagId],
    );
    return r.rows[0];
  }

  /** Corrects the raw rows in one transaction (ems_correct_counter_unit). */
  async correct(
    tagId: number,
    factor: string,
    reason: string,
    by: string,
  ): Promise<UnitCorrection> {
    const { id } = (
      await this.db.query<{ id: string }>(
        `SELECT ems_correct_counter_unit($1, $2::numeric, $3, $4) AS id`,
        [tagId, factor, reason, by],
      )
    ).rows[0];
    return (await this.db.query<UnitCorrection>(`${CORRECTION} WHERE id = $1`, [id])).rows[0];
  }

  /** Not inside a transaction: a continuous aggregate cannot be refreshed there. */
  async refresh(rollup: string, c: UnitCorrection): Promise<void> {
    await this.db.query(`CALL ems_refresh_late_cagg($1, $2, $3)`, [rollup, c.t_from, c.t_to]);
  }

  /** Marks the correction done and writes its audit entry; returns the row counts. */
  async finish(id: string) {
    await this.db.query(`SELECT ems_finish_unit_correction($1)`, [id]);
    const r = await this.db.query<{
      counter_rows: string;
      energy_rows: string;
      unallocated_rows: string;
    }>(
      `SELECT counter_rows, energy_rows, unallocated_rows FROM ems_unit_correction WHERE id = $1`,
      [id],
    );
    return r.rows[0];
  }

  async preview(tagId: number): Promise<CorrectionPreview> {
    const r = await this.db.query<CorrectionPreview>(
      `SELECT (SELECT count(*) FROM counter_reading WHERE tag_id = $1 AND value IS NOT NULL) AS readings,
              (SELECT count(*) FROM energy_1m WHERE tag_id = $1) AS energy,
              (SELECT count(*) FROM energy_unallocated WHERE tag_id = $1) AS unallocated,
              (SELECT count(*) FROM energy_held WHERE tag_id = $1) AS jumps,
              (SELECT count(*) FROM energy_guard_review WHERE tag_id = $1) AS reviews,
              (SELECT min(time) FROM counter_reading WHERE tag_id = $1 AND value IS NOT NULL) AS first,
              (SELECT max(time) FROM counter_reading WHERE tag_id = $1 AND value IS NOT NULL) AS last`,
      [tagId],
    );
    return r.rows[0];
  }

  /** The first or last three readings with the value they will have. */
  async sample(
    tagId: number,
    pending: string,
    saved: string,
    which: 'first' | 'last',
  ): Promise<SampleReading[]> {
    const r = await this.db.query<SampleReading>(
      `SELECT time, value::text, round(value * $2::numeric / $3::numeric)::text AS after FROM counter_reading
        WHERE tag_id = $1 AND value IS NOT NULL ORDER BY time ${which === 'last' ? 'DESC' : 'ASC'} LIMIT 3`,
      [tagId, pending, saved],
    );
    return which === 'last' ? r.rows.reverse() : r.rows;
  }
}
