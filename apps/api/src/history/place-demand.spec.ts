import { DEMAND_REGISTER_KEYS } from '@qtech-ems/contracts';
import { COST_DEMAND_KEYS, toKw } from '../cost/cost.service';
import { demandFactor, isDemandRead } from './place-stats';

describe('the demand read of a place with replaced meters', () => {
  it('takes the registers and units as the cost does', () => {
    // one list for the cost, the report, the gadget and the places
    expect(DEMAND_REGISTER_KEYS).toEqual(['p_dmd_present', 'p_dmd_peak', 'p_total']);
    expect(COST_DEMAND_KEYS).toBe(DEMAND_REGISTER_KEYS);
    expect(isDemandRead(COST_DEMAND_KEYS)).toBe(true);
    for (const unit of [null, 'W', 'w', 'kW', 'kw', 'MW', 'mw', 'A', ''])
      expect(demandFactor(unit)).toBe(toKw(1, unit));
  });
});
