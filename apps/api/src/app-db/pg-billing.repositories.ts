import type { DemandCombination, IncomerSupplyType, SanctionedLoad } from '@qtech-ems/contracts';
import { AppDbService, type AppTx } from './app-db.service';
import { BillingRepository, type BillingTx, type ConnectionRow } from './billing.repositories';

/** One lock per site for every change, so two people saving at once take turns. */
const LOCK = `SELECT pg_advisory_xact_lock(hashtextextended('utility_billing:' || $1, 0))`;

/** One statement, so the connections and what hangs on them are one snapshot. */
const LIST = `SELECT c.id, c.site_id, c.name, c.billing_day, c.demand_combination, c.revision,
  ARRAY(SELECT i.device_id FROM utility_incomer i WHERE i.connection_id = c.id
         ORDER BY i.device_id COLLATE "C") AS device_ids,
  ARRAY(SELECT to_char(b.reading_date, 'YYYY-MM-DD') FROM billing_period b WHERE b.connection_id = c.id
         ORDER BY b.reading_date) AS bill_dates,
  (SELECT COALESCE(json_agg(json_build_object('id', l.id, 'startDate', to_char(l.start_date, 'YYYY-MM-DD'), 'kw', l.kw)
                            ORDER BY l.start_date NULLS FIRST), '[]'::json)
     FROM sanctioned_load l WHERE l.connection_id = c.id) AS loads
  FROM utility_connection c WHERE c.site_id = $1
 ORDER BY c.created_at, c.name, c.id`;

interface Row {
  id: string;
  site_id: string;
  name: string;
  billing_day: number | null;
  demand_combination: DemandCombination;
  revision: number;
  device_ids: string[];
  bill_dates: string[];
  loads: SanctionedLoad[];
}

const toRow = (r: Row): ConnectionRow => ({
  id: r.id,
  siteId: r.site_id,
  name: r.name,
  billingDay: r.billing_day,
  demandCombination: r.demand_combination,
  revision: r.revision,
  deviceIds: r.device_ids,
  billDates: r.bill_dates,
  sanctionedLoads: r.loads,
});

const bind = (tx: AppTx, siteId: string): BillingTx => ({
  list: async () => (await tx.query<Row>(LIST, [siteId])).map(toRow),
  async assignments(deviceIds) {
    const rows = await tx.query<{ device_id: string; connection_id: string }>(
      'SELECT device_id, connection_id FROM utility_incomer WHERE device_id = ANY($1::text[])',
      [deviceIds],
    );
    return new Map(rows.map((r) => [r.device_id, r.connection_id]));
  },
  async insertConnection(id, v, by) {
    await tx.execute(
      `INSERT INTO utility_connection (id, site_id, name, billing_day, demand_combination, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $6)`,
      [id, siteId, v.name, v.billingDay, v.demandCombination, by],
    );
  },
  async updateConnection(id, v, by) {
    await tx.execute(
      `UPDATE utility_connection
          SET name = $2, billing_day = $3, demand_combination = $4, revision = revision + 1,
              updated_at = now(), updated_by = $5
        WHERE id = $1`,
      [id, v.name, v.billingDay, v.demandCombination, by],
    );
  },
  async touch(id, by) {
    await tx.execute(
      'UPDATE utility_connection SET revision = revision + 1, updated_at = now(), updated_by = $2 WHERE id = $1',
      [id, by],
    );
  },
  async deleteConnection(id) {
    await tx.execute('DELETE FROM utility_connection WHERE id = $1', [id]);
  },
  async setIncomers(id, deviceIds) {
    await tx.execute('DELETE FROM utility_incomer WHERE connection_id = $1', [id]);
    await tx.execute(
      'INSERT INTO utility_incomer (device_id, connection_id) SELECT unnest($2::text[]), $1',
      [id, deviceIds],
    );
  },
  async insertLoad(connectionId, l, by) {
    await tx.execute(
      `INSERT INTO sanctioned_load (id, connection_id, start_date, kw, created_by, updated_by)
       VALUES ($1, $2, $3::date, $4, $5, $5)`,
      [l.id, connectionId, l.startDate, l.kw, by],
    );
  },
  async updateLoad(l, by) {
    await tx.execute(
      `UPDATE sanctioned_load SET start_date = $2::date, kw = $3, updated_at = now(), updated_by = $4 WHERE id = $1`,
      [l.id, l.startDate, l.kw, by],
    );
  },
  async deleteLoad(loadId) {
    await tx.execute('DELETE FROM sanctioned_load WHERE id = $1', [loadId]);
  },
  async insertDate(connectionId, date, by) {
    await tx.execute(
      'INSERT INTO billing_period (connection_id, reading_date, created_by) VALUES ($1, $2::date, $3)',
      [connectionId, date, by],
    );
  },
  async moveDate(connectionId, from, to, by) {
    await tx.execute(
      `UPDATE billing_period SET reading_date = $3::date, created_at = now(), created_by = $4
        WHERE connection_id = $1 AND reading_date = $2::date`,
      [connectionId, from, to, by],
    );
  },
  async deleteDate(connectionId, date) {
    await tx.execute(
      'DELETE FROM billing_period WHERE connection_id = $1 AND reading_date = $2::date',
      [connectionId, date],
    );
  },
});

/** PostgreSQL utility connections (migration 0031). */
export class PgBillingRepository extends BillingRepository {
  constructor(private readonly db: AppDbService) {
    super();
  }

  async list(siteId: string): Promise<ConnectionRow[]> {
    return (await this.db.query<Row>(LIST, [siteId])).map(toRow);
  }

  async supplyTypes(siteId: string): Promise<Map<string, IncomerSupplyType>> {
    // read through to_jsonb: the column supply_type comes with migration 0025 (F-2); without it, all is utility
    const rows = await this.db.query<{ id: string; supply_type: IncomerSupplyType }>(
      `SELECT n.id, to_jsonb(n) ->> 'supply_type' AS supply_type FROM hierarchy_node n
        WHERE n.site_id = $1 AND n.kind = 'supply' AND to_jsonb(n) ->> 'supply_type' IS NOT NULL`,
      [siteId],
    );
    return new Map(rows.map((r) => [r.id, r.supply_type]));
  }

  change<T>(siteId: string, fn: (tx: BillingTx) => Promise<T>): Promise<T> {
    return this.db.transaction(async (tx) => {
      await tx.query(LOCK, [siteId]);
      return fn(bind(tx, siteId));
    });
  }
}
