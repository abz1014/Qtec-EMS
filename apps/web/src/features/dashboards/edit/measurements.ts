import type { GadgetType } from '@qtech-ems/contracts';
import { TAG_LABELS } from '../../diagrams/device/readings';

/** A choice for a gadget's Measurement: the template tag key (stored) with an operator-facing name and unit. */
export interface MeasurementChoice {
  key: string;
  label: string;
  unit: string;
}

const m = (key: string, unit: string, label = TAG_LABELS[key] ?? key): MeasurementChoice => ({
  key,
  label,
  unit,
});

const ENERGY: MeasurementChoice[] = [
  m('e_act_del', 'kWh'),
  m('e_act_rec', 'kWh'),
  m('e_react_del', 'kvarh'),
  m('e_react_rec', 'kvarh'),
];

const QUANTITIES: MeasurementChoice[] = [
  m('p_total', 'kW'),
  m('q_total', 'kvar'),
  m('s_total', 'kVA'),
  m('pf_total', ''),
  m('p_dmd_present', 'kW'),
  m('i_avg', 'A'),
  m('v_ll_avg', 'V'),
  m('v_ln_avg', 'V'),
  m('freq', 'Hz'),
];

/** Gadgets whose measurement is fixed by what they show: the form hides the field. */
const FIXED: readonly GadgetType[] = ['device_status', 'fleet_health', 'recent_events', 'carbon'];

/** The measurements a gadget type can show, or null when it has no choice. */
export function measurementChoices(type: GadgetType): MeasurementChoice[] | null {
  if (FIXED.includes(type)) return null;
  switch (type) {
    case 'power_factor':
      return ENERGY.slice(0, 2);
    case 'kpi':
      return [...QUANTITIES, m('today_kwh', 'kWh', 'Energy today')];
    case 'line_profile':
    case 'demand_mdi':
      return QUANTITIES;
    default:
      return ENERGY;
  }
}

/** Friendly name for any tag key, never the raw key. */
export function measurementLabel(key: string, dayStart?: string): string {
  const hit = [...ENERGY, ...QUANTITIES].find((c) => c.key === key);
  if (hit) return hit.label;
  if (key === 'today_kwh') return dayStart ? `Energy today (since ${dayStart})` : 'Energy today';
  return TAG_LABELS[key] ?? 'Custom measurement';
}

/** "Active energy delivered (kWh)". */
export function measurementOptionText(c: MeasurementChoice, dayStart?: string): string {
  const label = c.key === 'today_kwh' ? measurementLabel(c.key, dayStart) : c.label;
  return c.unit ? `${label} (${c.unit})` : label;
}
