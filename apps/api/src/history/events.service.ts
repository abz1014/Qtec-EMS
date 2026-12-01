import { Injectable, NotFoundException } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { EventsQuery, encodeCursor } from './dto';

export interface EventDto {
  id: string;
  /** UTC with microsecond precision, so (time, id) cursors are exact. */
  time: string;
  deviceId: string | null;
  kind: string;
  detail: unknown;
}

export interface EventsPage {
  items: EventDto[];
  nextCursor: string | null;
}

interface EventRow {
  id: string;
  time: string;
  device_id: string | null;
  kind: string;
  detail: unknown;
}

@Injectable()
export class EventsService {
  constructor(private readonly db: DbService) {}

  async list(q: EventsQuery): Promise<EventsPage> {
    if (q.deviceId !== undefined) {
      const d = await this.db.query('SELECT 1 FROM device WHERE id = $1', [q.deviceId]);
      if (d.length === 0) throw new NotFoundException(`device "${q.deviceId}" not found`);
    }
    const params: unknown[] = [];
    const where: string[] = [];
    const bind = (v: unknown): string => {
      params.push(v);
      return `$${params.length}`;
    };
    if (q.deviceId !== undefined) where.push(`device_id = ${bind(q.deviceId)}`);
    if (q.kind !== undefined) where.push(`kind = ${bind(q.kind)}`);
    if (q.from) where.push(`time >= ${bind(q.from.toISOString())}::timestamptz`);
    if (q.to) where.push(`time < ${bind(q.to.toISOString())}::timestamptz`);
    if (q.cursor) {
      where.push(`(time, id) < (${bind(q.cursor.time)}::timestamptz, ${bind(q.cursor.id)}::uuid)`);
    }
    const limit = bind(q.limit + 1);
    const rows = await this.db.query<EventRow>(
      `SELECT id::text AS id,
              to_char(time AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS time,
              device_id, kind, detail
         FROM event
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY time DESC, id DESC
        LIMIT ${limit}`,
      params,
    );
    const page = rows.slice(0, q.limit);
    const last = page[page.length - 1];
    return {
      items: page.map((r) => ({
        id: r.id,
        time: r.time,
        deviceId: r.device_id,
        kind: r.kind,
        detail: r.detail,
      })),
      nextCursor:
        rows.length > q.limit && last ? encodeCursor({ time: last.time, id: last.id }) : null,
    };
  }
}
