import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_CALENDAR_RULE,
  siteMidnight,
  type EnergyReview,
  type GadgetDoc,
  type HeldEnergy,
} from '@qtech-ems/contracts';
import { GadgetHeldNote } from '@/features/dashboards/v2/frame/heldNote';
import { AuthProvider } from '@/app/auth';
import { resetMockEnergyGuard } from '@/shared/api/mock/handlers/energyGuard';
import { HeldEnergyNote } from '@/shared/energyReview';
import { SetupHome } from '../v2/SetupHome/SetupHome';
import { backend, wrap, type Override } from '../testBackend';
import { HeldEnergyPage } from './HeldEnergyPage';

beforeEach(() => {
  localStorage.clear();
  resetMockEnergyGuard();
});
afterEach(() => vi.unstubAllGlobals());

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MIN = 60_000;
// Thursday 10 Dec 2026, 12:00 in the site's time.
const NOW = siteMidnight(2026, 11, 10) + 12 * HOUR;
const iso = (t: number) => new Date(t).toISOString();
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

let serial = 0;
/** A held jump whose later reading is at `end`. */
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
    allowed: 1,
    limit: 5,
    limitUnit: 'kW',
    tolerance: 1.5,
    limitSource: 'entered',
    heldAt: null,
    review: null,
    ...over,
  };
}

const review = (at: number, status: EnergyReview['totals']['status']): EnergyReview => ({
  id: `r${at}`,
  decision: 'accept',
  wrongReading: null,
  reviewedBy: 'sara',
  reviewedAt: iso(at),
  note: 'x',
  totals: { status, expectedBy: null },
  heldAgainId: null,
  heldAgainOpen: false,
});

/** The held and review lists, paged like the API; `asked` records what was requested. */
function feed(open: (i: number) => HeldEnergy, total: number, reviews: HeldEnergy[] = []) {
  const asked: URL[] = [];
  const override: Override = (_m, path, _b, _h, url) => {
    if (path !== '/energy-guard/held' && path !== '/energy-guard/reviews') return undefined;
    asked.push(url);
    const size = Number(url.searchParams.get('pageSize') ?? 50);
    const page = Number(url.searchParams.get('page') ?? 1);
    const from = url.searchParams.get('from');
    const isLog = path.endsWith('reviews') || url.searchParams.get('status') === 'reviewed';
    if (isLog) {
      const rows = reviews.filter(
        (r) => !from || Date.parse(r.review!.reviewedAt) >= Date.parse(from),
      );
      return json({ items: rows, total: rows.length, page, pageSize: size });
    }
    const first = (page - 1) * size;
    const items = Array.from({ length: Math.max(0, Math.min(size, total - first)) }, (_, i) =>
      open(first + i),
    );
    return json({ items, total, page, pageSize: size });
  };
  return { asked, override };
}
const list = (items: HeldEnergy[], reviews: HeldEnergy[] = []) =>
  feed((i) => items[i]!, items.length, reviews);
const open = (asked: URL[]) => asked.filter((u) => u.searchParams.get('status') === 'open');
const settled = async (qc: { isFetching: () => number }) => {
  await new Promise((r) => setTimeout(r, 50));
  await waitFor(() => expect(qc.isFetching()).toBe(0), { timeout: 4000 });
};

/* ---------- the reading that looks wrong ---------- */

/** The detail of a jump between readings `at` and `at + 1` of these counter values. */
function detail(values: number[], at: number, rejected: number[] = []): Override {
  return (method, path) => {
    if (method !== 'GET' || !path.startsWith('/energy-guard/held/')) return undefined;
    const readings = values.map((value, i) => ({
      time: iso(NOW + i * MIN),
      value,
      unit: 'Wh',
      role: i === at ? 'previous' : i === at + 1 ? 'current' : null,
      rejected: rejected.includes(i),
    }));
    const pick = (i: number) => ({ time: readings[i]!.time, value: readings[i]!.value });
    return json({
      ...item(NOW, { unit: 'Wh', previous: pick(at), current: pick(at + 1) }),
      readings,
    });
  };
}
async function marked(values: number[], at: number, rejected: number[] = []) {
  const { qc } = backend('engineer', detail(values, at, rejected));
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/setup/held-energy?id=1.1.2']}>
        <AuthProvider>
          <HeldEnergyPage />
        </AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const table = await screen.findByRole('table', { name: 'Counter readings around the jump' });
  return within(table)
    .queryAllByRole('row')
    .filter((r) => r.classList.contains('hr-odd'))
    .map((r) => within(r).getAllByRole('cell')[1]!.textContent);
}
const COMPARE = /^It is not clear which reading is wrong/;
const SPIKES = [1000, 900_000, 3000, 700_000, 5000];

describe('the reading marked as wrong-looking', () => {
  it('is the second spike, not the good reading between two spikes', async () => {
    expect(await marked(SPIKES, 2)).toEqual(['700,000 Wh']);
  });
  it('is still the second spike after the first was rejected', async () => {
    expect(await marked(SPIKES, 2, [1])).toEqual(['700,000 Wh']);
  });
  it('is the earlier reading when the counter dipped and came back', async () => {
    expect(await marked([80, 90, 100, 0, 110], 3)).toEqual(['0 Wh']);
  });
  it('is neither when a higher second spike follows one not yet rejected', async () => {
    expect(await marked([1000, 900_000, 3000, 950_000, 5000], 2)).toEqual([]);
    expect(screen.getByText(COMPARE)).toBeInTheDocument();
  });
  it('is that higher spike once the first is rejected', async () => {
    expect(await marked([1000, 900_000, 3000, 950_000, 5000], 2, [1])).toEqual(['950,000 Wh']);
    expect(screen.queryByText(COMPARE)).toBeNull();
  });
});

/* ---------- what a note counts ---------- */

const note = () => screen.queryByTestId('held-note');
const gadget = (type: GadgetDoc['type'], extra: Partial<GadgetDoc> = {}) =>
  ({ id: 'g1', type, title: 'T', sources: [], ...extra }) as unknown as GadgetDoc;
const cut = { rules: [DEFAULT_CALENDAR_RULE], timeZone: 'Asia/Karachi' };

async function card(g: GadgetDoc, items: HeldEnergy[], period: 'today' | 'yesterday' | 'last_7d') {
  const f = list(items);
  const { qc } = backend('engineer', f.override);
  const view = wrap(
    qc,
    <GadgetHeldNote
      g={g}
      period={g.type === 'period_compare' ? 'week_over_week' : period}
      cut={cut}
      now={NOW}
      maximized
      sources={{ deviceIds: null, groups: null }}
    />,
  );
  await settled(qc);
  return view;
}

describe('the counters a card uses', () => {
  const kwh = item(NOW - HOUR, { deviceName: 'Active' });
  const kvarh = item(NOW - HOUR, {
    deviceName: 'Reactive',
    tagKey: 'e_react_del',
    jumpUnit: 'kvarh',
    limitUnit: 'kvar',
  });

  it.each(['ranking', 'carbon', 'cost_total', 'energy_balance'] as const)(
    'leaves held kvarh out of the %s card',
    async (type) => {
      await card(gadget(type), [kwh, kvarh], 'last_7d');
      expect(note()).toHaveTextContent('1 reading needs review (Active)');
      expect(note()).not.toHaveTextContent('Reactive');
    },
  );
  it.each(['energy_pf_combo', 'kpi'] as const)('keeps it on the %s card', async (type) => {
    await card(gadget(type), [kwh, kvarh], 'last_7d');
    expect(note()).toHaveTextContent('2 readings need review');
  });
  it('keeps every counter on the meter page', async () => {
    const f = list([kvarh]);
    const { qc } = backend('engineer', f.override);
    wrap(qc, <HeldEnergyNote deviceIds={['mtr-1']} />);
    await settled(qc);
    expect(note()).toHaveTextContent('100 kvarh');
  });
  it('gives a whole-site total the count and names, no sum', async () => {
    await card(gadget('ranking'), [kwh, item(NOW - 2 * HOUR, { deviceName: 'Main' })], 'last_7d');
    expect(note()).toHaveTextContent(
      '2 readings need review (Active, Main). They are not counted.',
    );
    expect(note()).not.toHaveTextContent('kWh');
  });
});

describe('the period of a note', () => {
  // the production day starts at 06:00
  const start = siteMidnight(2026, 11, 10) + 6 * HOUR;
  const at = (name: string, end: number, from = end - MIN) =>
    item(end, { deviceName: name, previous: { time: iso(from), value: 1 } });
  const edge = [at('Five', start + 5000), at('Sharp', start)];

  it('gives a jump ending in the minute of 06:00 to yesterday', async () => {
    await card(gadget('ranking'), [...edge, at('Poll', start + 5000, start)], 'today');
    expect(note()).toBeNull();
  });
  it('and yesterday names it', async () => {
    await card(gadget('ranking'), [...edge, at('Poll', start + 5000, start)], 'yesterday');
    expect(note()).toHaveTextContent('3 readings need review (Five, Sharp, Poll)');
  });
  it('leaves out a jump before 06:00 today (the production day, not midnight)', async () => {
    await card(gadget('ranking'), [at('Night', start - 3 * HOUR)], 'today');
    expect(note()).toBeNull();
  });
  it('leaves out a jump after the end of the period', async () => {
    await card(gadget('ranking'), [at('Later', start + 2 * HOUR)], 'yesterday');
    expect(note()).toBeNull();
  });
  it('covers the period a comparison card compares with', async () => {
    await card(gadget('period_compare'), [at('Last week', NOW - 7 * DAY)], 'today');
    expect(note()).toHaveTextContent('(Last week)');
  });
});

/* ---------- load ---------- */

const MANY = 30_249;
const many = (i: number) =>
  item(NOW - i * MIN, { id: `9.${i}.${i + 1}`, deviceName: `Meter ${i}` });

describe('load with 30,249 held readings', () => {
  it('the Setup tile asks for one row and uses the total', async () => {
    const f = feed(many, MANY);
    const { qc } = backend('engineer', f.override);
    wrap(qc, <SetupHome />);
    expect(await screen.findByText('30249 waiting for review')).toBeInTheDocument();
    expect(f.asked.map((u) => u.searchParams.get('pageSize'))).toEqual(['1']);
  });

  it('a note sends its period start and stops after one page', async () => {
    const f = feed(many, MANY);
    const { qc } = backend('engineer', f.override);
    wrap(qc, <HeldEnergyNote from={NOW - DAY} to={NOW} />);
    await settled(qc);
    expect(open(f.asked)).toHaveLength(1);
    expect(open(f.asked)[0]!.searchParams.get('from')).toBe(iso(NOW - DAY));
    expect(note()).toHaveTextContent('More than 1,000 held readings are waiting');
  });

  it('the Waiting tab reads only the page on screen, oldest first', async () => {
    const f = feed(many, MANY);
    const { qc } = backend('engineer', f.override);
    wrap(qc, <HeldEnergyPage />);
    const table = await screen.findByRole('table', {
      name: 'Readings waiting for review, oldest first',
    });
    expect(within(table).getAllByRole('row')[1]).toHaveTextContent('Meter 30248');
    expect(within(table).getAllByRole('row')).toHaveLength(51);
    expect(f.asked.length).toBeLessThanOrEqual(3);
    expect(screen.getByText('Page 1 of 605')).toBeInTheDocument();
  });

  it('a note reads every page up to 1,000', async () => {
    const f = feed(
      (i) => item(NOW - HOUR, { deviceName: i === 449 ? 'Third page' : 'M', deviceId: 'mtr-1' }),
      450,
    );
    const { qc } = backend('engineer', f.override);
    wrap(qc, <HeldEnergyNote deviceIds={['mtr-1']} />);
    await settled(qc);
    expect(open(f.asked)).toHaveLength(3);
    expect(note()).toHaveTextContent('450 readings need review (M, Third page');
  });

  it('keeps a decision that is still late after a month in the note', async () => {
    const old = item(NOW - 40 * DAY, {
      status: 'reviewed',
      review: review(Date.now() - 30 * DAY, 'late'),
    });
    const { qc } = backend('engineer', list([], [old]).override);
    wrap(qc, <HeldEnergyNote />);
    await settled(qc);
    expect(note()).toHaveTextContent('1 decision is not in the totals yet');
  });
});

/* ---------- the page ---------- */

describe('reviewed and checked', () => {
  const again = (heldAgainOpen: boolean) =>
    item(NOW, {
      status: 'reviewed',
      review: {
        ...review(NOW, 'updated'),
        decision: 'reject',
        wrongReading: 'current',
        heldAgainId: '1.7.8',
        heldAgainOpen,
      },
    });
  const log = async (heldAgainOpen: boolean) => {
    const { qc } = backend('engineer', list([], [again(heldAgainOpen)]).override);
    wrap(qc, <HeldEnergyPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Decided' }));
    return screen.findByRole('table', { name: 'Decided readings, newest decision first' });
  };

  it('says a rejected jump is held again between the good readings', async () => {
    expect(await log(true)).toHaveTextContent(
      'The wrong reading is out. The energy between the good readings is held again.',
    );
  });

  it('offers no link to a held-again reading that is closed', async () => {
    const closed = again(false);
    const override: Override = (m, path, b, h, url) =>
      path.startsWith('/energy-guard/held/')
        ? json({ ...closed, readings: [] })
        : list([], [closed]).override(m, path, b, h, url);
    const { qc } = backend('engineer', override);
    wrap(qc, <HeldEnergyPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Decided' }));
    fireEvent.click(await screen.findByRole('button', { name: /^View / }));
    expect(await screen.findByText('Decision')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open the reading held again' })).toBeNull();
  });

  it('drops "may or may not have been saved" once the check has answered', async () => {
    const { qc } = backend('engineer', (method) =>
      method === 'POST' ? json({ message: 'Database unavailable' }, 503) : undefined,
    );
    wrap(qc, <HeldEnergyPage />);
    const table = await screen.findByRole('table', {
      name: 'Readings waiting for review, oldest first',
    });
    fireEvent.click(within(table).getAllByRole('button', { name: /^Review / })[0]!);
    fireEvent.click(await screen.findByRole('radio', { name: /^Accept/ }));
    fireEvent.change(screen.getByLabelText(/Why\? \(required\)/), { target: { value: 'ok' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save decision' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, accept' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Check whether it was saved' }));
    expect(await screen.findByText(/it was not saved\. You can send it again/)).toBeVisible();
    expect(screen.queryByText(/may or may not have been saved/)).toBeNull();
  });
});

describe('a note at a place with replaced meters', () => {
  const left = NOW - 3 * HOUR;
  const old = (end: number, over: Partial<HeldEnergy> = {}) =>
    item(end, {
      deviceId: 'mtr-old',
      deviceName: 'Compressor (Old)',
      deviceEnabled: false,
      place: { deviceId: 'mtr-1', since: null, until: iso(left) },
      ...over,
    });
  const before = old(NOW - 4 * HOUR);
  // after the old meter left, and the new one before it took over
  const after = old(NOW - HOUR, {
    deviceName: 'Old',
    place: { deviceId: null, since: null, until: iso(left) },
  });
  const bench = item(NOW - 5 * HOUR, {
    deviceName: 'Bench',
    place: { deviceId: null, since: iso(left), until: null },
  });
  const own = item(NOW - 2 * HOUR, {
    deviceName: 'Compressor',
    place: { deviceId: 'mtr-1', since: iso(left), until: null },
  });

  const shown = async (props: Parameters<typeof HeldEnergyNote>[0]) => {
    const rows = [before, after, bench, own];
    const f = feed((i) => rows[i]!, rows.length);
    const { qc } = backend('engineer', f.override);
    wrap(qc, <HeldEnergyNote {...props} />);
    await settled(qc);
  };

  it('takes each meter of the place for its own time only', async () => {
    await shown({ deviceIds: ['mtr-1'] });
    expect(note()).toHaveTextContent(
      '2 readings need review (Compressor (Old), Compressor, 200 kWh)',
    );
  });

  it('takes an old meter asked alone for its time at the place', async () => {
    await shown({ deviceIds: ['mtr-old'] });
    expect(note()).toHaveTextContent('1 reading needs review (Compressor (Old), 100 kWh)');
  });

  it('leaves an old meter out of a period after it left', async () => {
    await shown({ deviceIds: ['mtr-1'], from: left });
    expect(note()).toHaveTextContent('1 reading needs review (Compressor, 100 kWh)');
  });

  it('keeps an old meter in a period that begins before it left', async () => {
    await shown({ deviceIds: ['mtr-1'], from: left - 2 * HOUR, to: NOW });
    expect(note()).toHaveTextContent(
      '2 readings need review (Compressor (Old), Compressor, 200 kWh)',
    );
  });

  it('counts a switched-off old meter of a place below the main meter as below it', async () => {
    await shown({ mainIds: ['mtr-main'], treeIds: ['mtr-main', 'mtr-1'] });
    expect(note()).toHaveTextContent(
      '2 readings need review on meters below the main meter (Compressor (Old), Compressor).',
    );
  });

  it.each([
    ['ends before the change', left, false],
    ['runs over the change', left + HOUR, true],
  ])(
    'names a jump of the new meter that began before it, or not: the period %s',
    async (_p, to, named) => {
      const jump = item(left + 20 * MIN, {
        deviceName: 'Compressor',
        previous: { time: iso(left - 10 * MIN), value: 1 },
        place: { deviceId: 'mtr-1', since: iso(left), until: null },
      });
      const { qc } = backend('engineer', list([jump]).override);
      wrap(qc, <HeldEnergyNote deviceIds={['mtr-1']} from={left - DAY} to={to} />);
      await settled(qc);
      if (named) expect(note()).toHaveTextContent('1 reading needs review (Compressor, 100 kWh)');
      else expect(screen.queryByTestId('held-note')).toBeNull();
    },
  );

  it('leaves the old meter out of a period that begins at the change, for a jump across it', async () => {
    const jump = old(left + 20 * MIN, {
      previous: { time: iso(left - 10 * MIN), value: 1 },
    });
    const { qc } = backend('engineer', list([jump]).override);
    wrap(qc, <HeldEnergyNote deviceIds={['mtr-1']} from={left} to={NOW} />);
    await settled(qc);
    expect(screen.queryByTestId('held-note')).toBeNull();
  });

  it('counts a whole site by the places in the tree', async () => {
    await shown({ mainIds: ['mtr-1'], treeIds: ['mtr-1'] });
    expect(note()).toHaveTextContent(
      '2 readings need review (Compressor (Old), Compressor). They are not counted.',
    );
    expect(note()).not.toHaveTextContent('below');
  });
});

describe('the meter filter at a place with replaced meters', () => {
  const place = { deviceId: 'mtr-1', since: null, until: iso(NOW - 3 * HOUR) };
  const old = { deviceId: 'mtr-old', deviceEnabled: false };
  const atPlace = () => item(NOW - 4 * HOUR, { ...old, deviceName: 'Compressor (PM-07)', place });
  const later = () =>
    item(NOW - HOUR, { ...old, deviceName: 'PM-07', place: { ...place, deviceId: null } });

  it.each([
    ['first', [atPlace, later]],
    ['last', [later, atPlace]],
  ])('keeps the place in the name of an old meter, its place row %s', async (_order, rows) => {
    const { qc } = backend('engineer', list(rows.map((r) => r())).override);
    wrap(qc, <HeldEnergyPage />);
    await settled(qc);
    const filter = screen.getByRole('combobox', { name: 'Meter' });
    await waitFor(() =>
      expect(
        within(filter)
          .getAllByRole('option')
          .map((o) => o.textContent),
      ).toContain('Compressor (PM-07) (retired)'),
    );
  });
});

describe('a reading from outside, or across, the time of a replaced meter', () => {
  const OUTSIDE =
    'This reading is from a time when the meter was not at its place. It is in no total of the place. Accepting it changes no total of the place.';
  const REJECTING =
    'Rejecting it can change the total of the place if it is close to the change of meter.';
  const PART = 'The part from its time at the place is added.';
  const LINE = 'Not at its place then: not in its totals';
  const change = NOW - 3 * HOUR;
  const jump = (from: number, to: number, place: HeldEnergy['place']) =>
    item(to, {
      deviceName: 'Compressor (PM-07)',
      previous: { time: iso(from), value: 1 },
      place,
    });
  const oldPlace = { deviceId: 'mtr-1', since: null, until: iso(change) };
  const newPlace = { deviceId: 'mtr-1', since: iso(change), until: null };
  const outside = [
    [
      'an old meter after it left',
      () => jump(change + HOUR, change + 2 * HOUR, { ...oldPlace, deviceId: null }),
    ],
    [
      'a new meter before it took over',
      () => jump(change - 2 * HOUR, change - HOUR, { ...newPlace, deviceId: null }),
    ],
  ] as const;
  const across = [
    ['the old meter', () => jump(change - HOUR, change + HOUR, oldPlace)],
    ['the new meter', () => jump(change - HOUR, change + HOUR, newPlace)],
  ] as const;

  /** The list of this one jump, its detail, and a decision that is saved and counted. */
  const serve = (h: HeldEnergy) => {
    const rows = list([h]).override;
    let decided: HeldEnergy | null = null;
    const override: Override = (method, path, body, headers, url) => {
      if (method === 'POST' && path.endsWith('/review')) {
        const { decision } = body as { decision: 'accept' | 'reject' };
        decided = {
          ...h,
          status: 'reviewed',
          review: { ...review(NOW, 'updated'), decision },
        };
        return json({ ...decided, alsoClosed: [] });
      }
      if (path === `/energy-guard/held/${h.id}`) return json({ ...(decided ?? h), readings: [] });
      return rows(method, path, body, headers, url);
    };
    return override;
  };
  const openIt = async (h: HeldEnergy) => {
    const { qc } = backend('engineer', serve(h));
    wrap(qc, <HeldEnergyPage />);
    const table = await screen.findByRole('table', { name: /waiting for review/ });
    fireEvent.click(within(table).getByRole('button', { name: /^Review / }));
    await screen.findByLabelText('Why? (required)');
  };
  const ask = (name: RegExp) => {
    fireEvent.click(screen.getByRole('radio', { name }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'ok' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save decision' }));
    return screen.getByRole('dialog');
  };

  it.each(outside)(
    'says that it is in no total, for %s: before, on asking and after',
    async (_n, h) => {
      await openIt(h());
      expect(document.body).toHaveTextContent(OUTSIDE);
      expect(document.body).not.toHaveTextContent('added to the totals');
      const dialog = ask(/^Accept/);
      expect(dialog).toHaveTextContent(OUTSIDE);
      expect(dialog).not.toHaveTextContent('added to the totals');
      expect(dialog).not.toHaveTextContent('Totals are normally updated');
      expect(dialog).not.toHaveTextContent(REJECTING);
      fireEvent.click(within(dialog).getByRole('button', { name: 'Yes, accept' }));
      const saved = await screen.findByText(`Saved. ${OUTSIDE}`);
      expect(saved).toBeInTheDocument();
      expect(document.body).not.toHaveTextContent('The totals include this decision');
    },
  );

  it('says the same when such a reading is rejected', async () => {
    await openIt(outside[0][1]());
    fireEvent.click(screen.getByRole('radio', { name: /^Reject/ }));
    fireEvent.click(screen.getByRole('radio', { name: /^Before the jump/ }));
    const dialog = ask(/^Reject/);
    expect(dialog).toHaveTextContent(OUTSIDE);
    expect(dialog).toHaveTextContent(REJECTING);
    expect(dialog).toHaveTextContent('will be ignored');
    expect(dialog).not.toHaveTextContent('Energy will be counted');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Yes, reject' }));
    // a rejection can move a total: the message must not say that it is in none
    expect(await screen.findByText('Saved. The totals include this decision.')).toBeInTheDocument();
    expect(screen.queryByText(`Saved. ${OUTSIDE}`)).toBeNull();
  });

  it.each(outside)('marks such a reading of %s in the decided list too', async (_n, h) => {
    const decided = (x: HeldEnergy): HeldEnergy => ({
      ...x,
      status: 'reviewed',
      review: review(NOW, 'updated'),
    });
    const { qc } = backend('engineer', list([], [decided(h())]).override);
    wrap(qc, <HeldEnergyPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Decided' }));
    await screen.findByText('sara');
    expect(screen.getByRole('table')).toHaveTextContent(LINE);
  });

  it.each(across)('adds only a part, for a jump of %s across the change', async (_n, h) => {
    await openIt(h());
    expect(screen.getByText(PART)).toBeInTheDocument();
    const dialog = ask(/^Accept/);
    expect(dialog).toHaveTextContent(PART);
    expect(dialog).not.toHaveTextContent('will be added to the totals');
    expect(dialog).toHaveTextContent('Totals are normally updated');
    expect(dialog).not.toHaveTextContent(REJECTING);
  });

  it.each(outside)('marks such a reading of %s in the list', async (_n, h) => {
    const { qc } = backend('engineer', serve(h()));
    wrap(qc, <HeldEnergyPage />);
    const table = await screen.findByRole('table', { name: /waiting for review/ });
    expect(table).toHaveTextContent(LINE);
  });

  it.each(across)('does not mark a jump of %s across the change', async (_n, h) => {
    const { qc } = backend('engineer', serve(h()));
    wrap(qc, <HeldEnergyPage />);
    const table = await screen.findByRole('table', { name: /waiting for review/ });
    expect(table).not.toHaveTextContent(LINE);
  });
});
