import { registerV2Gadget } from '../registry';
import { EnergyBalanceBody, BalanceByAreaBody } from './BalanceBodies';
import { AlarmSummaryBody, FleetHealthBody } from './HealthBodies';
import { LoadProfileBody } from './LoadProfileBody';
import { QuantityTrendBody } from './QuantityTrendBody';
import { SiteNowBody } from './SiteNowBody';
import { lazyCsv } from './shared';

/** Operations group (D3): kpi, line_profile, quantity_trend, energy_balance, balance_by_area, fleet_health, alarm_summary. */
export function register(): void {
  registerV2Gadget({
    type: 'kpi',
    Body: SiteNowBody,
    toCsv: ({ doc, period }) => lazyCsv(doc.id, period, 'site-now'),
  });
  registerV2Gadget({
    type: 'line_profile',
    Body: LoadProfileBody,
    toCsv: ({ doc, period }) => lazyCsv(doc.id, period, 'load-profile'),
  });
  registerV2Gadget({
    type: 'quantity_trend',
    Body: QuantityTrendBody,
    toCsv: ({ doc, period }) =>
      lazyCsv(doc.id, period, String(doc.options?.['quantity'] ?? 'quantity').replace('_', '-')),
  });
  registerV2Gadget({
    type: 'energy_balance',
    Body: EnergyBalanceBody,
    toCsv: ({ doc, period }) => lazyCsv(doc.id, period, 'energy-balance'),
  });
  registerV2Gadget({
    type: 'balance_by_area',
    Body: BalanceByAreaBody,
    toCsv: ({ doc, period }) => lazyCsv(doc.id, period, 'balance-by-area'),
  });
  registerV2Gadget({
    type: 'fleet_health',
    Body: FleetHealthBody,
    toCsv: ({ doc, period }) => lazyCsv(doc.id, period, 'data-health'),
  });
  registerV2Gadget({
    type: 'alarm_summary',
    Body: AlarmSummaryBody,
    toCsv: ({ doc, period }) =>
      lazyCsv(
        doc.id,
        period,
        doc.options?.['scope'] === 'comm' ? 'communication-events' : 'alarm-summary',
      ),
  });
}
