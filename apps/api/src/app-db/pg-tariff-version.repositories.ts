import { AppDbService } from './app-db.service';
import {
  TariffVersionNoFirst,
  TariffVersionRepository,
  TariffVersionsChanged,
  TariffVersionStartTaken,
  versionsFingerprint,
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
/** One lock for every tariff version write, so they cannot interleave. */
const LOCK = `SELECT pg_advisory_xact_lock(hashtextextended('tariff_version', 0))`;
const SELECT_ALL = `SELECT id, effective_from, rates, created_at, created_by, updated_at, updated_by
         FROM tariff_version ORDER BY effective_from ASC NULLS FIRST`;
const toRecord = (r: Row): TariffVersionRecord => ({
  id: r.id,
  effectiveFrom: r.effective_from,
  rates: r.rates,
  createdAt: r.created_at,
  createdBy: r.created_by,
  updatedAt: r.updated_at,
  updatedBy: r.updated_by,
});
type Tx = Parameters<Parameters<AppDbService['transaction']>[0]>[0];
const isUniqueViolation = (err: unknown): boolean => (err as { code?: string }).code === '23505';

/** PostgreSQL tariff versions (migration 0019). */
export class PgTariffVersionRepository extends TariffVersionRepository {
  readonly supported = true;
  constructor(private readonly db: AppDbService) {
    super();
  }

  async list(): Promise<TariffVersionRecord[]> {
    return (await this.db.query<Row>(SELECT_ALL)).map(toRecord);
  }

  /** The version lock, then: are the versions still the ones the change was worked out from? */
  private async lockUnchanged(tx: Tx, expected: string): Promise<void> {
    await tx.query(LOCK);
    const rows = (await tx.query<Row>(SELECT_ALL)).map(toRecord);
    if (versionsFingerprint(rows) !== expected) throw new TariffVersionsChanged();
  }

  async insert(r: TariffVersionRecord, expected: string): Promise<void> {
    try {
      await this.db.transaction(async (tx) => {
        await this.lockUnchanged(tx, expected);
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
    expected: string,
  ): Promise<boolean> {
    try {
      return await this.db.transaction(async (tx) => {
        await this.lockUnchanged(tx, expected);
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

  async remove(id: string, expected: string): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      await this.lockUnchanged(tx, expected);
      return (await tx.execute('DELETE FROM tariff_version WHERE id = $1', [id])) > 0;
    });
  }
}
