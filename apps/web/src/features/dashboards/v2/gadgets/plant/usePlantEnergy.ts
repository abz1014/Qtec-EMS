import { useMemo } from 'react';
import { toSiteIso, type EnergyGrain, type ResolvedPeriod } from '@qtech-ems/contracts';
import { toEnergy, isLongRange } from '@/shared/api/queries';
import { productionRangeBlocked, useNodeEnergy } from '@/shared/api/energyQueries';

/**
 * Active energy of the whole site (every node and device) over the period, from the one energy service
 * (`GET /energy/nodes`). Hour grain stops at now (the current hour's bucket starts before it), so the request never reaches into the future.
 */
export function usePlantEnergy(period: ResolvedPeriod, grain: EnergyGrain) {
  const to = grain === 'hour' ? Math.min(period.current.to, period.now) : period.current.to;
  const q = useNodeEnergy(
    {
      tagKey: 'e_act_del',
      from: toSiteIso(period.current.from),
      to: toSiteIso(to),
      grain,
      cut: period.cut,
    },
    // judged on the whole period: an hour request stops at now, which is short early in the month
    { long: isLongRange(period.current.from, period.current.to) },
  );
  const energy = useMemo(() => (q.data ? toEnergy(q.data) : undefined), [q.data]);
  // nothing is requested for such a period: the gadget says why instead of loading for ever
  const blocked = productionRangeBlocked(period.cut, period.current.from, to);
  return { query: q, node: q.data, energy, to, blocked };
}
