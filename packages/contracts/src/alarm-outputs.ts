/**
 * Alarm outputs: the one owner-approved exception to the read-only rule (EMS-DOC-001 goal 1).
 * The EMS writes a single Modbus coil (FC05) or holding register (FC06) to switch an indicator
 * light while alarms are active. Disabled unless the API runs with ALARM_OUTPUTS=on.
 */
import { z } from "zod";
import { ALARM_KINDS, ALARM_PRIORITIES } from "./alarms";

export const ALARM_OUTPUT_KINDS = ["coil", "register"] as const;
export type AlarmOutputKind = (typeof ALARM_OUTPUT_KINDS)[number];

/** on while any matching alarm is active (while_active), or active or cleared-but-unacknowledged (until_ack). */
export const ALARM_OUTPUT_MODES = ["while_active", "until_ack"] as const;
export type AlarmOutputMode = (typeof ALARM_OUTPUT_MODES)[number];

export const ALARM_OUTPUT_MAX = 16;

const ID = /^[A-Za-z0-9_.-]{1,64}$/;
/** Hostname or IP literal (no scheme, no port, no path). */
const HOST = /^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$|^\[[0-9A-Fa-f:.]+\]$/;

export const AlarmOutputTriggerSchema = z
  .object({
    priorities: z.array(z.enum(ALARM_PRIORITIES)).min(1).max(3),
    kinds: z.array(z.enum(ALARM_KINDS)).max(ALARM_KINDS.length).optional(),
    nodeId: z.string().regex(ID).optional(),
  })
  .strict();
export type AlarmOutputTrigger = z.infer<typeof AlarmOutputTriggerSchema>;

export const AlarmOutputSchema = z
  .object({
    id: z.string().regex(ID),
    name: z.string().trim().min(1).max(80),
    enabled: z.boolean(),
    host: z.string().trim().min(1).max(253).regex(HOST, "host must be a hostname or IP address"),
    port: z.number().int().min(1).max(65535).default(502),
    unitId: z.number().int().min(1).max(247),
    kind: z.enum(ALARM_OUTPUT_KINDS),
    address: z.number().int().min(0).max(65535),
    onValue: z.number().int().min(0).max(65535).default(1),
    offValue: z.number().int().min(0).max(65535).default(0),
    trigger: AlarmOutputTriggerSchema,
    mode: z.enum(ALARM_OUTPUT_MODES),
  })
  .strict()
  .superRefine((o, ctx) => {
    if (o.kind === "coil" && (o.onValue > 1 || o.offValue > 1))
      ctx.addIssue({ code: "custom", path: ["onValue"], message: "a coil value must be 0 or 1" });
    if (o.onValue === o.offValue)
      ctx.addIssue({ code: "custom", path: ["onValue"], message: "on and off values must differ" });
  });
export type AlarmOutput = z.infer<typeof AlarmOutputSchema>;

/** PUT /alarm-outputs body: the whole list (replace). */
export const AlarmOutputsPutSchema = z
  .object({ outputs: z.array(AlarmOutputSchema).max(ALARM_OUTPUT_MAX) })
  .strict()
  .superRefine((b, ctx) => {
    const seen = new Set<string>();
    b.outputs.forEach((o, i) => {
      if (seen.has(o.id))
        ctx.addIssue({ code: "custom", path: ["outputs", i, "id"], message: `duplicate id "${o.id}"` });
      seen.add(o.id);
    });
  });
export type AlarmOutputsPut = z.infer<typeof AlarmOutputsPutSchema>;

/** GET /alarm-outputs response. */
export interface AlarmOutputsResponse {
  /** False when the API runs without ALARM_OUTPUTS=on: nothing is ever written. */
  featureEnabled: boolean;
  outputs: AlarmOutput[];
}

export const ALARM_OUTPUT_STATES = ["on", "off", "unknown"] as const;
export type AlarmOutputState = (typeof ALARM_OUTPUT_STATES)[number];

export interface AlarmOutputStatus {
  id: string;
  state: AlarmOutputState;
  /** ISO instant of the last successful write. */
  lastWriteAt: string | null;
  /** Message of the last failed write; null after a successful one. */
  lastError: string | null;
}

export interface AlarmOutputStatusResponse {
  featureEnabled: boolean;
  statuses: AlarmOutputStatus[];
}

/** POST /alarm-outputs/:id/test body. */
export const AlarmOutputTestSchema = z.object({ state: z.enum(["on", "off"]) }).strict();
export type AlarmOutputTest = z.infer<typeof AlarmOutputTestSchema>;
