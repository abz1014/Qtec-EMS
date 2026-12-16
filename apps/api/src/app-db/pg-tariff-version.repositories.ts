import { AppDbService } from './app-db.service';
import {
  TariffVersionNoFirst,
  TariffVersionRepository,
  TariffVersionStartTaken,
  type TariffVersionRecord,
} from './tariff-version.repositories';

interface Row {
  id: string;
  effective_from: Date | null;
  rates: unknown;
  created_at: Date;
  created_by: string | null;
  updated_at: Date;
  updated_by: string | null;
}
/** One lock for every tariff version write and the old single save, so they cannot interleave. */
const LOCK = `SELECT pg_advisory_xact_lock(hashtextextended('tariff_version', 0))`;
const isUniqueViolation = (err: unknown): boolean => (err as { code?: string }).code === '23505';

/** PostgreSQL tariff versions (migration 0019). */
export class PgTariffVersionRepository extends TariffVersionRepository {
  readonly supported = true;
  constructor(private readonly db: AppDbService) {
    super();
  }

  async list(): Promise<TariffVersionRecord[]> {
    const rows = await this.db.query<Row>(
      `SELECT id, effective_from, rates, created_at, created_by, updated_at, updated_by
         FROM tariff_version ORDER BY effective_from ASC NULLS FIRST`,
    );
    return rows.map((r) => ({
      id: r.id,
      effectiveFrom: r.effective_from,
      rates: r.rates,
      createdAt: r.created_at,
      createdBy: r.created_by,
      updatedAt: r.updated_at,
      updatedBy: r.updated_by,
    }));
  }

  async insert(r: TariffVersionRecord): Promise<void> {
    try {
      await this.db.transaction(async (tx) => {
        await tx.query(LOCK);
        if (r.effectiveFrom !== null) {
          const first = await tx.query('SELECT 1 FROM tariff_version WHERE effective_from IS NULL');
          if (first.length === 0) throw new TariffVersionNoFirst();
        }
        await tx.execute(
          `INSERT INTO tariff_version (id, effective_from, rates, created_at, created_by, updated_at, updated_by)
           VALUES ($1, $2, $3::jsonb, $4, $5, $6, $7)`,
          [
            r.id,
            r.effectiveFrom,
            JSON.stringify(r.rates),
            r.createdAt,
            r.createdBy,
            r.updatedAt,
            r.updatedBy,
          ],
        );
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new TariffVersionStartTaken();
      throw err;
    }
  }

  async update(
    id: string,
    effectiveFrom: Date | null,
    rates: unknown,
    updatedAt: Date,
    updatedBy: string | null,
  ): Promise<boolean> {
    try {
      return await this.db.transaction(async (tx) => {
        await tx.query(LOCK);
        const n = await tx.execute(
          `UPDATE tariff_version SET effective_from = $2, rates = $3::jsonb, updated_at = $4, updated_by = $5
            WHERE id = $1`,
          [id, effectiveFrom, JSON.stringify(rates), updatedAt, updatedBy],
        );
        return n > 0;
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new TariffVersionStartTaken();
      throw err;
    }
  }

  async remove(id: string): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      await tx.query(LOCK);
      return (await tx.execute('DELETE FROM tariff_version WHERE id = $1', [id])) > 0;
    });
  }

  async legacySave(
    rates: unknown,
    at: Date,
    byName: string | null,
    byId: string | null,
    newId: string,
  ): Promise<{ conflict: boolean; before: unknown }> {
    return this.db.transaction(async (tx) => {
      await tx.query(LOCK);
      const rows = await tx.query<{ id: string; rates: unknown }>(
        'SELECT id, rates FROM tariff_version ORDER BY effective_from ASC NULLS FIRST',
      );
      if (rows.length > 1) return { conflict: true, before: rows[0]!.rates };
      let before: unknown = null;
      if (rows[0]) {
        before = rows[0].rates;
        await tx.execute(
          'UPDATE tariff_version SET rates = $2::jsonb, updated_at = $3, updated_by = $4 WHERE id = $1',
          [rows[0].id, JSON.stringify(rates), at, byName],
        );
      } else {
        const old = await tx.query<{ value: { v?: unknown } }>(
          `SELECT value FROM system_setting WHERE key = 'tariff_doc'`,
        );
        before = old[0]?.value?.v ?? null;
        await tx.execute(
          `INSERT INTO tariff_version (id, effective_from, rates, created_at, created_by, updated_at, updated_by)
           VALUES ($1, NULL, $2::jsonb, $3, $4, $3, $4)`,
          [newId, JSON.stringify(rates), at, byName],
        );
      }
      const text = JSON.stringify({ v: rates });
      const n = await tx.execute(
        'UPDATE system_setting SET value = $2, updated_by = $3, updated_at = now() WHERE key = $1',
        ['tariff_doc', text, byId],
      );
      if (n === 0) {
        await tx.execute(
          'INSERT INTO system_setting (key, value, updated_by) VALUES ($1, $2, $3)',
          ['tariff_doc', text, byId],
        );
      }
      return { conflict: false, before };
    });
  }
}
