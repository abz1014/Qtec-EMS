import { AppDbService } from './app-db.service';
import { MeterReplacementRepository, MeterReplacementRow } from './meter-replacement.repositories';

/** PostgreSQL meter replacement links (migration 0036). Read only. */
export class PgMeterReplacementRepository extends MeterReplacementRepository {
  /** Once the table was seen it is not asked about again, so a request costs one query. */
  private there = false;

  constructor(private readonly db: AppDbService) {
    super();
  }

  async list(siteId?: string): Promise<MeterReplacementRow[] | 'not_available'> {
    // asked first, so that a database without migration 0036 logs no error on the server
    if (!this.there) {
      const [table] = await this.db.query<{ there: boolean }>(
        `SELECT to_regclass('app.meter_replacement') IS NOT NULL AS there`,
      );
      if (!table?.there) return 'not_available';
      this.there = true;
    }
    return this.db.query<MeterReplacementRow & Record<string, unknown>>(
      `SELECT id, site_id AS "siteId", node_id AS "nodeId",
              old_device_id AS "oldDeviceId", new_device_id AS "newDeviceId",
              old_end_at AS "oldEndAt", new_start_at AS "newStartAt",
              old_final_kwh AS "oldFinalKwh", new_first_kwh AS "newFirstKwh",
              old_ct_ratio AS "oldCtRatio", old_pt_ratio AS "oldPtRatio",
              new_ct_ratio AS "newCtRatio", new_pt_ratio AS "newPtRatio",
              new_serial AS "newSerial", note,
              old_retired_at_before AS "oldRetiredAtBefore", old_retired_by_before AS "oldRetiredByBefore",
              old_retired_set_at_before AS "oldRetiredSetAtBefore",
              new_node_before AS "newNodeBefore", bill_connection_before AS "billConnectionBefore",
              place_device_before AS "placeDeviceBefore", new_bill_connection_before AS "newBillConnectionBefore",
              created_by AS "createdBy", created_at AS "createdAt",
              undone_by AS "undoneBy", undone_at AS "undoneAt"
         FROM app.meter_replacement
        WHERE $1::text IS NULL OR site_id = $1
        ORDER BY old_end_at, created_at, id`,
      [siteId ?? null],
    );
  }
}
