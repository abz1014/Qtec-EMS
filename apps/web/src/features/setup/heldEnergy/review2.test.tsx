import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_CALENDAR_RULE,
  siteMidnight,
  type GadgetDoc,
  type HeldEnergy,
  type HeldEnergyDetail,
} from '@qtech-ems/contracts';
import { AuthProvider } from '@/app/auth';
import { GadgetHeldNote } from '@/features/dashboards/v2/frame/heldNote';
import { resetMockEnergyGuard } from '@/shared/api/mock/handlers/energyGuard';
import { HeldEnergyNote } from '@/shared/energyReview';
import { backend, wrap, type Override } from '../testBackend';
import { HeldEnergyEntry } from '../v2/HeldEnergyEntry';
import { HeldEnergyPage } from './HeldEnergyPage';
import { wrongLooking } from './wrongLooking';

beforeEach(() => {
  localStorage.clear();
  resetMockEnergyGuard();
});
afterEach(() => vi.unstubAllGlobals());

const HOUR = 3_600_000;
const MIN = 60_000;
// Thursday 10 Dec 2026, 12:00 in the site's time.
const NOW = siteMidnight(2026, 11, 10) + 12 * HOUR;
const iso = (t: number) => new Date(t).toISOString();
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

let serial = 0;
function item(end: number, over: Partial<HeldEnergy> = {}): HeldEnergy {
  serial += 1;
  return {
    id: `1.${serial}.${serial + 1}`,
    status: 'open',
    siteId: 'site1',
    siteName: 'Demo Plant',
    deviceId: 'mtr-1',
    deviceName: `M${serial}`,
    deviceEnabled: true,
    retiredAt: null,
    tagKey: 'e_act_del',
    unit: 'kWh',
    previous: { time: iso(end - MIN), value: 1 },
    current: { time: iso(end), value: 101 },
    jump: 100,
    jumpUnit: 'kWh',
    allowed: 125,
    limit: 5000,
    limitUnit: 'kW',
    tolerance: 1.5,
    limitSource: 'entered',
    heldAt: null,
    review: null,
    ...over,
  };
}

/** The readings of a jump from `values[at]` to `values[at + 1]`. */
const readings = (values: number[], at: number, rejected: number[] = []) =>
  values.map((value, i) => ({
    time: iso(NOW + i * MIN),
    value,
    unit: 'Wh',
    role: i === at ? 'previous' : i === at + 1 ? 'current' : null,
    rejected: rejected.includes(i),
  })) as HeldEnergyDetail['readings'];

// [name, counter values, index of the earlier reading of the jump, rejected, marked value or null]
const CASES: [string, number[], number, number[], number | null][] = [
  ['two zeros', [4_900_000, 5_000_000, 0, 0, 5_000_010, 5_000_020], 3, [], 0],
  ['spike, spike later', [1000, 900_000, 900_010, 3000, 950_000, 5000], 3, [], null],
  ['starts with a spike', [900_000, 3000, 950_000, 5000], 1, [], null],
  ['nothing before the jump', [0, 5_000_000, 5_000_010], 0, [], null],
  ['replaced counter', [900_000_000, 0, 400_000, 401_000], 1, [], null],
  ['original, first jump', [1000, 900_000, 3000, 700_000, 5000], 0, [], 900_000],
  ['original, second jump', [1000, 900_000, 3000, 700_000, 5000], 2, [], 700_000],
  ['original, 900,000 rejected', [1000, 900_000, 3000, 700_000, 5000], 2, [1], 700_000],
  ['100, 0, 110', [100, 0, 110], 1, [], 0],
  ['100, 0, 110 with history', [80, 90, 100, 0, 110, 120], 3, [], 0],
  ['one spike', [1000, 900_000, 1010], 0, [], 900_000],
  ['three spikes, first', [1000, 900_000, 1010, 800_000, 1020, 950_000, 1030], 0, [], 900_000],
  ['three spikes, second', [1000, 900_000, 1010, 800_000, 1020, 950_000, 1030], 2, [], 800_000],
  ['three spikes, third', [1000, 900_000, 1010, 800_000, 1020, 950_000, 1030], 4, [], null],
  ['plain step', [2000, 500_000, 501_000], 0, [], null],
];

describe('the mark on the listed cases', () => {
  it.each(CASES)('%s', (_name, values, at, rejected, want) => {
    const i = wrongLooking(readings(values, at, rejected));
    expect(i === null ? null : values[i]).toBe(want);
  });
});

const COUNTER = 'Counter readings around the jump';
const detail =
  (values: number[], at: number): Override =>
  (method, path) => {
    if (method !== 'GET' || !path.startsWith('/energy-guard/held/')) return undefined;
    const r = readings(values, at);
    const pick = (i: number) => ({ time: r[i]!.time, value: r[i]!.value });
    return json({
      ...item(NOW, { unit: 'Wh', previous: pick(at), current: pick(at + 1) }),
      readings: r,
    });
  };

function at(path: string, qc: ReturnType<typeof backend>['qc'], ui = <HeldEnergyPage />) {
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        <AuthProvider>{ui}</AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
async function openDetail(override?: Override, role: 'engineer' | 'viewer' = 'engineer') {
  const { qc } = backend(role, override);
  at('/setup/held-energy?id=1.1.2', qc);
  return screen.findByRole('table', { name: COUNTER });
}
const UNCLEAR =
  'It is not clear which reading is wrong. The wrong one does not fit the readings before and after it. If you are not sure, leave it waiting.';
const STAYED =
  'The counter stayed at the new level after the jump. This can be real energy or a changed meter. Rejecting one reading will not remove it. If you are not sure, leave it waiting.';

describe('what the detail says about the readings', () => {
  it('says only that the counter stayed up, not that it is unclear', async () => {
    await openDetail(detail([2000, 500_000, 501_000], 0));
    expect(screen.queryByText(UNCLEAR)).toBeNull();
    expect(screen.getByText(STAYED)).toBeInTheDocument();
  });
  it('does not say it stayed up when it came down', async () => {
    await openDetail(detail([900_000, 3000, 950_000, 5000], 1));
    expect(screen.getByText(UNCLEAR)).toBeInTheDocument();
    expect(screen.queryByText(STAYED)).toBeNull();
  });
  it('marks the dip with its words and a red row', async () => {
    const table = await openDetail(detail([100, 0, 110], 1));
    const row = within(table).getByText('Before the jump. The counter dropped here');
    expect(row.closest('tr')).toHaveClass('hr-odd');
    expect(within(table).getByText('After the jump')).toBeInTheDocument();
    expect(screen.queryByText(UNCLEAR)).toBeNull();
  });
  it('tells an entered Max kW from the default one', async () => {
    await openDetail(detail([1, 101], 0));
    expect(
      screen.getByText(/entered for this meter\. The check allows 1\.5 times this\./),
    ).toBeInTheDocument();
  });
  it('shows up to 10 readings on each side with the mock', async () => {
    const { qc } = backend('engineer');
    at('/setup/held-energy', qc);
    const list = await screen.findByRole('table', { name: /waiting for review/ });
    fireEvent.click(within(list).getAllByRole('button', { name: /^Review Compressor/ })[0]!);
    const table = await screen.findByRole('table', { name: COUNTER });
    expect(within(table).getAllByRole('row')).toHaveLength(23);
  });
});

describe('words and focus', () => {
  it('uses the agreed words', async () => {
    const { qc } = backend('engineer');
    at('/setup/held-energy', qc, <HeldEnergyEntry />);
    const list = await screen.findByRole('table', { name: /waiting for review/ });
    expect(screen.getByRole('navigation', { name: 'Breadcrumb' })).toHaveTextContent(
      'Held energy readings',
    );
    expect(screen.getByRole('button', { name: 'Decided' })).toBeInTheDocument();
    expect(within(list).getByRole('columnheader', { name: 'Most possible' })).toBeInTheDocument();
    expect(within(list).getAllByRole('row')[1]).not.toHaveTextContent('At most');
    fireEvent.click(within(list).getAllByRole('button', { name: /^Review / })[0]!);
    expect(await screen.findByLabelText('Why? (required)')).toBeInTheDocument();
    expect(screen.getByText('The energy is added to the totals.')).toBeInTheDocument();
    expect(
      screen.getByText('The wrong reading is ignored. You choose which one.'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('A decision is final. It cannot be changed or undone.'),
    ).toBeInTheDocument();
  });
  it('tells a viewer who can decide', async () => {
    await openDetail(detail([1, 101], 0), 'viewer');
    expect(screen.getByText('Only engineers and administrators can decide.')).toBeInTheDocument();
  });

  const decide = async (override?: Override) => {
    const { qc } = backend('engineer', override);
    at('/setup/held-energy', qc);
    const list = await screen.findByRole('table', { name: /waiting for review/ });
    fireEvent.click(within(list).getAllByRole('button', { name: /^Review Compressor/ })[0]!);
    fireEvent.click(await screen.findByRole('radio', { name: /^Accept/ }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'ok' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save decision' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, accept' }));
  };
  const failing =
    (status: number, message: string): Override =>
    (method) =>
      method === 'POST' ? json({ message }, status) : undefined;

  it('moves to the green message, then to the heading on the way back', async () => {
    await decide();
    const saved = await screen.findByRole('status');
    await waitFor(() => expect(saved).toHaveFocus());
    fireEvent.click(screen.getByRole('button', { name: 'Back to the list' }));
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus());
  });
  it('moves to the red message after a failed save', async () => {
    await decide(failing(503, 'Database unavailable'));
    const alert = await screen.findByRole('alert');
    await waitFor(() => expect(alert).toHaveFocus());
    expect(alert).toHaveTextContent('The database did not answer. Your decision may or may not');
  });
  it('says what an unexplained server error means', async () => {
    await decide(failing(500, 'Internal server error'));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Something went wrong. Your decision may have been saved. Reload this reading to check.',
    );
  });
  it('says "go back to the list" where that is the button', async () => {
    await decide(
      failing(
        404,
        'This reading is no longer waiting for review. It may have changed; reload the list.',
      ),
    );
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('go back to the list.');
    expect(within(alert).getByRole('button', { name: 'Back to the list' })).toBeInTheDocument();
  });
});

/* ---------- the notes ---------- */

const cut = { rules: [DEFAULT_CALENDAR_RULE], timeZone: 'Asia/Karachi' };
const gadget = (type: GadgetDoc['type'], extra: Partial<GadgetDoc> = {}) =>
  ({ id: 'g1', type, title: 'T', sources: [], ...extra }) as unknown as GadgetDoc;
const lists = (items: HeldEnergy[], reviews: HeldEnergy[] = []): Override => {
  return (_m, path, _b, _h, url) => {
    if (path !== '/energy-guard/held' && path !== '/energy-guard/reviews') return undefined;
    const all = path.endsWith('reviews') ? reviews : items;
    const size = Number(url.searchParams.get('pageSize') ?? 50);
    const page = Number(url.searchParams.get('page') ?? 1);
    return json({
      items: all.slice((page - 1) * size, page * size),
      total: all.length,
      page,
      pageSize: size,
    });
  };
};
const note = () => screen.queryByTestId('held-note');
async function card(
  g: GadgetDoc,
  override: Override,
  extra: { maximized?: boolean; main?: string[] } = {},
) {
  const { qc } = backend('engineer', override);
  wrap(
    qc,
    <GadgetHeldNote
      g={g}
      period={g.type === 'period_compare' ? 'week_over_week' : 'today'}
      cut={cut}
      now={NOW}
      sources={{ deviceIds: extra.main ?? null, groups: null }}
      {...(extra.maximized ? { maximized: true } : {})}
    />,
  );
  await new Promise((r) => setTimeout(r, 50));
  await waitFor(() => expect(qc.isFetching()).toBe(0));
}
const late = (end: number) =>
  item(end, {
    status: 'reviewed',
    review: {
      id: `r${end}`,
      decision: 'accept',
      wrongReading: null,
      reviewedBy: 'sara',
      reviewedAt: iso(end),
      note: 'x',
      totals: { status: 'late', expectedBy: null },
      heldAgainId: null,
      heldAgainOpen: false,
    },
  });

describe('the short note on a card', () => {
  const two = [item(NOW - HOUR), item(NOW - 2 * HOUR)];
  it('counts, without names or the recount', async () => {
    await card(gadget('ranking'), lists(two, [late(NOW - HOUR)]));
    expect(note()!.textContent).toBe('2 held readings are not counted. Review');
  });
  it('speaks of decisions when only those are left', async () => {
    await card(gadget('ranking'), lists([], [late(NOW - HOUR)]));
    expect(note()!.textContent).toBe('1 decision is not in the totals yet. Review');
  });
  it('gives names and the recount in the maximised card', async () => {
    await card(gadget('ranking'), lists(two, [late(NOW - HOUR)]), { maximized: true });
    expect(note()).toHaveTextContent('need review');
    expect(note()).toHaveTextContent('The recount is taking longer than expected.');
  });
  it('says a meter below the main meter may be missing in area figures', async () => {
    const below = item(NOW - HOUR, { deviceId: 'sub', deviceName: 'Sub' });
    await card(gadget('ranking'), lists([below]), { maximized: true, main: ['mtr-1'] });
    expect(note()).toHaveTextContent(
      '1 reading needs review on a meter below the main meter (Sub). It may be missing in area figures.',
    );
    expect(note()).not.toHaveTextContent('not counted');
  });
  it('says when there are more than 1,000', async () => {
    const many: Override = (_m, path) =>
      path === '/energy-guard/held'
        ? json({ items: [], total: 5000, page: 1, pageSize: 200 })
        : undefined;
    await card(gadget('ranking'), many);
    expect(note()).toHaveTextContent(
      'More than 1,000 held readings are waiting. This total may be too low. Check Max kW of the meters.',
    );
  });
  it('is not on the peak heat map, which shows kW', async () => {
    await card(gadget('heatmap', { options: { view: 'peak' } }), lists(two));
    expect(note()).toBeNull();
  });
  it('starts at the previous production day for Site Now, which compares with it', async () => {
    await card(gadget('kpi'), lists([item(NOW - 24 * HOUR)]));
    expect(note()).toHaveTextContent('1 held reading is not counted.');
  });
  it('reads kvarh for a comparison of reactive energy', async () => {
    const kvarh = item(NOW - HOUR, { tagKey: 'e_react_del', jumpUnit: 'kvarh' });
    await card(gadget('period_compare', { options: { quantity: 'kvarh' } }), lists([kvarh]));
    expect(note()).toHaveTextContent('1 held reading is not counted.');
  });
  it('finds a late decision on the second page of the decisions', async () => {
    const done = Array.from({ length: 200 }, (_, i) => {
      const d = late(NOW - (i + 2) * MIN);
      return {
        ...d,
        review: { ...d.review!, totals: { status: 'updated' as const, expectedBy: null } },
      };
    });
    const { qc } = backend('engineer', lists([], [...done, late(NOW - 40 * 24 * HOUR)]));
    wrap(qc, <HeldEnergyNote />);
    expect(await screen.findByTestId('held-note')).toHaveTextContent(
      '1 decision is not in the totals yet',
    );
  });
});
