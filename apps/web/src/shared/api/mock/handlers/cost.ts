import {
  bucketStarts,
  EMPTY_TARIFF,
  isPeakHour,
  isTariffConfigured,
  siteMidnight,
  siteParts,
  startOfSiteDay,
  startOfSiteMonth,
  TariffDocSchema,
  toSiteIso,
  type CostBucket,
  type CostComponents,
  type CostResponse,
  type TariffDoc,
} from '@qtech-ems/contracts';
import { json, type MockHandler } from './types';

const HOUR = 3_600_000;
const MOCK_KWH_PER_HOUR = 50;
const MOCK_PEAK_KW = 600;

let tariff: TariffDoc = EMPTY_TARIFF;

/** Test hook: back to the empty tariff. */
export function resetMockTariff(): void {
  tariff = EMPTY_TARIFF;
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const sum = (p: (number | null)[]) => {
  const v = p.filter((x): x is number => x !== null);
  return v.length ? round2(v.reduce((a, b) => a + b, 0)) : null;
};

function monthFrac(s: number, e: number): number {
  let out = 0;
  for (let t = s; t < e;) {
    const p = siteParts(t);
    const m0 = startOfSiteMonth(t);
    const m1 = siteMidnight(p.y, p.m + 1, 1);
    const end = Math.min(m1, e);
    out += (end - t) / (m1 - m0);
    t = end;
  }
  return out;
}

function parts(t: TariffDoc, s: number, e: number): CostComponents {
  let peak = 0;
  let off = 0;
  for (let h = Math.ceil(s / HOUR) * HOUR; h < e; h += HOUR) {
    if (isPeakHour(t, siteParts(h).h)) peak += MOCK_KWH_PER_HOUR;
    else off += MOCK_KWH_PER_HOUR;
  }
  const frac = monthFrac(s, e);
  const offpeak = round2(off * (t.offPeakRatePerKwh ?? 0));
  const peakCost = round2(peak * (t.peakRatePerKwh ?? 0));
  const mdi = t.mdiRatePerKw === null ? null : round2(MOCK_PEAK_KW * t.mdiRatePerKw * frac);
  const fixed = t.fixedChargePerMonth === null ? null : round2(t.fixedChargePerMonth * frac);
  return { offpeak, peak: peakCost, mdi, fixed, total: sum([offpeak, peakCost, mdi, fixed]) };
}

/** Deterministic mock cost: flat 50 kWh per hour and a 600 kW demand peak, priced with the session tariff. */
export function mockCost(from: number, to: number, grain: 'day' | 'month' | 'total'): CostResponse {
  const base = { currency: 'PKR' as const, from: toSiteIso(from), to: toSiteIso(to) };
  if (!isTariffConfigured(tariff)) {
    return {
      configured: false,
      ...base,
      offpeakKwh: null,
      peakKwh: null,
      mdiPeakKw: null,
      totals: { offpeak: null, peak: null, mdi: null, fixed: null, total: null },
      buckets: [],
      warnings: [],
    };
  }
  let peakKwh = 0;
  let offKwh = 0;
  for (let h = Math.ceil(from / HOUR) * HOUR; h < to; h += HOUR) {
    if (isPeakHour(tariff, siteParts(h).h)) peakKwh += MOCK_KWH_PER_HOUR;
    else offKwh += MOCK_KWH_PER_HOUR;
  }
  const buckets: CostBucket[] = [];
  if (grain !== 'total') {
    const starts = bucketStarts(
      grain === 'day' ? startOfSiteDay(from) : startOfSiteMonth(from),
      to,
      grain,
    );
    starts.forEach((b0, i) => {
      const b1 =
        starts[i + 1] ??
        (grain === 'day' ? b0 + 24 * HOUR : siteMidnight(siteParts(b0).y, siteParts(b0).m + 1, 1));
      // the second day, once it is over, is shown as partly reported so the note can be seen in the demo
      const partial = grain === 'day' && i === 1 && starts.length >= 3 && b1 <= Date.now();
      buckets.push({
        ts: toSiteIso(b0),
        ...parts(tariff, Math.max(b0, from), Math.min(b1, to)),
        ...(partial ? { partial: true } : {}),
      });
    });
  }
  const warnings: string[] = [];
  if (tariff.mdiRatePerKw === null) warnings.push('MDI rate is not set; MDI charge left out');
  if (tariff.fixedChargePerMonth === null) warnings.push('Fixed charge is not set; left out');
  return {
    configured: true,
    ...base,
    offpeakKwh: offKwh,
    peakKwh,
    mdiPeakKw: tariff.mdiRatePerKw === null ? null : MOCK_PEAK_KW,
    totals: parts(tariff, from, to),
    buckets,
    warnings,
  };
}

/** Real-mode mock handler for /cost (owner: K1). `configured: false` until a tariff is stored in the session. */
export const costHandler: MockHandler = ({ path, method, body, url }) => {
  if (path === '/cost/tariff' && method === 'GET') return json(tariff);
  if (path === '/cost/tariff' && method === 'PUT') {
    const parsed = TariffDocSchema.safeParse(body);
    if (!parsed.success) {
      const message = parsed.error.issues
        .map((i) => `${i.path.join('.') || 'body'}: ${i.message}`)
        .join('; ');
      return json({ statusCode: 400, error: 'Bad Request', message }, 400);
    }
    tariff = parsed.data;
    return json(tariff);
  }
  if (path === '/cost' && method === 'GET') {
    const from = Date.parse(url.searchParams.get('from') ?? '');
    const to = Date.parse(url.searchParams.get('to') ?? '');
    const grain = url.searchParams.get('grain') ?? 'total';
    if (
      !Number.isFinite(from) ||
      !Number.isFinite(to) ||
      from >= to ||
      !['day', 'month', 'total'].includes(grain)
    ) {
      return json(
        { statusCode: 400, error: 'Bad Request', message: 'from, to or grain is invalid' },
        400,
      );
    }
    return json(mockCost(from, to, grain as 'day' | 'month' | 'total'));
  }
  return undefined;
};
