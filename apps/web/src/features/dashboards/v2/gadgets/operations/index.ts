import { BALANCE_MIDNIGHT_PRESETS, registerV2Gadget } from '../registry';
import { EnergyBalanceBody, BalanceByAreaBody } from './BalanceBodies';
import { AlarmSummaryBody, FleetHealthBody } from './HealthBodies';
import { LoadProfileBody } from './LoadProfileBody';
import { QuantityTrendBody } from './QuantityTrendBody';
import { SiteNowBody } from './SiteNowBody';

/**
 * Operations group (D3): kpi, line_profile, quantity_trend, energy_balance, balance_by_area, fleet_health,
 * alarm_summary. Bodies report their tables to the card with `useGadgetCsv`.
 */
export function register(): void {
  registerV2Gadget({ type: 'kpi', Body: SiteNowBody });
  registerV2Gadget({ type: 'line_profile', Body: LoadProfileBody });
  registerV2Gadget({ type: 'quantity_trend', Body: QuantityTrendBody });
  const midnightFor = BALANCE_MIDNIGHT_PRESETS;
  registerV2Gadget({ type: 'energy_balance', Body: EnergyBalanceBody, midnightFor });
  registerV2Gadget({ type: 'balance_by_area', Body: BalanceByAreaBody, midnightFor });
  registerV2Gadget({ type: 'fleet_health', Body: FleetHealthBody });
  registerV2Gadget({ type: 'alarm_summary', Body: AlarmSummaryBody });
}
