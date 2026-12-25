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
  /** The site's time zone; the dry run prints times in it. */
  timezone: string;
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
  first: string | null;
  last: string | null;
}

export interface SampleReading {
  /** In the site's time zone. */
  time: string;
  value: string;
  after: string;
  /** The value after the correction in kWh, kvarh or kVAh. */
  kilo: string;
}

const LOCAL = (column: string, zone: string) =>
  `to_char(${column} AT TIME ZONE ${zone}, 'YYYY-MM-DD HH24:MI:SS')`;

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
              t.meta->>'pending_factor' AS pending_factor, coalesce(t.meta->>'counter_factor', '1') AS counter_factor,
              s.timezone
         FROM tag t JOIN device d ON d.id = t.device_id JOIN site s ON s.id = d.site_id
        WHERE t.device_id = $1 AND t.key = $2 AND t.is_counter`,
      [meter, key],
    );
    return r.rows[0];
  }

  /** For a dry run: this connection can no longer write. */
  async readOnly(): Promise<void> {
    await this.db.query(`SET default_transaction_read_only = on`);
  }

  /** Throws what the real run would refuse with (ems_check_counter_unit, the same function it calls). */
  async check(tagId: number, factor: string | null): Promise<void> {
    await this.db.query(`SELECT ems_check_counter_unit($1, $2::numeric)`, [tagId, factor]);
  }

  /** The meter's name and counter keys, to explain a name that was not found. */
  async meter(meter: string): Promise<{ name: string; counters: string[] } | undefined> {
    const r = await this.db.query<{ name: string; counters: string[] }>(
      `SELECT d.name, array_remove(array_agg(t.key ORDER BY t.key), NULL) AS counters
         FROM device d LEFT JOIN tag t ON t.device_id = d.id AND t.is_counter
        WHERE d.id = $1 GROUP BY d.id`,
      [meter],
    );
    return r.rows[0];
  }

  /**
   * Rollovers that also look like a downward change of unit by `factor`: ems_unit_switch_time lets them pass, so a
   * person has to look at them.
   */
  async rolloverJumps(
    tagId: number,
    zone: string,
    factor: number,
  ): Promise<{ time: string; before: string; after: string }[]> {
    const r = await this.db.query<{ time: string; before: string; after: string }>(
      `SELECT ${LOCAL('s.time', '$2')} AS time, s.prev::text AS before, s.value::text AS after
         FROM (SELECT r.time, r.value, lag(r.value) OVER (ORDER BY r.time) AS prev,
                      CASE WHEN t.meta->>'rollover_modulus' ~ '^[0-9]{1,20}$'
                           THEN (t.meta->>'rollover_modulus')::numeric END AS modulus
                 FROM counter_reading r JOIN tag t ON t.id = r.tag_id
                WHERE r.tag_id = $1 AND r.quality = 0 AND r.value IS NOT NULL
                  AND NOT EXISTS (SELECT 1 FROM energy_guard_review v
                                   WHERE v.decision = 'reject' AND v.tag_id = r.tag_id
                                     AND v.rejected_time = r.time AND v.rejected_value = r.value)) s
        WHERE ($3::numeric >= 100 OR $3::numeric <= 0.01)
          AND s.value >= 100 AND s.prev / nullif(s.value * $3::numeric, 0) BETWEEN 0.5 AND 2
          AND s.value < s.prev AND s.prev < s.modulus AND s.value < s.modulus
          AND s.prev - s.value > s.modulus / 2
        ORDER BY s.time`,
      [tagId, zone, factor],
    );
    return r.rows;
  }

  /** Good readings lower than the one before (a rollover is not one), in the site's time zone. */
  async resets(tagId: number, zone: string): Promise<string[]> {
    const r = await this.db.query<{ time: string }>(
      `SELECT ${LOCAL('s.time', '$2')} AS time
         FROM (SELECT r.time, r.value, lag(r.value) OVER (ORDER BY r.time) AS prev,
                      CASE WHEN t.meta->>'rollover_modulus' ~ '^[0-9]{1,20}$'
                           THEN (t.meta->>'rollover_modulus')::numeric END AS modulus
                 FROM counter_reading r JOIN tag t ON t.id = r.tag_id
                WHERE r.tag_id = $1 AND r.quality = 0 AND r.value IS NOT NULL
                  AND NOT EXISTS (SELECT 1 FROM energy_guard_review v
                                   WHERE v.decision = 'reject' AND v.tag_id = r.tag_id
                                     AND v.rejected_time = r.time AND v.rejected_value = r.value)) s
        WHERE s.value < s.prev
          AND NOT coalesce(s.prev < s.modulus AND s.value < s.modulus AND s.prev - s.value > s.modulus / 2, false)
        ORDER BY s.time`,
      [tagId, zone],
    );
    return r.rows.map((x) => x.time);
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

  async preview(tagId: number, zone: string): Promise<CorrectionPreview> {
    const r = await this.db.query<CorrectionPreview>(
      `SELECT (SELECT count(*) FROM counter_reading WHERE tag_id = $1 AND value IS NOT NULL) AS readings,
              (SELECT count(*) FROM energy_1m WHERE tag_id = $1) AS energy,
              (SELECT count(*) FROM energy_unallocated WHERE tag_id = $1) AS unallocated,
              (SELECT count(*) FROM energy_held WHERE tag_id = $1) AS jumps,
              (SELECT count(*) FROM energy_guard_review WHERE tag_id = $1) AS reviews,
              (SELECT ${LOCAL('min(time)', '$2')} FROM counter_reading WHERE tag_id = $1 AND value IS NOT NULL) AS first,
              (SELECT ${LOCAL('max(time)', '$2')} FROM counter_reading WHERE tag_id = $1 AND value IS NOT NULL) AS last`,
      [tagId, zone],
    );
    return r.rows[0];
  }

  /** The first or last three readings with the value they will have. */
  async sample(tag: CounterTag, which: 'first' | 'last'): Promise<SampleReading[]> {
    const r = await this.db.query<SampleReading>(
      `SELECT ${LOCAL('x.time', '$4')} AS time, x.value::text, x.after::text,
              ems_counter_to_kilo($5, x.after)::text AS kilo
         FROM (SELECT time, value, round(value * $2::numeric / $3::numeric) AS after FROM counter_reading
                WHERE tag_id = $1 AND value IS NOT NULL
                ORDER BY time ${which === 'last' ? 'DESC' : 'ASC'} LIMIT 3) x
        ORDER BY x.time`,
      [tag.id, tag.pending_factor, tag.counter_factor, tag.timezone, tag.pending_unit],
    );
    return r.rows;
  }
}
