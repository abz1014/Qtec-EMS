import {
  CostQuerySchema,
  EMPTY_TARIFF,
  type CostBucket,
  type CostComponents,
  type CostResponse,
  type TariffDoc,
} from '@qtech-ems/contracts';
import type { CostParts } from '../types';
import { json, type MockHandler } from '../../../handlers/types';
import {
  bad,
  data,
  fixtureFlag,
  listParam,
  missing,
  parseRange,
  selectionOf,
  siteIsoOf,
} from './fxCommon';

/** The mockup tariff as the stored `tariff_doc` (what `?fixtureTariff=1` answers). */
export function mockupTariffDoc(): TariffDoc {
  const t = data().tariff;
  return {
    schemaVersion: 1,
    currency: 'PKR',
    peakWindows: [{ startHour: t.peakHours[0], endHour: t.peakHours[1] }],
    peakRatePerKwh: t.peakRate,
    offPeakRatePerKwh: t.offpeakRate,
    mdiRatePerKw: t.mdiRatePerKw,
    fixedChargePerMonth: t.fixedPerMonth,
  };
}

const components = (p: CostParts): CostComponents => ({
  offpeak: p.offpeak,
  peak: p.peak,
  mdi: p.mdi,
  fixed: p.fixed,
  total: p.total,
});

/**
 * Sample amounts that ride along with `configured: false` (a fixture-only extension of CostResponse): the
 * mockup shows its cost gadgets in the Preview state with these numbers.
 */
export type FxCostResponse = CostResponse & {
  sample?: Pick<CostResponse, 'offpeakKwh' | 'peakKwh' | 'mdiPeakKw' | 'totals' | 'buckets'>;
};

/** GET /cost and GET /cost/tariff. Writes (PUT /cost/tariff) fall through to the plain mock handler. */
export const costHandler: MockHandler = ({ path, method, url }) => {
  if (path === '/cost/tariff' && method === 'GET')
    return json(fixtureFlag('fixtureTariff', { url }) ? mockupTariffDoc() : EMPTY_TARIFF);
  if (path !== '/cost' || method !== 'GET') return undefined;

  const q = url.searchParams;
  const parsed = CostQuerySchema.safeParse(Object.fromEntries(q.entries()));
  if (!parsed.success) return bad(parsed.error.message);
  const range = parseRange(q);
  if (!range) return bad('bad range');
  const sel = selectionOf(listParam(q, 'nodeIds'));
  if (sel === undefined) return missing('node not found');
  const d = data();
  const grain = parsed.data.grain;

  const parts = d.cost(sel, range.from, range.to, 'total');
  const peakKw = d.peakDemand(sel, range.from, range.to, 'total').v;
  const buckets: CostBucket[] =
    grain === 'total'
      ? []
      : d
          .cost(sel, range.from, range.to, grain)
          // Future buckets (after the frozen clock) carry no data yet.
          .filter((b) => b.t0 < d.NOW)
          .map((b) => ({ ts: siteIsoOf(b.t), ...components(b) }));
  const sample = {
    offpeakKwh: parts.offpeak / d.tariff.offpeakRate,
    peakKwh: parts.peak / d.tariff.peakRate,
    mdiPeakKw: peakKw,
    totals: components(parts),
    buckets,
  };
  const base = { currency: 'PKR' as const, from: q.get('from')!, to: q.get('to')! };

  if (!fixtureFlag('fixtureTariff', { url }))
    return json({
      ...base,
      configured: false,
      offpeakKwh: null,
      peakKwh: null,
      mdiPeakKw: null,
      totals: { offpeak: null, peak: null, mdi: null, fixed: null, total: null },
      buckets: [],
      warnings: ['No tariff is set: showing sample values (Preview).'],
      sample,
    } satisfies FxCostResponse);
  return json({ ...base, configured: true, ...sample, warnings: [] } satisfies FxCostResponse);
};
