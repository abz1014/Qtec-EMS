import type { EventsPage } from '@qtech-ems/contracts';
import { request } from '@/shared/api/client';
import type { AlarmDetailDto, AlarmListResponse, AlarmV2Dto, BulkAckResponse } from './contract';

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
  /** Shelve one alarm for 5 to 1440 minutes; the note is required. `If-Match` as for acknowledge (409 = changed). */
  shelve: (id: string, revision: number | null, minutes: number, note: string) =>
    request<AlarmV2Dto>(`/alarms/${encodeURIComponent(id)}/shelve`, undefined, {
      ...json('POST', { minutes, note }),
      headers: {
        'Content-Type': 'application/json',
        ...(revision !== null ? { 'If-Match': String(revision) } : {}),
      },
    }),
  /** Unshelve early. Idempotent: an alarm that is not shelved comes back unchanged. */
  unshelve: (id: string) =>
    request<AlarmV2Dto>(`/alarms/${encodeURIComponent(id)}/shelve`, undefined, {
      method: 'DELETE',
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
