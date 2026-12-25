import type { ShiftDef } from '@qtech-ems/contracts';
import { AppDbService } from './app-db.service';
import {
  CalendarRuleChanged,
  CalendarStartTaken,
  ProductionCalendarRepository,
  type CalendarRuleRow,
  type CalendarRuleWas,
} from './production-calendar.repositories';

interface Row {
  id: string;
  site_id: string;
  effective_from: string | null;
  day_start: string;
  shifts: ShiftDef[];
  created_at: Date;
  created_by: string | null;
  updated_at: Date;
  updated_by: string | null;
}
/** One lock per site for every calendar write, so a base-row insert and a rule insert cannot interleave. */
const LOCK = `SELECT pg_advisory_xact_lock(hashtextextended('production_calendar:' || $1, 0))`;
const isUniqueViolation = (err: unknown): boolean => (err as { code?: string }).code === '23505';
const COLS = `id, site_id, to_char(effective_from, 'YYYY-MM-DD') AS effective_from, day_start, shifts,
              created_at, created_by, updated_at, updated_by`;
const INSERT = `INSERT INTO production_calendar_rule
  (id, site_id, effective_from, day_start, shifts, created_at, created_by, updated_at, updated_by)
  VALUES ($1, $2, $3::date, $4, $5::jsonb, $6, $7, $8, $9)`;
const args = (r: CalendarRuleRow) => [
  r.id,
  r.siteId,
  r.effectiveFrom,
  r.dayStart,
  JSON.stringify(r.shifts),
  r.createdAt,
  r.createdBy,
  r.updatedAt,
  r.updatedBy,
];

const sameShifts = (a: ShiftDef[], b: ShiftDef[]) =>
  a.length === b.length &&
  a.every(
    (s, i) =>
      s.name === b[i]!.name && s.start === b[i]!.start && s.lengthMinutes === b[i]!.lengthMinutes,
  );

const same = (row: Row, was: CalendarRuleWas) =>
  row.effective_from === was.effectiveFrom &&
  row.day_start === was.dayStart &&
  sameShifts(row.shifts, was.shifts);

/** PostgreSQL production calendar (migration 0023). */
export class PgProductionCalendarRepository extends ProductionCalendarRepository {
  readonly supported = true;
  constructor(private readonly db: AppDbService) {
    super();
  }

  async list(siteId: string): Promise<CalendarRuleRow[]> {
    const rows = await this.db.query<Row>(
      `SELECT ${COLS} FROM production_calendar_rule WHERE site_id = $1
        ORDER BY effective_from ASC NULLS FIRST`,
      [siteId],
    );
    return rows.map((r) => ({
      id: r.id,
      siteId: r.site_id,
      effectiveFrom: r.effective_from,
      dayStart: r.day_start,
      shifts: r.shifts,
      createdAt: r.created_at,
      createdBy: r.created_by,
      updatedAt: r.updated_at,
      updatedBy: r.updated_by,
    }));
  }

  async insert(rule: CalendarRuleRow, base: CalendarRuleRow): Promise<void> {
    try {
      await this.db.transaction(async (tx) => {
        await tx.query(LOCK, [rule.siteId]);
        const first = await tx.query(
          'SELECT 1 FROM production_calendar_rule WHERE site_id = $1 AND effective_from IS NULL',
          [rule.siteId],
        );
        if (first.length === 0) await tx.execute(INSERT, args(base));
        await tx.execute(INSERT, args(rule));
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new CalendarStartTaken();
      throw err;
    }
  }

  async update(
    siteId: string,
    id: string,
    effectiveFrom: string,
    dayStart: string,
    shifts: ShiftDef[],
    updatedAt: Date,
    updatedBy: string | null,
    was?: CalendarRuleWas,
  ): Promise<boolean> {
    try {
      return await this.db.transaction(async (tx) => {
        await tx.query(LOCK, [siteId]);
        if (was) {
          // every calendar write of the site takes LOCK, so the row cannot change before the update below
          const [now] = await tx.query<Row>(
            `SELECT ${COLS} FROM production_calendar_rule WHERE site_id = $1 AND id = $2`,
            [siteId, id],
          );
          if (now && !same(now, was)) throw new CalendarRuleChanged();
        }
        const n = await tx.execute(
          `UPDATE production_calendar_rule
              SET effective_from = $3::date, day_start = $4, shifts = $5::jsonb, updated_at = $6, updated_by = $7
            WHERE site_id = $1 AND id = $2 AND effective_from IS NOT NULL`,
          [siteId, id, effectiveFrom, dayStart, JSON.stringify(shifts), updatedAt, updatedBy],
        );
        return n > 0;
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new CalendarStartTaken();
      throw err;
    }
  }

  async remove(siteId: string, id: string, was?: CalendarRuleWas): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      await tx.query(LOCK, [siteId]);
      if (was) {
        const [now] = await tx.query<Row>(
          `SELECT ${COLS} FROM production_calendar_rule WHERE site_id = $1 AND id = $2`,
          [siteId, id],
        );
        if (now && !same(now, was)) {
          throw new CalendarRuleChanged(
            'Someone changed this rule after you opened this page. Nothing was deleted. Check it and try again.',
          );
        }
      }
      return (
        (await tx.execute(
          'DELETE FROM production_calendar_rule WHERE site_id = $1 AND id = $2 AND effective_from IS NOT NULL',
          [siteId, id],
        )) > 0
      );
    });
  }
}
