import { registerV2Gadget } from '../registry';
import { DemandMdiBody } from './demandMdi/DemandMdiBody';
import { EnergyPfBody } from './energyPf/EnergyPfBody';

/** Energy group (D4): demand_mdi, energy_pf_combo. */
export function register(): void {
  registerV2Gadget({
    type: 'demand_mdi',
    Body: DemandMdiBody,
    midnightPeriods: true,
  });
  registerV2Gadget({
    type: 'energy_pf_combo',
    Body: EnergyPfBody,
  });
}
