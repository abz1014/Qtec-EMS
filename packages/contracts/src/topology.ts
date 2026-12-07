/**
 * Communications topology (GET /topology, plan rev3 D1): API server -> collector -> connections -> devices.
 * Meter-agnostic: built from the site's devices, hierarchy and the newest config revision, never from names.
 */
/** The collector's connection types; `unknown` when the configuration does not say. */
export const TOPOLOGY_CONNECTION_TYPES = [
  "modbus_tcp",
  "modbus_rtu",
  "modbus_rtu_over_tcp",
  "unknown",
] as const;
export type TopologyConnectionType = (typeof TOPOLOGY_CONNECTION_TYPES)[number];

/** Worst-first is the reverse of this list: good < bad_value < config_error < comm_fail. */
export const TOPOLOGY_QUALITIES = [
  "good",
  "bad_value",
  "config_error",
  "comm_fail",
] as const;
export type TopologyQuality = (typeof TOPOLOGY_QUALITIES)[number];

/**
 * Where the connection types and endpoints came from: `config` = the newest config_revision lists
 * `connections[]`; `devices` = it does not, so devices were grouped by their `connection` id only.
 */
export type TopologySource = "config" | "devices";

/** Network or serial endpoint. Returned to engineer and above only; never carries credentials. */
export interface TopologyEndpoint {
  host: string | null;
  port: number | null;
  serialPort: string | null;
  baud: number | null;
}

export interface TopologyDeviceDto {
  id: string;
  name: string;
  template: string;
  unitId: number;
  /** Hierarchy node of the device, null when it is not placed in the hierarchy. */
  nodeId: string | null;
  /** A good reading arrived within the online threshold. */
  online: boolean;
  /**
   * Time of the newest good sample (ISO): the latest quality-0 value among each tag's newest stored value.
   * A newer bad-quality value does not move it. Null when the device has no good value stored.
   */
  lastSeen: string | null;
  /** Worst quality among the newest value of each tag; null when there is no stored value. */
  worstQuality: TopologyQuality | null;
  /** Alarms counted by AD-B3 (`isCountedAd3`) on this device. */
  activeAlarms: number;
}

export interface TopologyConnectionDto {
  id: string;
  type: TopologyConnectionType;
  /** Null for a viewer or operator, and when the configuration does not describe the connection. */
  endpoint: TopologyEndpoint | null;
  /** At least one device on the connection is online. */
  online: boolean;
  /** Enabled (non-retired) devices only. */
  devices: TopologyDeviceDto[];
}

export interface TopologyDto {
  siteId: string;
  generatedAt: string;
  source: TopologySource;
  server: { version: string; online: true };
  collector: {
    /** At least one device anywhere reported within the online threshold. */
    online: boolean;
    /** Newest good sample of any enabled device (same rule as a device's `lastSeen`), null when there is none. */
    lastSeen: string | null;
    /** When the newest configuration revision was applied (ISO), null when there is none. */
    configAppliedAt: string | null;
  };
  connections: TopologyConnectionDto[];
}
