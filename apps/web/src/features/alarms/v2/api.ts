import type { EventsPage } from '@qtech-ems/contracts';
import { request } from '@/shared/api/client';
import type { AlarmDetailDto, AlarmListResponse, BulkAckResponse } from './contract';

type Query = Record<string, string | number | undefined>;
const json = (method: string, body: unknown): RequestInit => ({
  method,
  body: JSON.stringify(body),
  headers: { 'Content-Type': 'application/json' },
});

/** v2 alarm endpoints (B1.10). Pages never call fetch directly. */
export const alarmsV2Api = {
  list: (q: Query, signal?: AbortSignal) => request<AlarmListResponse>('/alarms', q, { signal }),
  detail: (id: string, signal?: AbortSignal) =>
    request<AlarmDetailDto>(`/alarms/${encodeURIComponent(id)}`, undefined, { signal }),
  /** Acknowledge one alarm; `If-Match` carries the revision the user saw (409 = someone changed it). */
  ack: (id: string, revision: number | null, note?: string) =>
    request<unknown>(`/alarms/${encodeURIComponent(id)}/ack`, undefined, {
      ...json('POST', note ? { note } : {}),
      headers: {
        'Content-Type': 'application/json',
        ...(revision !== null ? { 'If-Match': String(revision) } : {}),
      },
    }),
  bulkAck: (ids: string[], note?: string) =>
    request<BulkAckResponse>(
      '/alarms/ack',
      undefined,
      json('POST', { ids, ...(note ? { note } : {}) }),
    ),
  /** System events: the device-event feed (counter resets, watchdog, service, configuration). */
  events: (q: { limit?: number; from?: string }, signal?: AbortSignal) =>
    request<EventsPage>('/events', q, { signal }),
};
