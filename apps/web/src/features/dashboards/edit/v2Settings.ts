import {
  COST_TOTAL_VIEWS,
  GADGET_META,
  HEATMAP_VIEWS,
  HeatmapOptionsSchema,
  PeriodCompareOptionsSchema,
  PERIOD_COMPARE_QUANTITIES,
  QUANTITY_TREND_QUANTITIES,
  REDESIGN_GADGET_OPTIONS,
  type GadgetType,
} from '@qtech-ems/contracts';
import { LIMITS } from '../v2/gadgets/operations/model';
import type { ZodType } from 'zod';

/** One type-specific setting of a v2 gadget. Every field here is read by that gadget's renderer. */
export type V2Field =
  | {
      kind: 'select';
      key: string;
      label: string;
      /** Value shown when nothing is stored (the options schema default). */
      fallback: string;
      choices: readonly { value: string; label: string }[];
      /** Option keys removed when this one changes (they only make sense for the old value). */
      clears?: readonly string[];
      /** Disabled while another option has this value, with the reason shown as the hint. */
      disabledWhen?: { key: string; equals: string; reason: string };
    }
  | {
      kind: 'number';
      key: string;
      label: string;
      /** Hint and placeholder (the default) per value of the option `by`; `other` when it is unset. */
      by: string;
      byFallback: string;
      hints: Record<string, { hint: string; placeholder: string; max?: number }>;
    };

const choice = (value: string, label: string) => ({ value, label });

const FIELDS: Partial<Record<GadgetType, readonly V2Field[]>> = {
  period_compare: [
    {
      kind: 'select',
      key: 'quantity',
      label: 'Energy',
      fallback: 'kwh',
      choices: PERIOD_COMPARE_QUANTITIES.map((q) =>
        choice(q, q === 'kwh' ? 'Active energy (kWh)' : 'Reactive energy (kvarh)'),
      ),
    },
  ],
  heatmap: [
    {
      kind: 'select',
      key: 'view',
      label: 'View',
      fallback: 'energy',
      choices: HEATMAP_VIEWS.map((v) =>
        choice(v, { energy: 'Site energy', peak: 'Peak demand', by_area: 'One map per area' }[v]),
      ),
    },
  ],
  cost_total: [
    {
      kind: 'select',
      key: 'view',
      label: 'View',
      fallback: 'by_day_stacked',
      choices: COST_TOTAL_VIEWS.map((v) =>
        choice(
          v,
          {
            by_day_stacked: 'By day, stacked',
            by_day_grouped: 'By day, grouped',
            by_component: 'By cost component',
            by_area: 'By area',
          }[v],
        ),
      ),
    },
  ],
  alarm_summary: [
    {
      kind: 'select',
      key: 'groupBy',
      label: 'Group by',
      disabledWhen: {
        key: 'scope',
        equals: 'comm',
        reason: 'Not used when only communication events are shown.',
      },
      fallback: 'priority',
      choices: [choice('priority', 'Priority'), choice('kind', 'Kind')],
    },
    {
      kind: 'select',
      key: 'scope',
      label: 'Show',
      fallback: 'all',
      choices: [choice('all', 'All alarms'), choice('comm', 'Communication events only')],
    },
  ],
  quantity_trend: [
    {
      kind: 'select',
      key: 'quantity',
      label: 'Quantity',
      fallback: 'v_unbalance',
      clears: ['limit'],
      choices: QUANTITY_TREND_QUANTITIES.map((q) =>
        choice(
          q,
          {
            v_unbalance: 'Voltage unbalance (%)',
            i_unbalance: 'Current unbalance (%)',
            pf: 'Power factor',
            freq: 'Frequency (Hz)',
            thd: 'THD (%)',
          }[q],
        ),
      ),
    },
    {
      kind: 'number',
      key: 'limit',
      label: 'Limit line',
      by: 'quantity',
      byFallback: 'v_unbalance',
      hints: {
        v_unbalance: {
          hint: `Voltage unbalance limit, in % (default ${LIMITS.vUnbPct})`,
          placeholder: String(LIMITS.vUnbPct),
        },
        i_unbalance: {
          hint: `Current unbalance limit, in % (default ${LIMITS.iUnbPct})`,
          placeholder: String(LIMITS.iUnbPct),
        },
        pf: {
          hint: `Lowest allowed power factor, 0 to 1 (default ${LIMITS.pf})`,
          placeholder: String(LIMITS.pf),
          max: 1,
        },
        freq: {
          hint: `Allowed change from nominal, in Hz (default ${LIMITS.hzTol})`,
          placeholder: String(LIMITS.hzTol),
        },
        thd: {
          hint: `THD limit, in % (default ${LIMITS.vThdPct})`,
          placeholder: String(LIMITS.vThdPct),
        },
      },
    },
  ],
};

/** Gadgets that read no meters of their own: the Sources picker is hidden for them. */
const NO_SOURCES: readonly GadgetType[] = ['weather', 'alarm_summary', 'fleet_health'];

/** Options schema of a type (the redesign table, plus the two that live beside it). Undefined = no schema. */
export function v2OptionsSchema(type: string): ZodType | undefined {
  const t = type as GadgetType;
  if (t === 'heatmap') return HeatmapOptionsSchema;
  if (t === 'period_compare') return PeriodCompareOptionsSchema;
  return REDESIGN_GADGET_OPTIONS[t];
}

export interface V2Settings {
  /** Short description of the type, shown under the type select. */
  description: string;
  /** Type-specific fields; every key is in the type's options schema (a unit test checks it). */
  fields: readonly V2Field[];
  /** False when the gadget does not read meters, so the Sources picker is hidden. */
  showSources: boolean;
}

/** What the v2 edit form shows for a type, from the contract metadata. Measurement is never shown in v2. */
export function v2SettingsFor(type: string): V2Settings {
  const t = type as GadgetType;
  return {
    description: GADGET_META[t]?.description ?? '',
    fields: FIELDS[t] ?? [],
    showSources: !NO_SOURCES.includes(t),
  };
}

/** Plain-English problem with a value the user changed, or undefined when it is fine. Never raw schema text. */
export function v2FieldError(field: V2Field, options: Record<string, unknown>): string | undefined {
  const raw = options[field.key];
  if (field.kind === 'select') {
    return raw === undefined || field.choices.some((c) => c.value === raw)
      ? undefined
      : `Choose one of the ${field.label} options`;
  }
  if (raw === undefined) return undefined;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return `${field.label} must be a number`;
  const max = field.hints[String(options[field.by] ?? field.byFallback)]?.max;
  if (raw <= 0) return `${field.label} must be more than 0`;
  if (max !== undefined && raw > max) return `${field.label} must be ${max} or less`;
  return undefined;
}
