import {
  EnergyReviewRequestSchema,
  HELD_ENERGY_ID_RE,
  HELD_ENERGY_PAGE_SIZE,
  HELD_ENERGY_PAGE_SIZE_MAX,
  hasPermission,
  type EnergyReview,
  type EnergyReviewRequest,
  type HeldEnergy,
  type HeldEnergyDetail,
  type HeldEnergyPage,
} from '@qtech-ems/contracts';
import { isFixtureMode } from '../fixtureMode';
import { mockUser } from './auth';
import { json, type MockHandler } from './types';

/**
 * Mock of the review of held energy readings (MK-3), with the rules of the API: engineers and admins decide, one
 * decision per jump, the reviewer is the signed-in user, the totals are "pending" until the recount is due. The
 * mock's energy totals do not change. Two jumps are held when the page loads; none in fixture mode, whose screens
 * are compared with the reference shots.
 */
const MINUTE = 60_000;
const RECOUNT_MS = 15 * MINUTE;

interface Stored {
  item: Omit<HeldEnergy, 'status' | 'review'>;
  review: Omit<EnergyReview, 'totals'> | null;
}

function held(tagId: number, unit: number, name: string, agoMin: number): Stored {
  const cur = Math.floor(Date.now() / MINUTE) * MINUTE - agoMin * MINUTE;
  const prev = cur - MINUTE;
  return {
    item: {
      id: `${tagId}.${prev * 1000}.${cur * 1000}`,
      siteId: 'site1',
      siteName: 'Demo Plant',
      deviceId: `mtr-${unit}`,
      deviceName: name,
      deviceEnabled: true,
      retiredAt: null,
      tagKey: 'e_import',
      unit: 'kWh',
      previous: { time: new Date(prev).toISOString(), value: 120_000 },
      current: { time: new Date(cur).toISOString(), value: 120_900 },
      jumpKwh: 900,
      limitKw: 5000,
      tolerance: 1.5,
      allowedKwh: 125,
      limitSource: 'default',
      heldAt: new Date(cur + 5 * MINUTE).toISOString(),
    },
    review: null,
  };
}

const seed = () => [held(1, 11, 'Compressor Room', 90), held(2, 12, 'HVAC Plant', 240)];
let store: Stored[] = seed();

/** Test helper: back to the two open jumps. */
export function resetMockEnergyGuard(): void {
  store = seed();
}

function view({ item, review }: Stored): HeldEnergy {
  if (!review) return { ...item, status: 'open', review: null };
  const due = Date.parse(review.reviewedAt) + RECOUNT_MS;
  const status =
    review.decision === 'meter_replaced' ? 'unchanged' : Date.now() < due ? 'pending' : 'updated';
  return {
    ...item,
    status: 'reviewed',
    review: {
      ...review,
      totals: { status, expectedBy: status === 'pending' ? new Date(due).toISOString() : null },
    },
  };
}

function detail(s: Stored): HeldEnergyDetail {
  const item = view(s);
  const step = (from: { time: string; value: number }, k: number) => ({
    time: new Date(Date.parse(from.time) + k * MINUTE).toISOString(),
    value: from.value + k * 10,
    role: null,
    rejected: false,
  });
  const wrong = item.review?.wrongReading;
  return {
    ...item,
    readings: [
      step(item.previous, -2),
      step(item.previous, -1),
      { ...item.previous, role: 'previous', rejected: wrong === 'previous' },
      { ...item.current, role: 'current', rejected: wrong === 'current' },
      step(item.current, 1),
      step(item.current, 2),
    ],
  };
}

const fail = (status: number, message: string, details?: unknown) =>
  json({ statusCode: status, error: 'Error', message, details }, status);
const NOT_HELD = 'This reading is not held for review.';

function page(url: URL, status: string, by: (x: HeldEnergy) => string): Response {
  const q = url.searchParams;
  const n = (name: string, dflt: number) => (q.get(name) ? Number(q.get(name)) : dflt);
  const pageNo = n('page', 1);
  const pageSize = n('pageSize', HELD_ENERGY_PAGE_SIZE);
  const from = q.get('from') ? Date.parse(q.get('from')!) : -Infinity;
  const to = q.get('to') ? Date.parse(q.get('to')!) : Infinity;
  const whole = (v: number, max: number) => Number.isInteger(v) && v >= 1 && v <= max;
  if (
    (status !== 'open' && status !== 'reviewed') ||
    !whole(pageNo, 100_000) ||
    !whole(pageSize, HELD_ENERGY_PAGE_SIZE_MAX) ||
    Number.isNaN(from) ||
    Number.isNaN(to) ||
    from >= to
  ) {
    return fail(400, 'bad query');
  }
  const all = (isFixtureMode() ? [] : store)
    .map(view)
    .filter(
      (x) =>
        x.status === status &&
        (!q.get('siteId') || x.siteId === q.get('siteId')) &&
        (!q.get('deviceId') || x.deviceId === q.get('deviceId')) &&
        Date.parse(by(x)) >= from &&
        Date.parse(by(x)) < to,
    )
    .sort((a, b) => by(b).localeCompare(by(a)));
  const body: HeldEnergyPage = {
    items: all.slice((pageNo - 1) * pageSize, pageNo * pageSize),
    total: all.length,
    page: pageNo,
    pageSize,
  };
  return json(body);
}

function decide(s: Stored, body: EnergyReviewRequest): Response {
  s.review = {
    id: String(store.filter((x) => x.review).length + 1),
    decision: body.decision,
    wrongReading: body.wrongReading ?? null,
    note: body.note,
    reviewedBy: mockUser().username,
    reviewedAt: new Date().toISOString(),
  };
  return json(view(s));
}

export const energyGuardHandler: MockHandler = ({ path, method, body, url }) => {
  if (!path.startsWith('/energy-guard/')) return undefined;
  if (method === 'GET' && path === '/energy-guard/held') {
    return page(url, url.searchParams.get('status') || 'open', (x) => x.current.time);
  }
  if (method === 'GET' && path === '/energy-guard/reviews') {
    return page(url, 'reviewed', (x) => x.review!.reviewedAt);
  }
  const m = /^\/energy-guard\/held\/([^/]+?)(\/review)?$/.exec(path);
  if (!m || method !== (m[2] ? 'POST' : 'GET')) return undefined;
  // the role first, as the API guard does
  if (m[2] && !hasPermission(mockUser().role, 'energy.review')) return fail(403, 'Forbidden');
  const parsed = m[2] ? EnergyReviewRequestSchema.safeParse(body) : null;
  if (parsed && !parsed.success) return fail(400, parsed.error.message);
  const id = decodeURIComponent(m[1]!);
  if (!HELD_ENERGY_ID_RE.test(id)) return fail(400, 'id is not a held reading id');
  const found = store.find((x) => x.item.id === id);
  if (!found) return fail(404, NOT_HELD);
  if (!parsed) return json(detail(found));
  if (found.review) {
    const review = view(found).review!;
    return fail(
      409,
      `Already reviewed by ${review.reviewedBy} (${review.decision}) at ${review.reviewedAt}.`,
      { review },
    );
  }
  return decide(found, parsed.data);
};
