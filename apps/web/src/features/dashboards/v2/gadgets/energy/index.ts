import { registerV2Gadget } from '../registry';
import { DemandMdiBody } from './demandMdi/DemandMdiBody';
import { EnergyPfBody } from './energyPf/EnergyPfBody';
import { lazyCsv } from './shared';

/** Energy group (D4): demand_mdi, energy_pf_combo. */
export function register(): void {
  registerV2Gadget({
    type: 'demand_mdi',
    Body: DemandMdiBody,
    toCsv: ({ doc, period }) => lazyCsv(doc.id, period, 'peak-demand'),
  });
  registerV2Gadget({
    type: 'energy_pf_combo',
    Body: EnergyPfBody,
    toCsv: ({ doc, period }) => lazyCsv(doc.id, period, 'energy-power-factor'),
  });
}
