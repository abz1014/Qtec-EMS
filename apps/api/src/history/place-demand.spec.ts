import { COST_DEMAND_KEYS, toKw } from '../cost/cost.service';
import { DEMAND_ORDER, demandFactor, isDemandRead } from './place-stats';

describe('the demand read of a place with replaced meters', () => {
  it('takes the registers and units as the cost does', () => {
    expect(DEMAND_ORDER).toEqual(COST_DEMAND_KEYS);
    expect(isDemandRead(COST_DEMAND_KEYS)).toBe(true);
    for (const unit of [null, 'W', 'w', 'kW', 'kw', 'MW', 'mw', 'A', ''])
      expect(demandFactor(unit)).toBe(toKw(1, unit));
  });
});
