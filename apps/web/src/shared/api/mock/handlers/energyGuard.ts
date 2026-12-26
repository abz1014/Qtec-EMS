import {
  EnergyReviewRequestSchema,
  HELD_ENERGY_ID_RE,
  HELD_ENERGY_PAGE_SIZE,
  HELD_ENERGY_PAGE_SIZE_MAX,
  hasPermission,
  type EnergyReview,
  type EnergyReviewRequest,
  type EnergyReviewResult,
  type HeldEnergy,
  type HeldEnergyDetail,
  type HeldEnergyPage,
} from '@qtech-ems/contracts';
import { isFixtureMode } from '../fixtureMode';
import { mockUser } from './auth';
import { json, type MockHandler } from './types';

/**
 * Mock of the review of held energy readings (MK-3), with the rules, nulls and error texts of the API. The mock's
 * energy totals do not change. The samples cover what a screen must handle:
 *
 *   Main Incomer     open, entered limit. The FIRST decision on it answers 503 (the figures are being updated).
 *   Compressor Room  open, derived limit, a gap of 6 hours.
 *   Old Compressor   open, 5000 kW default, reactive energy (kvarh), a retired meter.
 *   HVAC Plant       open: the stretch left after the rejection below was held again (`heldAgainId`).
 *   Packing Line     two open jumps in a row, counter in Wh and jump in kWh: rejecting the reading they share
 *                    closes both.
 *   reviewed         a rejection (updated, held again), an accept that is held again, an accept whose recount is
 *                    late, a stored meter replacement from a record without limit source and hold time.
 *
 * Nothing is held in fixture mode, whose screens are compared with the reference shots.
 */
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const RECOUNT_MS = 15 * MINUTE;

interface Stored {
  item: Omit<HeldEnergy, 'status' | 'review'>;
  review: Omit<EnergyReview, 'totals' | 'heldAgainOpen'> | null;
  /** The jump next to this one, whose rejected reading closed it. */
  closedBy?: Stored;
  /** The recount never finishes: shows as pending, then late. */
  stuck?: boolean;
  /** The next decision answers 503 once. */
  busy?: boolean;
}

interface Sample {
  tag: number;
  device: [id: string, name: string];
  /** Minutes before now of the later reading, and between the two readings. */
  ago: number;
  span?: number;
  previous?: number;
  jump: number;
  limit: number;
  source: 'entered' | 'derived' | 'default';
  reactive?: boolean;
  /** The counter is in Wh while the jump is in kWh. */
  wh?: boolean;
  retired?: boolean;
}

function held(s: Sample): Stored {
  const cur = Math.floor(Date.now() / MINUTE) * MINUTE - s.ago * MINUTE;
  const span = s.span ?? 1;
  const prev = cur - span * MINUTE;
  const first = s.previous ?? 120_000;
  return {
    item: {
      id: `${s.tag}.${prev * 1000}.${cur * 1000}`,
      siteId: 'site1',
      siteName: 'Demo Plant',
      deviceId: s.device[0],
      deviceName: s.device[1],
      deviceEnabled: !s.retired,
      retiredAt: s.retired ? new Date(cur + HOUR).toISOString() : null,
      tagKey: s.reactive ? 'e_react_del' : 'e_act_del',
      unit: s.reactive ? 'kvarh' : s.wh ? 'Wh' : 'kWh',
      previous: { time: new Date(prev).toISOString(), value: first },
      current: { time: new Date(cur).toISOString(), value: first + s.jump * (s.wh ? 1000 : 1) },
      jump: s.jump,
      jumpUnit: s.reactive ? 'kvarh' : 'kWh',
      limit: s.limit,
      limitUnit: s.reactive ? 'kvar' : 'kW',
      tolerance: 1.5,
      allowed: (s.limit * 1.5 * span) / 60,
      limitSource: s.source,
      heldAt: new Date(cur + 5 * MINUTE).toISOString(),
      // filled by the review
    },
    review: null,
  };
}

function reviewed(
  s: Stored,
  n: number,
  decision: EnergyReview['decision'],
  note: string,
  heldAgainId: string | null = null,
): Stored {
  s.review = {
    id: String(n),
    decision,
    wrongReading: decision === 'reject' ? 'current' : null,
    reviewedBy: 'Mock engineer',
    reviewedAt: new Date(Date.parse(s.item.current.time) + HOUR).toISOString(),
    note,
    heldAgainId,
  };
  return s;
}

function seed(): Stored[] {
  const hvac: [string, string] = ['mtr-12', 'HVAC Plant'];
  const comp: [string, string] = ['mtr-11', 'Compressor Room'];
  // the stretch between the good readings, left after the rejected spike of `rejected`
  const again = held({
    tag: 4,
    device: hvac,
    ago: 599,
    span: 2,
    jump: 800,
    limit: 5000,
    source: 'default',
  });
  const spike = held({
    tag: 4,
    device: hvac,
    ago: 600,
    jump: 9000,
    limit: 5000,
    source: 'default',
  });
  const late = held({ tag: 2, device: comp, ago: 720, jump: 40, limit: 554, source: 'derived' });
  late.stuck = true;
  const open = held({
    tag: 2,
    device: comp,
    ago: 240,
    span: 360,
    jump: 9000,
    limit: 554,
    source: 'derived',
  });
  const line: [string, string] = ['mtr-13', 'Packing Line'];
  const inWh = { tag: 5, device: line, limit: 5000, source: 'default', wh: true } as const;
  const replaced = reviewed(
    held({
      tag: 1,
      device: ['mtr-10', 'Main Incomer'],
      ago: 2880,
      jump: 50_000,
      limit: 2000,
      source: 'entered',
    }),
    3,
    'meter_replaced',
    'Meter was changed',
  );
  replaced.item.limitSource = null;
  replaced.item.heldAt = null;
  return [
    {
      ...held({
        tag: 1,
        device: ['mtr-10', 'Main Incomer'],
        ago: 90,
        jump: 900,
        limit: 2000,
        source: 'entered',
      }),
      busy: true,
    },
    open,
    held({
      tag: 3,
      device: ['mtr-9', 'Old Compressor'],
      ago: 1500,
      jump: 700,
      limit: 5000,
      source: 'default',
      reactive: true,
      retired: true,
    }),
    again,
    reviewed(spike, 1, 'reject', 'Spike on the meter', again.item.id),
    reviewed(late, 2, 'accept', 'Large motor test'),
    reviewed(
      held({ tag: 2, device: comp, ago: 420, jump: 300, limit: 554, source: 'derived' }),
      4,
      'accept',
      'Checked on site',
      open.item.id,
    ),
    replaced,
    held({ ...inWh, ago: 31, previous: 2000, jump: 498 }),
    held({ ...inWh, ago: 30, previous: 500_000, jump: 400 }),
  ];
}

let store: Stored[] = seed();

/** Test helper: back to the samples. */
export function resetMockEnergyGuard(): void {
  store = seed();
}

function view({ item, review, stuck }: Stored): HeldEnergy {
  if (!review) return { ...item, status: 'open', review: null };
  const by = Date.parse(review.reviewedAt) + RECOUNT_MS;
  const waiting = review.decision !== 'meter_replaced' && (stuck || Date.now() <= by);
  const out = review.decision === 'accept' && review.heldAgainId !== null;
  const status =
    review.decision === 'meter_replaced'
      ? 'unchanged'
      : waiting
        ? Date.now() > by
          ? 'late'
          : 'pending'
        : out
          ? 'held_again'
          : 'updated';
  return {
    ...item,
    status: 'reviewed',
    review: {
      ...review,
      totals: { status, expectedBy: waiting ? new Date(by).toISOString() : null },
      heldAgainOpen: store.some(
        (x) => x.item.id === review.heldAgainId && !x.review && !x.closedBy,
      ),
    },
  };
}

function detail(s: Stored): HeldEnergyDetail {
  const item = view(s);
  const step = (from: { time: string; value: number }, k: number) => ({
    time: new Date(Date.parse(from.time) + k * MINUTE).toISOString(),
    value: from.value + k * 10,
    unit: item.unit,
    role: null,
    rejected: false,
  });
  const wrong = item.review?.wrongReading;
  return {
    ...item,
    readings: [
      // up to 10 good readings on each side, as the API gives
      ...Array.from({ length: 10 }, (_, k) => step(item.previous, k - 10)),
      { ...item.previous, unit: item.unit, role: 'previous', rejected: wrong === 'previous' },
      { ...item.current, unit: item.unit, role: 'current', rejected: wrong === 'current' },
      ...Array.from({ length: 10 }, (_, k) => step(item.current, k + 1)),
    ],
  };
}

const fail = (status: number, message: string, details?: unknown) =>
  json({ statusCode: status, error: 'Error', message, details }, status);
const NOT_HELD =
  'This reading is no longer waiting for review. It may have changed; reload the list.';
const ALREADY = {
  accept: 'Already accepted by',
  reject: 'Already rejected by',
  meter_replaced: 'Already recorded as a meter replacement by',
} as const;

/** 409 for a jump that is already decided, itself or through the jump next to it; else undefined. */
function decided(s: Stored): Response | undefined {
  const by = s.review ? s : s.closedBy;
  if (!by) return undefined;
  const review = view(by).review!;
  const why = s.review ? ALREADY[review.decision] : 'One of its two readings was rejected by';
  return fail(409, `${why} ${review.reviewedBy}.`, { review, reviewedId: by.item.id });
}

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
    return fail(400, 'Check the filter: status, page, pageSize, from and to.');
  }
  const all = (isFixtureMode() ? [] : store)
    .filter((x) => !x.closedBy)
    .map(view)
    .filter(
      (x) =>
        x.status === status &&
        (!q.get('siteId') || x.siteId === q.get('siteId')) &&
        (!q.get('deviceId') || x.deviceId === q.get('deviceId')) &&
        (!q.get('deviceIds') || q.get('deviceIds')!.split(',').includes(x.deviceId)) &&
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
  if (s.busy) {
    s.busy = false;
    return fail(
      503,
      'The energy figures are being updated. Nothing was saved; try again in a minute.',
    );
  }
  if (body.previousValue !== s.item.previous.value || body.currentValue !== s.item.current.value) {
    return fail(
      409,
      'The counter readings have changed since you opened this. Nothing was saved; reload the list.',
    );
  }
  const wrong = body.wrongReading ? s.item[body.wrongReading].time : null;
  const closed = store.filter(
    (x) =>
      wrong !== null &&
      x !== s &&
      !x.review &&
      !x.closedBy &&
      x.item.deviceId === s.item.deviceId &&
      x.item.tagKey === s.item.tagKey &&
      (x.item.previous.time === wrong || x.item.current.time === wrong),
  );
  closed.forEach((x) => (x.closedBy = s));
  s.review = {
    id: String(store.filter((x) => x.review).length + 1),
    decision: body.decision,
    wrongReading: body.wrongReading ?? null,
    note: body.note,
    reviewedBy: mockUser().displayName || mockUser().username,
    reviewedAt: new Date().toISOString(),
    heldAgainId: null,
  };
  const result: EnergyReviewResult = { ...view(s), alsoClosed: closed.map((x) => x.item.id) };
  return json(result);
}

const PLAIN: Record<string, string> = {
  decision: 'Choose accept or reject.',
  wrongReading:
    'For reject, say which reading was wrong: previous or current. Do not send it with accept.',
  note: 'Write a note of 1 to 500 characters.',
  previousValue: 'Send the two counter values you were shown, as numbers.',
  currentValue: 'Send the two counter values you were shown, as numbers.',
  other: 'Send only decision, wrongReading, note, previousValue and currentValue.',
};

/** The note lines of a report (API `held-report-note.ts`), over the mock's kWh items of these meters. */
function reportNotes(url: URL): Response {
  const q = url.searchParams;
  const ids = (q.get('deviceIds') ?? '').split(',');
  const from = Date.parse(q.get('from') ?? '');
  const to = Date.parse(q.get('to') ?? '');
  const items = (isFixtureMode() ? [] : store)
    .filter((x) => !x.closedBy)
    .map(view)
    .filter(
      (x) =>
        x.tagKey === 'e_act_del' &&
        ids.includes(x.deviceId) &&
        Date.parse(x.current.time) > from &&
        Date.parse(x.previous.time) < to,
    );
  const open = items.filter((x) => x.status === 'open');
  const waiting = items.filter((x) =>
    ['pending', 'late'].includes(x.review?.totals.status ?? ''),
  ).length;
  const names = [...new Set(open.map((x) => x.deviceName))].sort().join(', ');
  const notes: string[] = [];
  if (open.length === 1)
    notes.push(
      `1 reading was held for review when this report was made (${names}). It is not counted.`,
    );
  if (open.length > 1)
    notes.push(
      `${open.length} readings were held for review when this report was made (${names}). They are not counted.`,
    );
  if (waiting === 1)
    notes.push('1 decision on a held reading was not in the totals yet when this report was made.');
  if (waiting > 1)
    notes.push(
      `${waiting} decisions on held readings were not in the totals yet when this report was made.`,
    );
  return json({ notes });
}

export const energyGuardHandler: MockHandler = ({ path, method, body, url }) => {
  if (!path.startsWith('/energy-guard/')) return undefined;
  if (method === 'GET' && path === '/energy-guard/held') {
    return page(url, url.searchParams.get('status') || 'open', (x) => x.current.time);
  }
  if (method === 'GET' && path === '/energy-guard/report-notes') return reportNotes(url);
  if (method === 'GET' && path === '/energy-guard/reviews') {
    return page(url, 'reviewed', (x) => x.review!.reviewedAt);
  }
  const m = /^\/energy-guard\/held\/([^/]+?)(\/review)?$/.exec(path);
  if (!m || method !== (m[2] ? 'POST' : 'GET')) return undefined;
  // the role first, as the API guard does
  if (m[2] && !hasPermission(mockUser().role, 'energy.review')) {
    return fail(403, 'Insufficient role');
  }
  if ((body as { decision?: unknown } | undefined)?.decision === 'meter_replaced') {
    return fail(
      400,
      'Meter replacement cannot be recorded here yet. Nothing was saved; the reading stays held.',
    );
  }
  const parsed = m[2] ? EnergyReviewRequestSchema.safeParse(body) : null;
  if (parsed && !parsed.success) {
    const sentences = parsed.error.issues.map((i) => PLAIN[String(i.path[0])] ?? PLAIN.other);
    return fail(400, [...new Set(sentences)].join(' '));
  }
  const id = decodeURIComponent(m[1]!);
  if (!HELD_ENERGY_ID_RE.test(id)) return fail(400, 'This is not the id of a held reading.');
  const found = store.find((x) => x.item.id === id);
  if (!found) return fail(404, NOT_HELD);
  // a reviewed jump stays readable; one closed by its neighbour has nothing of its own to show
  if (!parsed) return found.closedBy ? decided(found)! : json(detail(found));
  return decided(found) ?? decide(found, parsed.data);
};
