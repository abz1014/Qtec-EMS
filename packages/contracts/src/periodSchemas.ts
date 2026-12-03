/**
 * Zod schemas for the period enums. Kept apart from periods.ts on purpose: the web entry chunk imports the
 * period constants and helpers, and a schema living in the same module would drag zod (about 90 kB) into the
 * entry chunk because lazy route chunks import the schema from that shared module.
 */
import { z } from "zod";
import { COMPARE_MODES, PERIOD_PRESETS } from "./periods";

export const PeriodPresetSchema = /* @__PURE__ */ z.enum(PERIOD_PRESETS);
export const CompareModeSchema = /* @__PURE__ */ z.enum(COMPARE_MODES);
