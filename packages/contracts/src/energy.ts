export type EnergyGrain = "hour" | "day" | "month";

export interface EnergyBucket {
  ts: string;
  energy: string | null;
  energyKwh?: number;
  nOk: number;
  nGap: number;
  nReset: number;
  minutes: number;
  expectedMinutes: number;
  complete: boolean;
}

/** GET /api/v1/energy */
export interface Energy {
  grain: EnergyGrain;
  from: string;
  to: string;
  tags: {
    deviceId: string;
    tagKey: string;
    unit: string | null;
    series: EnergyBucket[];
  }[];
}
