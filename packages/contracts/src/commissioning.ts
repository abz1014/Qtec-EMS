import { z } from "zod";

/**
 * The JSON the collector's `commission -json FILE` command writes (F-13). The API's
 * `commissioning render` command reads it and makes the client's PDF and Excel files.
 * Texts are bounded so a file from a laptop cannot grow a report without limit.
 */
export const COMMISSIONING_SCHEMA_VERSION = 1;

const Text = (max: number) => z.string().max(max);
const Result = z.enum([
  "pass",
  "fail",
  "impossible",
  "not_checked",
  "not_verified",
  "not_applicable",
  "warn",
  "info",
]);

const Point = z.object({
  key: Text(100),
  label: Text(200),
  register: z.number().int(),
  rawHex: Text(100),
  value: z.number().finite().nullable(),
  valueText: Text(100),
  unit: Text(32),
  read: Text(200),
  quality: Text(32),
  okSamples: z.number().int().min(0),
  samples: z.number().int().min(0),
  result: Result,
  limit: Text(300),
  detail: Text(500),
  verify: z.boolean(),
  counter: z.boolean(),
});

export const CommissioningReportSchema = z.object({
  schemaVersion: z.literal(COMMISSIONING_SCHEMA_VERSION),
  device: z.object({
    id: Text(100),
    name: Text(200),
    siteName: Text(200).optional(),
    unitId: z.number().int(),
    connection: Text(100),
    connectionType: Text(50),
    endpoint: Text(200),
  }),
  template: z.object({
    name: Text(100),
    vendor: Text(100),
    model: Text(100),
    wordOrder: Text(50),
    addressing: Text(50),
  }),
  collector: z.object({ version: Text(100), platform: Text(100) }),
  startedAt: Text(40),
  finishedAt: Text(40),
  samples: z.number().int().min(1),
  overall: z.enum(["pass", "fail", "incomplete"]),
  reasons: z.array(Text(500)).max(100),
  missingRegisters: z.array(Text(200)).max(50).default([]),
  /** Points the meter answered with no usable value; absent in files from an older collector. */
  noValue: z.array(Text(100)).max(2000).optional(),
  readsOk: z.boolean(),
  stoppedEarly: z.boolean(),
  stopReason: Text(500),
  signoff: z.object({
    engineer: Text(200),
    engineerRole: Text(200).default(""),
    clientRep: Text(200),
    clientRepRole: Text(200).default(""),
  }),
  limits: z.object({
    nominalVoltageLN: z.number().finite().nullable(),
    nominalVoltageLL: z.number().finite().nullable(),
    feeder: Text(32),
  }),
  checks: z
    .array(
      z.object({
        name: Text(200),
        limit: Text(300),
        result: Result,
        detail: Text(500),
        optional: z.boolean().default(false),
      }),
    )
    .max(100),
  identity: z.array(Point).max(100),
  points: z.array(Point).max(2000),
  blocks: z
    .array(
      z.object({
        name: Text(100),
        function: z.number().int(),
        start: z.number().int(),
        count: z.number().int(),
        read: Text(200),
      }),
    )
    .max(200),
});
export type CommissioningReport = z.infer<typeof CommissioningReportSchema>;
