import {
  AlarmPurgeCounts,
  AlarmPurgeRepository,
  checkBatchSize,
  PURGE_BATCH_SIZE,
} from './alarm-purge.repositories';
import { MssqlAppDb } from './mssql-app-db';

/**
 * SQL Server alarm purge: `DELETE TOP (n) ... WHERE` per batch in a loop driven from TypeScript, so each batch is
 * its own short autocommit transaction. `n` is a validated integer (1..5000) interpolated into the text because
 * TOP needs a constant or a parenthesised variable; the cut-off is a bound datetime2(6) parameter. `TOP` without
 * `ORDER BY` is fine here: any n qualifying rows will do, and the next batch takes the rest.
 * Table names are schema-qualified; `[time]` is bracketed because it is a type keyword.
 */
export class MssqlAlarmPurgeRepository extends AlarmPurgeRepository {
  constructor(private readonly db: MssqlAppDb) {
    super();
  }

  /** Runs `sql` (parameter @p1 = cut-off) until a batch deletes fewer rows than `batch`. */
  private async loop(sql: string, cutoff: Date, batch: number): Promise<number> {
    let total = 0;
    for (;;) {
      const n = await this.db.execute(sql, [cutoff]);
      total += n;
      if (n < batch) return total;
    }
  }

  async purge(cutoff: Date, batchSize = PURGE_BATCH_SIZE): Promise<AlarmPurgeCounts> {
    const n = checkBatchSize(batchSize);
    const transitions = await this.loop(
      `DELETE TOP (${n}) FROM app.alarm_transition WHERE [time] < @p1`,
      cutoff,
      n,
    );
    const instances = await this.loop(
      `DELETE TOP (${n}) a FROM app.alarm AS a
        WHERE a.state = 'cleared'
          AND a.acknowledged_at IS NOT NULL AND a.acknowledged_at < @p1
          AND a.cleared_at < @p1 AND a.started_at < @p1
          AND (a.last_pickup_at IS NULL OR a.last_pickup_at < @p1)
          AND (a.shelved_until IS NULL OR a.shelved_until < @p1)
          AND (a.incident_id IS NULL OR NOT EXISTS
                (SELECT 1 FROM app.incident i WHERE i.id = a.incident_id AND i.ended_at IS NULL))
          AND NOT EXISTS (SELECT 1 FROM app.alarm_transition t WHERE t.alarm_id = a.id AND t.[time] >= @p1)`,
      cutoff,
      n,
    );
    const incidents = await this.loop(
      `DELETE TOP (${n}) FROM app.incident WHERE ended_at IS NOT NULL AND ended_at < @p1`,
      cutoff,
      n,
    );
    return { transitions, instances, incidents };
  }
}
