import { AppDbService } from './app-db.service';
import { MeterReplacementRepository, MeterReplacementRow } from './meter-replacement.repositories';

/** PostgreSQL meter replacement links (migration 0036). Read only. */
export class PgMeterReplacementRepository extends MeterReplacementRepository {
  constructor(private readonly db: AppDbService) {
    super();
  }

  async list(siteId: string): Promise<MeterReplacementRow[] | 'not_available'> {
    try {
      return await this.db.query<MeterReplacementRow & Record<string, unknown>>(
        `SELECT id, site_id AS "siteId", node_id AS "nodeId",
                old_device_id AS "oldDeviceId", new_device_id AS "newDeviceId",
                old_end_at AS "oldEndAt", new_start_at AS "newStartAt",
                old_final_kwh AS "oldFinalKwh", new_first_kwh AS "newFirstKwh",
                old_ct_ratio AS "oldCtRatio", old_pt_ratio AS "oldPtRatio",
                new_ct_ratio AS "newCtRatio", new_pt_ratio AS "newPtRatio",
                new_serial AS "newSerial", note, created_by AS "createdBy", created_at AS "createdAt",
                undone_by AS "undoneBy", undone_at AS "undoneAt"
           FROM app.meter_replacement
          WHERE site_id = $1
          ORDER BY old_end_at, created_at, id`,
        [siteId],
      );
    } catch (err) {
      // 42P01 = undefined_table: a database that has not had migration 0036
      if ((err as { code?: string }).code === '42P01') return 'not_available';
      throw err;
    }
  }
}
