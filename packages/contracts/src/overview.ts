import type { Quality } from './common';

export interface OverviewValue {
  value: number | null;
  quality: Quality;
  time: string;
  unit: string | null;
}

export interface OverviewDevice {
  id: string;
  name: string;
  online: boolean;
  last_seen: string | null;
  values: Record<string, OverviewValue>;
  today_kwh: number | null;
  today_complete: boolean;
}

/** GET /api/v1/overview */
export interface Overview {
  generated_at: string;
  devices: OverviewDevice[];
}
