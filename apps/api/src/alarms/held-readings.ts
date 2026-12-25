import { Inject, Injectable } from '@nestjs/common';
import type { AppConfig } from '../config';
import { APP_CONFIG, DbService } from '../db/db.service';

/**
 * Energy jumps waiting for a review, per meter (N-42; owner answer 42: one Medium alarm per meter, no phone message).
 * The view `energy_held_open` (migration 0029) is the same list the review page shows.
 */
export abstract class HeldReadings {
  abstract waitingByDevice(): Promise<Map<string, number>>;
}

/** PostgreSQL only, like the guard itself: SQL Server holds nothing. */
@Injectable()
export class PgHeldReadings extends HeldReadings {
  constructor(
    private readonly db: DbService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {
    super();
  }

  async waitingByDevice(): Promise<Map<string, number>> {
    if (this.config.dbEngine === 'mssql') return new Map();
    const rows = await this.db.query<{ device_id: string; waiting: number }>(
      `SELECT device_id, count(*)::int AS waiting FROM energy_held_open GROUP BY device_id`,
    );
    return new Map(rows.map((r) => [r.device_id, r.waiting]));
  }
}
