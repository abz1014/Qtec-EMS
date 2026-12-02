import { Injectable, NotFoundException } from '@nestjs/common';
import { EventsQuery, encodeCursor } from './dto';
import { HistoryRepository } from './history.repository';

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

@Injectable()
export class EventsService {
  constructor(private readonly repo: HistoryRepository) {}

  async list(q: EventsQuery): Promise<EventsPage> {
    if (q.deviceId !== undefined) {
      const d = await this.repo.getDevice(q.deviceId);
      if (!d) throw new NotFoundException(`device "${q.deviceId}" not found`);
    }
    const rows = await this.repo.events(q);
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
