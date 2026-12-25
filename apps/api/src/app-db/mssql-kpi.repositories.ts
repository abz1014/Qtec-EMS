import sql from 'mssql';
import { MssqlAppDb, nv, type TypedParam } from './mssql-app-db';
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

/** A float: an untyped whole number would be bound as int and overflow above 2^31. */
const flt = (value: number): TypedParam => ({ type: () => sql.Float(), value });

/** SQL Server KPI denominators. Same shape as the PostgreSQL repository. */
export class MssqlKpiRepository extends KpiRepository {
  constructor(private readonly db: MssqlAppDb) {
    super();
  }

  async list(siteId: string, from?: Date, to?: Date): Promise<KpiDenominatorRecord[]> {
    const params: Array<string | Date> = [siteId];
    let where = 'site_id = @p1';
    if (from) where += ` AND period_start >= @p${params.push(from)}`;
    if (to) where += ` AND period_start < @p${params.push(to)}`;
    const rows = await this.db.query<KpiRow>(
      `SELECT site_id, id, period_start, name, unit, period_grain, value, entered_by, entered_at
         FROM app.kpi_denominator WHERE ${where} ORDER BY id, period_start`,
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
    // stable order: every save takes its locks in the same order (fewer deadlocks)
    const byKey = (a: { id: string; periodStart: Date }, b: { id: string; periodStart: Date }) =>
      a.id < b.id ? -1 : a.id > b.id ? 1 : a.periodStart.getTime() - b.periodStart.getTime();
    removes = [...removes].sort(byKey);
    upserts = [...upserts].sort(byKey);
    await this.db.transaction(async (tx) => {
      for (const r of [...removes, ...upserts]) {
        if (r.was === undefined) continue;
        const now = await tx.query<{ name: string; unit: string; value: number }>(
          `SELECT name, unit, value FROM app.kpi_denominator WITH (UPDLOCK, HOLDLOCK)
            WHERE site_id = @p1 AND id = @p2 AND period_start = @p3`,
          [r.siteId, r.id, r.periodStart],
        );
        if (!sameAsWas(now[0], r.was)) throw new KpiChangedSince();
      }
      for (const r of removes) {
        await tx.execute(
          'DELETE FROM app.kpi_denominator WHERE site_id = @p1 AND id = @p2 AND period_start = @p3',
          [r.siteId, r.id, r.periodStart],
        );
      }
      for (const u of upserts) {
        const other = await tx.query<{
          name: string;
          period_grain: KpiDenominatorRecord['periodGrain'];
        }>(
          `SELECT TOP 1 name, period_grain FROM app.kpi_denominator WITH (UPDLOCK, HOLDLOCK)
            WHERE site_id = @p1 AND id = @p2 AND period_start <> @p3 AND period_grain <> @p4`,
          [u.siteId, u.id, u.periodStart, u.periodGrain],
        );
        if (other[0])
          throw new KpiGrainConflict(u.id, other[0].name, other[0].period_grain, u.periodGrain);
        await tx.execute(
          `UPDATE app.kpi_denominator WITH (UPDLOCK, SERIALIZABLE)
              SET name = @p4, unit = @p5, period_grain = @p6, value = @p7, entered_by = @p8, entered_at = @p9
            WHERE site_id = @p1 AND id = @p2 AND period_start = @p3;
           IF @@ROWCOUNT = 0
             INSERT INTO app.kpi_denominator
               (site_id, id, period_start, name, unit, period_grain, value, entered_by, entered_at)
             VALUES (@p1, @p2, @p3, @p4, @p5, @p6, @p7, @p8, @p9);`,
          [
            u.siteId,
            u.id,
            u.periodStart,
            nv(u.name),
            nv(u.unit),
            u.periodGrain,
            flt(u.value),
            nv(u.enteredBy),
            u.enteredAt,
          ],
        );
      }
    });
  }
}
