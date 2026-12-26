import { AppDbService } from './app-db.service';
import {
  KpiChangedSince,
  sameAsWas,
  type KpiUpsert,
  KpiGrainConflict,
  KpiRepository,
  type KpiDenominatorRecord,
  type KpiRemoval,
} from './kpi.repositories';

interface KpiRow {
  site_id: string;
  id: string;
  period_start: Date;
  name: string;
  unit: string;
  period_grain: KpiDenominatorRecord['periodGrain'];
  value: number;
  entered_by: string | null;
  entered_at: Date | null;
}

/** PostgreSQL KPI denominators. */
export class PgKpiRepository extends KpiRepository {
  constructor(private readonly db: AppDbService) {
    super();
  }

  async list(siteId: string, from?: Date, to?: Date): Promise<KpiDenominatorRecord[]> {
    const params: unknown[] = [siteId];
    let where = 'site_id = $1';
    if (from) where += ` AND period_start >= $${params.push(from)}`;
    if (to) where += ` AND period_start < $${params.push(to)}`;
    const rows = await this.db.query<KpiRow>(
      `SELECT site_id, id, period_start, name, unit, period_grain, value, entered_by, entered_at
         FROM kpi_denominator WHERE ${where} ORDER BY id, period_start`,
      params,
    );
    return rows.map((r) => ({
      siteId: r.site_id,
      id: r.id,
      periodStart: r.period_start,
      name: r.name,
      unit: r.unit,
      periodGrain: r.period_grain,
      value: r.value,
      enteredBy: r.entered_by,
      enteredAt: r.entered_at,
    }));
  }

  async apply(upserts: KpiUpsert[], removes: KpiRemoval[]): Promise<void> {
    if (upserts.length === 0 && removes.length === 0) return;
    // stable order: every save takes its locks in the same order
    const byKey = (a: { id: string; periodStart: Date }, b: { id: string; periodStart: Date }) =>
      a.id < b.id ? -1 : a.id > b.id ? 1 : a.periodStart.getTime() - b.periodStart.getTime();
    removes = [...removes].sort(byKey);
    upserts = [...upserts].sort(byKey);
    await this.db.transaction(async (tx) => {
      // One lock per touched (site, id), held to the end of the transaction, so two saves of the same id cannot both
      // pass the one-period-type check (READ COMMITTED would let each miss the other's insert).
      const keys = [...new Set([...removes, ...upserts].map((r) => `${r.siteId}:${r.id}`))].sort();
      for (const k of keys) {
        await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [k]);
      }
      for (const r of [...removes, ...upserts]) {
        if (r.was === undefined) continue;
        const now = await tx.query<{ name: string; unit: string; value: number }>(
          `SELECT name, unit, value FROM kpi_denominator
            WHERE site_id = $1 AND id = $2 AND period_start = $3 FOR UPDATE`,
          [r.siteId, r.id, r.periodStart],
        );
        if (!sameAsWas(now[0], r.was)) throw new KpiChangedSince();
      }
      for (const r of removes) {
        await tx.execute(
          'DELETE FROM kpi_denominator WHERE site_id = $1 AND id = $2 AND period_start = $3',
          [r.siteId, r.id, r.periodStart],
        );
      }
      for (const u of upserts) {
        const other = await tx.query<{
          name: string;
          period_grain: KpiDenominatorRecord['periodGrain'];
        }>(
          `SELECT name, period_grain FROM kpi_denominator
            WHERE site_id = $1 AND id = $2 AND period_start <> $3 AND period_grain <> $4 LIMIT 1`,
          [u.siteId, u.id, u.periodStart, u.periodGrain],
        );
        if (other[0])
          throw new KpiGrainConflict(u.id, other[0].name, other[0].period_grain, u.periodGrain);
        await tx.execute(
          `INSERT INTO kpi_denominator
             (site_id, id, period_start, name, unit, period_grain, value, entered_by, entered_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           ON CONFLICT (site_id, id, period_start) DO UPDATE SET
             name = EXCLUDED.name, unit = EXCLUDED.unit, period_grain = EXCLUDED.period_grain,
             value = EXCLUDED.value, entered_by = EXCLUDED.entered_by, entered_at = EXCLUDED.entered_at`,
          [
            u.siteId,
            u.id,
            u.periodStart,
            u.name,
            u.unit,
            u.periodGrain,
            u.value,
            u.enteredBy,
            u.enteredAt,
          ],
        );
      }
    });
  }
}
