import {
  CostQuerySchema,
  EMPTY_TARIFF,
  productionDaysBetween,
  windowOnProductionDay,
  type CostBucket,
  type CostComponents,
  type CostResponse,
  type TariffDoc,
} from '@qtech-ems/contracts';
import type { CostParts } from '../types';
import { mockCalendarCut } from '../../../handlers/productionCalendar';
import { json, type MockHandler } from '../../../handlers/types';
import {
  bad,
  data,
  fixtureFlag,
  fromF1,
  listParam,
  missing,
  parseRange,
  selectionOf,
  siteIsoOf,
  toF1,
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

/** Share of the incomer's cost the fixture's retired meter reports (same as the energy handler's). */
const RETIRED_SHARE = 0.02;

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

  // A retired meter chosen alone shows its own cost (owner 2026-12-08), with a warning; it is never in a sum. The demo
  // data has no history for it, so, as in the energy handler, it is lent a small fixed share of the incomer's.
  const soleRetired =
    Array.isArray(sel) && sel.length === 1 && d.node(sel[0] as string)?.retired
      ? (sel[0] as string)
      : null;
  const scale = (x: number) => (soleRetired ? x * RETIRED_SHARE : x);
  const src = soleRetired ? d.MAIN : sel;
  const scaleParts = (p: CostParts): CostParts => ({
    ...p,
    offpeak: scale(p.offpeak),
    peak: scale(p.peak),
    mdi: scale(p.mdi),
  });
  const parts = scaleParts(d.cost(src, range.from, range.to, 'total'));
  const peakKw = scale(d.peakDemand(src, range.from, range.to, 'total').v ?? 0);
  // As the API: a window that starts on a production day start has production-day buckets (owner answer C5). The
  // calendar works on real instants, the demo data on F1 (site wall clock) times.
  const cut = mockCalendarCut();
  const real = { from: fromF1(range.from), to: fromF1(range.to) };
  const bins =
    grain === 'day' && windowOnProductionDay(cut, real.from, real.to)
      ? productionDaysBetween(cut.rules, cut.timeZone, real.from, real.to).map((day) => {
          const t = toF1(day.start);
          const t0 = Math.max(t, range.from);
          return { t, t0, ...d.cost(src, t0, Math.min(toF1(day.end), range.to), 'total') };
        })
      : grain === 'total'
        ? []
        : d.cost(src, range.from, range.to, grain);
  const buckets: CostBucket[] = bins
    // Future buckets (after the frozen clock) carry no data yet.
    .filter((b) => b.t0 < d.NOW)
    .map((b) => ({ ts: siteIsoOf(b.t), ...components(scaleParts(b)) }));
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
  const warnings = soleRetired ? [`meter ${soleRetired} is retired; showing its own cost`] : [];
  return json({ ...base, configured: true, ...sample, warnings } satisfies FxCostResponse);
};
