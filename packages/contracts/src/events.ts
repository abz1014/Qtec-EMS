export interface EventItem {
  id: string;
  time: string;
  deviceId: string | null;
  kind: string;
  detail: Record<string, unknown>;
}

/** GET /api/v1/events */
export interface EventsPage {
  items: EventItem[];
  nextCursor: string | null;
}
