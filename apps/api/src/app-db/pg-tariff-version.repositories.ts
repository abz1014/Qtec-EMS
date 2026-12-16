import { AppDbService } from './app-db.service';
import {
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
      await this.db.execute(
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
      const n = await this.db.execute(
        `UPDATE tariff_version SET effective_from = $2, rates = $3::jsonb, updated_at = $4, updated_by = $5
          WHERE id = $1`,
        [id, effectiveFrom, JSON.stringify(rates), updatedAt, updatedBy],
      );
      return n > 0;
    } catch (err) {
      if (isUniqueViolation(err)) throw new TariffVersionStartTaken();
      throw err;
    }
  }

  async remove(id: string): Promise<boolean> {
    return (await this.db.execute('DELETE FROM tariff_version WHERE id = $1', [id])) > 0;
  }
}
