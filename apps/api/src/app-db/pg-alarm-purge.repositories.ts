import {
  AlarmPurgeCounts,
  AlarmPurgeRepository,
  checkBatchSize,
  PURGE_BATCH_SIZE,
} from './alarm-purge.repositories';
import { AppDbService } from './app-db.service';

/** PostgreSQL alarm purge: `DELETE ... WHERE id IN (SELECT ... LIMIT n)` per batch (PG has no DELETE TOP). */
export class PgAlarmPurgeRepository extends AlarmPurgeRepository {
  constructor(private readonly db: AppDbService) {
    super();
  }

  /** Runs `sql` (parameter $1 = cut-off, $2 = batch size) until a batch deletes fewer rows than the batch size. */
  private async loop(sql: string, cutoff: Date, batch: number): Promise<number> {
    let total = 0;
    for (;;) {
      const n = await this.db.execute(sql, [cutoff, batch]);
      total += n;
      if (n < batch) return total;
    }
  }

  async purge(cutoff: Date, batchSize = PURGE_BATCH_SIZE): Promise<AlarmPurgeCounts> {
    const batch = checkBatchSize(batchSize);
    const transitions = await this.loop(
      `DELETE FROM alarm_transition WHERE id IN
         (SELECT id FROM alarm_transition WHERE time < $1 ORDER BY id LIMIT $2)`,
      cutoff,
      batch,
    );
    const instances = await this.loop(
      `DELETE FROM alarm WHERE id IN
         (SELECT a.id FROM alarm a
           WHERE a.state = 'cleared'
             AND a.acknowledged_at IS NOT NULL AND a.acknowledged_at < $1
             AND a.cleared_at < $1 AND a.started_at < $1
             AND (a.last_pickup_at IS NULL OR a.last_pickup_at < $1)
             AND (a.shelved_until IS NULL OR a.shelved_until < $1)
             AND (a.incident_id IS NULL OR NOT EXISTS
                   (SELECT 1 FROM incident i WHERE i.id = a.incident_id AND i.ended_at IS NULL))
             AND NOT EXISTS (SELECT 1 FROM alarm_transition t WHERE t.alarm_id = a.id AND t.time >= $1)
           ORDER BY a.id LIMIT $2)`,
      cutoff,
      batch,
    );
    const incidents = await this.loop(
      `DELETE FROM incident WHERE id IN
         (SELECT id FROM incident WHERE ended_at IS NOT NULL AND ended_at < $1 ORDER BY id LIMIT $2)`,
      cutoff,
      batch,
    );
    return { transitions, instances, incidents };
  }
}
