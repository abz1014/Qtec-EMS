import {
  EMISSION_FACTOR_MAX,
  ENERGY_GUARD_TOLERANCE_DEFAULT,
  ENERGY_GUARD_TOLERANCE_MAX,
  ENERGY_GUARD_TOLERANCE_MIN,
  LIMIT_BOUNDS,
  LIMIT_DEFAULTS,
  MDI_MAX_KW,
  type LimitName,
  type SiteSettings,
} from '@qtech-ems/contracts';

export type FieldName = Exclude<keyof SiteSettings, 'siteId' | 'energyGuardSupported'>;

export interface LimitField {
  name: FieldName;
  label: string;
  unit: string;
  max: number;
  min?: number;
  /** Built-in number used while the field is empty; absent when there is none. */
  fallback?: number;
  hint?: string;
}

const limit = (name: LimitName, label: string, unit: string, hint?: string): LimitField => ({
  name,
  label,
  unit,
  ...LIMIT_BOUNDS[name],
  fallback: LIMIT_DEFAULTS[name],
  hint,
});

/** The values of "Limits and targets", in the order and groups of the page. */
export const GROUPS: { title: string; fields: LimitField[] }[] = [
  {
    title: 'Voltage',
    fields: [
      limit('vlnNominalV', 'Nominal phase voltage, line to neutral (V)', 'V'),
      limit('vllNominalV', 'Nominal line voltage, line to line (V)', 'V'),
      limit('voltageAlarmPct', 'Voltage alarm: deviation from nominal (%)', '%'),
      limit('vUnbalanceAlarmPct', 'Voltage unbalance alarm level (%)', '%'),
    ],
  },
  {
    title: 'Frequency',
    fields: [
      limit('freqNominalHz', 'Nominal frequency (Hz)', 'Hz'),
      limit('freqWarnHz', 'Allowed frequency deviation from nominal (Hz)', 'Hz'),
    ],
  },
  {
    title: 'Current',
    fields: [limit('iUnbalanceAlarmPct', 'Current unbalance alarm level (%)', '%')],
  },
  {
    title: 'Power factor',
    fields: [limit('pfAlarmMin', 'Power factor alarm: lowest allowed', '')],
  },
  {
    title: 'Demand',
    fields: [
      {
        name: 'contractMdiKw',
        label: 'Contract maximum demand (kW)',
        unit: 'kW',
        max: MDI_MAX_KW,
        hint: 'The demand your utility contract allows. Gauges and demand alarms compare against it.',
      },
      limit('mdiAlarmPct', 'Demand alarm level (% of contract maximum demand)', '%'),
    ],
  },
  {
    title: 'Energy',
    fields: [
      {
        name: 'energyGuardTolerance',
        label: 'Bad reading guard tolerance (times Max kW)',
        unit: 'times Max kW',
        min: ENERGY_GUARD_TOLERANCE_MIN,
        max: ENERGY_GUARD_TOLERANCE_MAX,
        fallback: ENERGY_GUARD_TOLERANCE_DEFAULT,
        hint: 'A jump in a meter reading bigger than Max kW x the time passed x this number is held for review instead of being counted.',
      },
      {
        name: 'emissionFactorKgPerKwh',
        label: 'Emission factor (kg CO2 per kWh)',
        unit: 'kg CO2 per kWh',
        max: EMISSION_FACTOR_MAX,
        hint: 'Used to convert energy to carbon emissions.',
      },
    ],
  },
];

export const FIELDS: LimitField[] = GROUPS.flatMap((g) => g.fields);
