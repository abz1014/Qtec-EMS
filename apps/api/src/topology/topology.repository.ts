import { Injectable } from '@nestjs/common';
import { DbService } from '../db/db.service';

export interface ConfigRevisionRecord {
  spec: unknown;
  appliedAt: Date;
}

/** Newest config_revision of a site (highest id), read-only. */
@Injectable()
export class TopologyRepository {
  constructor(private readonly db: DbService) {}

  async latestRevision(siteId: string): Promise<ConfigRevisionRecord | null> {
    const rows = await this.db.query<{ spec: unknown; first_applied_at: Date }>(
      'SELECT spec, first_applied_at FROM config_revision WHERE site_id = $1 ORDER BY id DESC LIMIT 1',
      [siteId],
    );
    const r = rows[0];
    return r ? { spec: r.spec, appliedAt: r.first_applied_at } : null;
  }
}
