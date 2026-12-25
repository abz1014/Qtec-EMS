import {
  buildCoverage,
  coverageNote,
  bucketStarts,
  EMPTY_TARIFF,
  isPeakHour,
  isTariffConfigured,
  NO_ENERGY_RATES_MESSAGE,
  siteMidnight,
  siteParts,
  productionBucketStarts,
  startOfSiteDay,
  windowOnProductionDay,
  startOfSiteMonth,
  TariffDocSchema,
  TariffVersionInputSchema,
  toSiteIso,
  type CostBucket,
  type CostComponents,
  type CostResponse,
  type TariffDoc,
  type TariffVersion,
} from '@qtech-ems/contracts';
import { mockCalendarCut } from './productionCalendar';
import * as engine from '../engine';
import { mockHierarchy } from './hierarchy';
import { json, type MockHandler } from './types';

const HOUR = 3_600_000;
const MOCK_KWH_PER_HOUR = 50;
const MOCK_PEAK_KW = 600;

let tariff: TariffDoc = EMPTY_TARIFF;
/** Tariff versions of the session (C-3). Empty until the first save. The mock cost is priced with `tariff` only. */
let versions: TariffVersion[] = [];
let versionSeq = 0;

/** Test hook: back to the empty tariff and no versions. */
export function resetMockTariff(): void {
  tariff = EMPTY_TARIFF;
  versions = [];
  versionSeq = 0;
}

const NOW_ISO = () => new Date().toISOString();
const bad = (message: string, status = 400) =>
  json({ statusCode: status, error: status === 409 ? 'Conflict' : 'Bad Request', message }, status);

/** The version in force now: the last one whose start is not in the future. */
function refreshInForce(): void {
  const now = Date.now();
  let hit = 0;
  versions.sort((a, b) =>
    a.effectiveFrom === null
      ? -1
      : b.effectiveFrom === null
        ? 1
        : a.effectiveFrom.localeCompare(b.effectiveFrom),
  );
  versions.forEach((v, i) => {
    if (i > 0 && v.effectiveFrom && Date.parse(v.effectiveFrom) <= now) hit = i;
  });
  versions.forEach((v, i) => (v.inForce = i === hit));
  if (versions[hit]) tariff = versions[hit]!.tariff;
}

function startIso(raw: string): string | null {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (d) return toSiteIso(siteMidnight(Number(d[1]), Number(d[2]) - 1, Number(d[3])));
  const t = Date.parse(raw);
  return Number.isFinite(t) && t % HOUR === 0 ? toSiteIso(t) : null;
}

function versionsHandler(
  path: string,
  method: string,
  body: unknown,
  headers: Headers,
): Response | undefined {
  // as the real server (Fastify): a JSON content type with no body is a 400
  if (
    path.startsWith('/cost/tariff/versions') &&
    body === undefined &&
    headers.get('content-type')?.includes('application/json')
  ) {
    return bad("Body cannot be empty when content-type is set to 'application/json'");
  }
  if (path === '/cost/tariff/versions' && method === 'GET') return json({ versions });
  if (path === '/cost/tariff/versions' && method === 'POST') {
    const p = TariffVersionInputSchema.safeParse(body);
    if (!p.success) return bad(p.error.issues.map((i) => i.message).join('; '));
    let from: string | null = null;
    if (versions.length > 0) {
      from = p.data.effectiveFrom ? startIso(p.data.effectiveFrom) : null;
      if (!from) return bad('effectiveFrom: a start date is required for a new version');
      if (versions.some((v) => v.effectiveFrom === from))
        return bad('Another tariff version already starts at that time.', 409);
    }
    const v: TariffVersion = {
      id: `mock-v${++versionSeq}`,
      effectiveFrom: from,
      tariff: p.data.tariff,
      createdAt: NOW_ISO(),
      createdBy: 'mock',
      updatedAt: NOW_ISO(),
      updatedBy: 'mock',
      inForce: false,
    };
    versions.push(v);
    refreshInForce();
    return json(v, 201);
  }
  const m = /^\/cost\/tariff\/versions\/([^/]+)$/.exec(path);
  if (!m) return undefined;
  const v = versions.find((x) => x.id === m[1]);
  if (!v)
    return json({ statusCode: 404, error: 'Not Found', message: 'tariff version not found' }, 404);
  if (method === 'PUT') {
    const p = TariffVersionInputSchema.safeParse(body);
    if (!p.success) return bad(p.error.issues.map((i) => i.message).join('; '));
    if (v.effectiveFrom !== null) {
      const from = p.data.effectiveFrom ? startIso(p.data.effectiveFrom) : null;
      if (!from) return bad('effectiveFrom: a start date is required');
      if (versions.some((x) => x.id !== v.id && x.effectiveFrom === from))
        return bad('Another tariff version already starts at that time.', 409);
      v.effectiveFrom = from;
    }
    v.tariff = p.data.tariff;
    v.updatedAt = NOW_ISO();
    refreshInForce();
    return json(v);
  }
  if (method === 'DELETE') {
    if (v.effectiveFrom === null) return bad('The first tariff version cannot be deleted', 409);
    versions = versions.filter((x) => x.id !== v.id);
    refreshInForce();
    return new Response(null, { status: 204 });
  }
  return undefined;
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
    // as the API: a window that starts on a production day start has production-day buckets
    const cut = mockCalendarCut();
    const starts =
      grain === 'day' && windowOnProductionDay(cut, from, to)
        ? productionBucketStarts(from, to, 'day', cut)
        : bucketStarts(grain === 'day' ? startOfSiteDay(from) : startOfSiteMonth(from), to, grain);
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

/** As the API's partial-cost sentence: the meters of the selection (empty = all) that are offline in the mock. */
function offlineNote(nodeIds: string | null): string | null {
  const nodes = mockHierarchy().nodes;
  const wanted = new Set(nodeIds ? nodeIds.split(',') : []);
  const selected = (id: string | null): boolean => {
    const n = nodes.find((x) => x.id === id);
    return !!n && (wanted.has(n.id) || selected(n.parentId));
  };
  return coverageNote(
    buildCoverage(
      nodes
        .filter((n) => n.deviceId && (wanted.size === 0 || selected(n.id)))
        .map((n) => {
          const lost = engine.offlineSinceOf(n.deviceId!) !== null;
          return { name: n.name, hasData: !lost, reason: lost ? 'communication_lost' : null };
        }),
    ),
  );
}

/** Real-mode mock handler for /cost (owner: K1). `configured: false` until a tariff is stored in the session. */
export const costHandler: MockHandler = ({ path, method, body, url, headers }) => {
  const vr = versionsHandler(path, method, body, headers);
  if (vr) return vr;
  if (path === '/cost/tariff' && method === 'GET') return json(tariff);
  if (path === '/cost/tariff' && method === 'PUT') {
    const parsed = TariffDocSchema.safeParse(body);
    if (!parsed.success) {
      const message = parsed.error.issues
        .map((i) => `${i.path.join('.') || 'body'}: ${i.message}`)
        .join('; ');
      return json({ statusCode: 400, error: 'Bad Request', message }, 400);
    }
    if (!isTariffConfigured(parsed.data)) return bad(NO_ENERGY_RATES_MESSAGE);
    if (versions.length > 1) return bad('There is more than one tariff version', 409);
    tariff = parsed.data;
    // as the API: the single save is also version 1
    if (versions[0]) versions[0].tariff = tariff;
    else {
      versions.push({
        id: `mock-v${++versionSeq}`,
        effectiveFrom: null,
        tariff,
        createdAt: NOW_ISO(),
        createdBy: 'mock',
        updatedAt: NOW_ISO(),
        updatedBy: 'mock',
        inForce: true,
      });
    }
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
    const cost = mockCost(from, to, grain as 'day' | 'month' | 'total');
    const note = cost.configured ? offlineNote(url.searchParams.get('nodeIds')) : null;
    return json(
      note
        ? {
            ...cost,
            incomplete: true,
            warnings: [...cost.warnings, `The total is partial: ${note}.`],
          }
        : cost,
    );
  }
  return undefined;
};
