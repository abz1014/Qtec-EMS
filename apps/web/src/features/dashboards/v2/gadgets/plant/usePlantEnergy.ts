import { useMemo } from 'react';
import { toSiteIso, type EnergyGrain, type ResolvedPeriod } from '@qtech-ems/contracts';
import { toEnergy, useNodeEnergy } from '@/shared/api/queries';

const HOUR = 3_600_000;

/**
 * Active energy of the whole site (every node and device) over the period, from the one energy service
 * (`GET /energy/nodes`). Hour grain stops at the end of the current hour so the axis has no future buckets.
 */
export function usePlantEnergy(period: ResolvedPeriod, grain: EnergyGrain) {
  const to =
    grain === 'hour'
      ? Math.min(period.current.to, Math.ceil(period.now / HOUR) * HOUR)
      : period.current.to;
  const q = useNodeEnergy({
    tagKey: 'e_act_del',
    from: toSiteIso(period.current.from),
    to: toSiteIso(to),
    grain,
  });
  const energy = useMemo(() => (q.data ? toEnergy(q.data) : undefined), [q.data]);
  return { query: q, node: q.data, energy, to };
}
