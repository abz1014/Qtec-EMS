import {
  buildCoverage,
  coverageNote,
  bucketStarts,
  EMPTY_TARIFF,
  isPeakHour,
  isTariffConfigured,
  siteMidnight,
  siteParts,
  productionBucketStarts,
  startOfSiteDay,
  windowOnProductionDay,
  startOfSiteMonth,
  changedSpans,
  tariffAt,
  TariffChangeInputSchema,
  TariffVersionInputSchema,
  toSiteIso,
  type CostBucket,
  type CostComponents,
  type CostResponse,
  type TariffChangePreview,
  type TariffCostParts,
  type TariffDoc,
  type TariffSlice,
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
  revisionSeq = 0;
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

/** Counts the changes of the versions, as the API's `revision`. */
let revisionSeq = 0;
const revision = () => `mock-r${revisionSeq}`;

/** A short token of the previewed change (the API's `confirm` is at most 200 characters). */
function token(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = (Math.imul(h, 33) + text.charCodeAt(i)) >>> 0;
  return `mock.${h.toString(36)}`;
}

type Change = { action: 'create' | 'update' | 'delete'; id?: string };

function sliceList(list: TariffVersion[]): TariffSlice[] {
  return list
    .map((v) => ({
      from: v.effectiveFrom ? Date.parse(v.effectiveFrom) : -Infinity,
      tariff: v.tariff,
    }))
    .sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
}

/** The mock cost of one month under a list of versions (no versions: the empty tariff). */
function monthParts(list: TariffSlice[], from: number, to: number): TariffCostParts {
  const edges = [from, ...list.map((s) => s.from).filter((t) => t > from && t < to), to];
  const all = edges.slice(0, -1).map((s, i) => {
    const t = list.length ? tariffAt(list, s).tariff : EMPTY_TARIFF;
    return isTariffConfigured(t) ? parts(t, s, edges[i + 1]!) : null;
  });
  const of = (k: keyof CostComponents) => sum(all.map((p) => (p ? p[k] : null)));
  return {
    energy: sum([of('offpeak'), of('peak')]),
    mdi: of('mdi'),
    fixed: of('fixed'),
    total: of('total'),
  };
}

/** As the API's preview. The mock site has readings for the last twelve months. */
function mockPreview(change: Change, from: string | null, doc?: TariffDoc): TariffChangePreview {
  const before = sliceList(versions);
  const others = versions.filter((v) => v.id !== change.id);
  const after = sliceList(
    doc ? [...others, { effectiveFrom: from, tariff: doc } as TariffVersion] : others,
  );
  const now = Date.now();
  const spans = changedSpans(
    before.length ? before : [{ from: -Infinity, tariff: EMPTY_TARIFF }],
    after,
    now,
  );
  const months: TariffChangePreview['months'] = [];
  const p = siteParts(now);
  for (let k = 11; k >= 0; k--) {
    const m = siteMidnight(p.y, p.m - k, 1);
    const next = siteMidnight(p.y, p.m - k + 1, 1);
    if (!spans.some((s) => s.from < next && s.to > m)) continue;
    const end = Math.min(next, now);
    months.push({
      month: toSiteIso(m).slice(0, 7),
      soFar: next > now,
      incomplete: false,
      old: monthParts(before, m, end),
      new: monthParts(after, m, end),
    });
  }
  const noCostAfter =
    !after.some((s) => isTariffConfigured(s.tariff)) &&
    before.some((s) => isTariffConfigured(s.tariff));
  const confirmRequired = noCostAfter || months.length > 0;
  return {
    confirmRequired,
    confirm: confirmRequired
      ? token(JSON.stringify([change.action, change.id ?? null, from, doc ?? null, revision()]))
      : null,
    asOf: toSiteIso(now),
    months,
    noCostAfter,
  };
}

const STALE =
  'Someone else changed the tariff while you were working on it. Nothing was saved. Check your change again.';

function versionsHandler(
  path: string,
  method: string,
  body: unknown,
  headers: Headers,
  url: URL,
): Response | undefined {
  // as the real server (Fastify): a JSON content type with no body is a 400
  if (
    path.startsWith('/cost/tariff/versions') &&
    body === undefined &&
    headers.get('content-type')?.includes('application/json')
  ) {
    return bad("Body cannot be empty when content-type is set to 'application/json'");
  }
  if (path === '/cost/tariff/versions' && method === 'GET')
    return json({ versions, revision: revision() });

  const preview = path === '/cost/tariff/versions/preview' && method === 'POST';
  const m = /^\/cost\/tariff\/versions\/([^/]+)$/.exec(path);
  let change: Change;
  let raw = body as Record<string, unknown> | undefined;
  if (preview) {
    const c = TariffChangeInputSchema.safeParse(body);
    if (!c.success) return bad(c.error.issues.map((i) => i.message).join('; '));
    change = c.data;
  } else if (path === '/cost/tariff/versions' && method === 'POST') change = { action: 'create' };
  else if (m && method === 'PUT') change = { action: 'update', id: m[1] };
  else if (m && method === 'DELETE') {
    change = { action: 'delete', id: m[1] };
    raw = Object.fromEntries(url.searchParams);
  } else return undefined;

  if (typeof raw?.revision === 'string' && raw.revision !== revision()) return bad(STALE, 409);
  const v = versions.find((x) => x.id === change.id);
  if (change.action !== 'create' && !v)
    return json({ statusCode: 404, error: 'Not Found', message: 'tariff version not found' }, 404);
  let from: string | null = null;
  let doc: TariffDoc | undefined;
  if (change.action === 'delete') {
    if (v!.effectiveFrom === null) return bad('The first tariff version cannot be deleted', 409);
  } else {
    const p = TariffVersionInputSchema.safeParse(raw);
    if (!p.success) return bad(p.error.issues.map((i) => i.message).join('; '));
    doc = p.data.tariff;
    if (change.action === 'create' ? versions.length > 0 : v!.effectiveFrom !== null) {
      from = p.data.effectiveFrom ? startIso(p.data.effectiveFrom) : null;
      if (!from) return bad('effectiveFrom: a start date is required');
      if (versions.some((x) => x.id !== change.id && x.effectiveFrom === from))
        return bad('Another tariff version already starts at that time.', 409);
    }
  }
  const seen = mockPreview(change, from, doc);
  if (preview) return json(seen);
  if (seen.confirm !== (raw?.confirm ?? null)) {
    return json(
      {
        statusCode: 409,
        error: 'Conflict',
        message: 'This changes the cost of past months. Check them and confirm. Nothing was saved.',
        details: seen,
      },
      409,
    );
  }
  revisionSeq += 1;
  if (change.action === 'delete') {
    versions = versions.filter((x) => x.id !== v!.id);
    refreshInForce();
    return new Response(null, { status: 204 });
  }
  if (change.action === 'update') {
    v!.effectiveFrom = from;
    v!.tariff = doc!;
    v!.updatedAt = NOW_ISO();
    refreshInForce();
    return json(v);
  }
  const added: TariffVersion = {
    id: `mock-v${++versionSeq}`,
    effectiveFrom: from,
    tariff: doc!,
    createdAt: NOW_ISO(),
    createdBy: 'mock',
    updatedAt: NOW_ISO(),
    updatedBy: 'mock',
    inForce: false,
  };
  versions.push(added);
  refreshInForce();
  return json(added, 201);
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
  const vr = versionsHandler(path, method, body, headers, url);
  if (vr) return vr;
  if (path === '/cost/tariff' && method === 'GET') return json(tariff);
  if (path === '/cost/tariff' && method === 'PUT') {
    // as the API on PostgreSQL: the one-step save is closed
    return json(
      {
        statusCode: 410,
        error: 'Gone',
        message:
          'This page is out of date: reload it. Rates are now saved with a start date, by an administrator, in Setup > Tariff.',
      },
      410,
    );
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
