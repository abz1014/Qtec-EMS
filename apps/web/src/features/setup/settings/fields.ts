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

export type FieldName = Exclude<
  keyof SiteSettings,
  'siteId' | 'demandIntervalMin' | 'demandMethod' | 'energyGuardSupported'
>;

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

const WARNING = 'A warning is raised only while this is lower than the alarm value.';
const PF_WARNING = 'A warning is raised only while this is higher than the alarm value.';
const NO_ALARM = 'No alarm is raised from this value yet: its priority and delay are not set.';

/** The values of "Limits and targets", in the order and groups of the page. */
export const GROUPS: { title: string; fields: LimitField[] }[] = [
  {
    title: 'Voltage',
    fields: [
      limit('vlnNominalV', 'Nominal phase voltage, line to neutral (V)', 'V'),
      limit('vllNominalV', 'Nominal line voltage, line to line (V)', 'V'),
      limit('voltageWarnPct', 'Voltage warning: deviation from nominal (%)', '%', WARNING),
      limit('voltageAlarmPct', 'Voltage alarm: deviation from nominal (%)', '%'),
      limit('vUnbalanceAlarmPct', 'Voltage unbalance alarm level (%)', '%', NO_ALARM),
      limit('thdVWarnPct', 'Voltage THD warning level (%)', '%', NO_ALARM),
      limit('thdVAlarmPct', 'Voltage THD alarm level (%)', '%', NO_ALARM),
    ],
  },
  {
    title: 'Frequency',
    fields: [
      limit('freqNominalHz', 'Nominal frequency (Hz)', 'Hz'),
      limit('freqWarnHz', 'Frequency warning: deviation from nominal (Hz)', 'Hz', WARNING),
      limit('freqAlarmHz', 'Frequency alarm: deviation from nominal (Hz)', 'Hz'),
    ],
  },
  {
    title: 'Current',
    fields: [limit('iUnbalanceAlarmPct', 'Current unbalance alarm level (%)', '%', NO_ALARM)],
  },
  {
    title: 'Power factor',
    fields: [
      limit('pfWarnMin', 'Power factor warning: lowest allowed, lagging', '', PF_WARNING),
      limit('pfAlarmMin', 'Power factor alarm: lowest allowed, lagging', ''),
    ],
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
      limit('mdiWarnPct', 'Demand warning level (% of contract maximum demand)', '%', WARNING),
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
        hint: 'A jump in a meter reading bigger than Max kW x the time passed x this number is held for review instead of being counted. A change counts from the moment it is saved: readings before that are not checked again, and readings already held stay held. A higher number lets bigger false jumps into the totals. Example: Max kW 554 and 10: a false jump of up to 92 kWh in one minute, or 5,540 kWh after an hour without readings, is counted. A meter without Max kW uses 5,000 kW.',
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
