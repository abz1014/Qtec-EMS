import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolvePeriod, siteMidnight, type GadgetDoc, type WeatherDto } from '@qtech-ems/contracts';
import { buildCarbon, toTonnes } from './carbon/model';
import { QUANTITY_TAG, axisLabel, buildCompare, quantityOf } from './periodCompare/model';
import { cardinal, minutesAgo, tomorrowTrend, updatedText } from './weather/model';
import {
  eventDurationS,
  eventMagnitudePct,
  outsideEnvelope,
  toIticPoints,
  type VoltageEvent,
} from './itic/model';
import { lazyCsv, published, usePublishCsv } from './shared';
import { WeatherBody } from './weather/WeatherBody';
import { CarbonBody } from './carbon/CarbonBody';
import { PeriodCompareBody } from './periodCompare/PeriodCompareBody';
import { csvCellText } from '@/design/gadget/MaximizeOverlay';
import { IticBody } from './itic/IticBody';
import { scatterIticOption } from '@/design/charts/presets/scatterItic';
import { resolveGadgetSources } from '@/features/dashboards/gadgets/registry';
import type { HierarchyResponse } from '@qtech-ems/contracts';
import { register } from './index';
import { getV2Gadget } from '../registry';

const request = vi.fn();
vi.mock('@/shared/api/client', async (orig) => ({
  ...(await orig<typeof import('@/shared/api/client')>()),
  request: (...a: unknown[]) => request(...a),
}));

const q = {
  settings: {
    isPending: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
    data: undefined as unknown,
  },
  devices: {
    isPending: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
    data: [] as unknown[],
  },
  energy: {
    isPending: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
    data: undefined as unknown,
  },
  history: {
    isPending: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
    data: { pages: [] as Array<{ items: unknown[] }> },
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(),
  },
  hier: { isPending: false, data: undefined as unknown },
  site: { siteId: 's1' as string | undefined, isLoading: false },
};
vi.mock('@/shared/api/queries', async (orig) => ({
  ...(await orig<typeof import('@/shared/api/queries')>()),
  useSiteSettings: () => q.settings,
  useDevices: () => q.devices,
  useAlarmHistory: () => q.history,
}));
vi.mock('@/shared/api/energyQueries', async (orig) => ({
  ...(await orig<typeof import('@/shared/api/energyQueries')>()),
  useEnergy: () => q.energy,
}));
vi.mock('@/design/charts/presets', () => ({
  PresetChart: ({ ariaLabel }: { ariaLabel?: string }) => <div role="img" aria-label={ariaLabel} />,
}));
vi.mock('@/shared/hierarchy/useHierarchy', () => ({ useHierarchy: () => q.hier }));
vi.mock('@/shared/site', () => ({ useActiveSite: () => q.site }));

// Thursday 03 Dec 2026, 21:16 in Pakistan.
const NOW = siteMidnight(2026, 11, 3) + (21 * 60 + 16) * 60_000;
const DAY = 86_400_000;

const energy = (
  id: string,
  buckets: number[],
  values: Array<number | null>,
  unit: 'kWh' | 'kvarh' = 'kWh',
) =>
  ({
    siteId: 's',
    from: '',
    to: '',
    grain: 'day',
    tags: [
      {
        deviceId: id,
        tagKey: 'x',
        unit,
        series: buckets.flatMap((t, i) =>
          values[i] === null ? [] : [{ ts: new Date(t).toISOString(), energyKwh: values[i] }],
        ),
      },
    ],
  }) as never;

describe('carbon', () => {
  it('is kWh times the factor in tonnes', () => {
    expect(toTonnes(1000, 0.43)).toBeCloseTo(0.43);
    expect(toTonnes(null, 0.43)).toBeNull();
  });
  it('sums the buckets of the selected meters and leaves gaps out of the total', () => {
    const p = resolvePeriod('last_7d', NOW);
    const m = buildCarbon(p, ['a'], undefined, 0.5);
    expect(m.tonnes).toBeNull();
    const vals = p.buckets.map((_, i) => (i === 2 ? null : 1000));
    const full = buildCarbon(p, ['a'], energy('a', p.buckets, vals) as never, 0.5);
    expect(full.kwh).toBe(6000);
    expect(full.tonnes).toBeCloseTo(3);
    expect(full.rows).toHaveLength(7);
    expect(full.rows[2]!.t).toBeNull();
  });
  it('labels month buckets with the month name', () => {
    const p = resolvePeriod('this_year', NOW);
    const m = buildCarbon(p, ['a'], undefined, 0.43);
    expect(m.rows[0]!.label).toBe('Jan');
    expect(m.rows).toHaveLength(12);
  });
});

describe('period_compare', () => {
  it('weeks start on Monday and the axis reads weekday names', () => {
    const p = resolvePeriod('this_week_over_last', NOW);
    const m = buildCompare(p, 'e_act_del', 'kwh', ['a'], undefined, undefined);
    expect(m.categories).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
    // Monday 30 Nov 2026 is the first bucket; last week's first bucket is 7 days earlier.
    expect(p.buckets[0]).toBe(siteMidnight(2026, 10, 30));
    expect(p.previous!.from).toBe(siteMidnight(2026, 10, 30) - 7 * DAY);
  });
  it('compares against the previous week, like for like', () => {
    const p = resolvePeriod('this_week_over_last', NOW);
    const cur = energy('a', p.buckets, [10, 10, 10, 10, null, null, null]);
    const pb = p.buckets.map((t) => t - 7 * DAY);
    const prev = energy('a', pb, [5, 5, 5, 5, 5, 5, 5]);
    const m = buildCompare(p, 'e_act_del', 'kwh', ['a'], cur, prev);
    expect(m.currentLabel).toBe('This week');
    expect(m.current.slice(0, 4)).toEqual([10, 10, 10, 10]);
    expect(m.previous).toHaveLength(7);
    expect(m.currentTotal).toBe(40);
  });
  it('carries the unallocated kWh of the meters (gaps over 7 days) beside the totals', () => {
    const p = resolvePeriod('this_week_over_last', NOW);
    const cur = energy('a', p.buckets, [10, 10, 10, 10, null, null, null]) as never as {
      tags: { unallocatedKwh?: number }[];
    };
    cur.tags[0]!.unallocatedKwh = 250;
    const m = buildCompare(p, 'e_act_del', 'kwh', ['a'], cur as never, undefined);
    expect(m.unallocated).toBe(250);
    expect(
      buildCompare(p, 'e_act_del', 'kwh', ['b'], cur as never, undefined).unallocated,
    ).toBeUndefined();
  });
  it('12 months uses month names; longer day windows use "3 Dec"', () => {
    const y = resolvePeriod('last_12m_over_prev', NOW);
    expect(buildCompare(y, 'e_act_del', 'kwh', [], undefined, undefined).categories[0]).toMatch(
      /^[A-Z][a-z]{2}$/,
    );
    const m30 = resolvePeriod('last_30d', NOW);
    expect(axisLabel(m30.buckets[29]!, 'day', 30 * DAY)).toBe('3 Dec');
  });
  it('kvarh reads the reactive tag and unit', () => {
    expect(quantityOf({ quantity: 'kvarh' })).toBe('kvarh');
    expect(quantityOf({})).toBe('kwh');
    expect(quantityOf(undefined)).toBe('kwh');
    expect(QUANTITY_TAG.kvarh).toBe('e_react_del');
    const p = resolvePeriod('last_7d', NOW);
    const m = buildCompare(
      p,
      'e_react_del',
      'kvarh',
      ['a'],
      energy(
        'a',
        p.buckets,
        p.buckets.map(() => 3),
        'kvarh',
      ),
      undefined,
    );
    expect(m.unit).toBe('kvarh');
    expect(m.currentTotal).toBe(21);
  });
});

describe('weather model', () => {
  it('names the wind bearing', () => {
    expect(cardinal(0)).toBe('North');
    expect(cardinal(225)).toBe('South-west');
    expect(cardinal(350)).toBe('North');
  });
  it('words the age of the reading', () => {
    expect(updatedText(4)).toBe('Updated 4 min ago');
    expect(updatedText(180)).toBe('Updated 3 h ago');
    expect(minutesAgo(new Date(NOW - 7 * 60_000).toISOString(), NOW)).toBe(7);
    expect(minutesAgo(null, NOW)).toBeNull();
  });
  it('tomorrow trend', () => {
    const w = { today: { highC: 20, lowC: 9 }, tomorrow: { highC: 22, lowC: 10 } } as WeatherDto;
    expect(tomorrowTrend(w)).toBe('warm');
    expect(tomorrowTrend({ ...w, tomorrow: { highC: 19, lowC: 8 } })).toBe('cool');
    expect(tomorrowTrend({ ...w, tomorrow: null })).toBeNull();
  });
});

const dto = (o: Partial<WeatherDto> = {}): WeatherDto => ({
  configured: true,
  online: true,
  location: { name: 'Lahore', latitude: 31.5, longitude: 74.3 },
  updatedAt: new Date(Date.now() - 4 * 60_000).toISOString(),
  isDay: true,
  tempC: 21.4,
  feelsC: 20,
  condition: 'Partly cloudy',
  icon: 'partly_cloudy',
  windKmh: 9,
  windDirDeg: 225,
  rainChancePct: 10,
  today: { highC: 24, lowC: 11 },
  tomorrow: { highC: 26, lowC: 12 },
  yesterday: { highC: 23, lowC: 10 },
  yesterdayRainMm: 0,
  ...o,
});
const DOC = {
  id: 'g4',
  type: 'weather',
  title: 'Weather',
  sources: [],
  options: {},
} as unknown as GadgetDoc;
const SOURCES = { deviceIds: null, groups: null };

function wrap(
  ui: React.ReactElement,
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
) {
  return render(
    <MemoryRouter>
      <QueryClientProvider client={qc}>{ui}</QueryClientProvider>
    </MemoryRouter>,
  );
}
const body = () => <WeatherBody doc={DOC} period={null} maximized={false} sources={SOURCES} />;

describe('WeatherBody', () => {
  beforeEach(() => request.mockReset());
  it('shows the live reading, rounded, with no offline mark', async () => {
    request.mockResolvedValue(dto());
    const { container } = wrap(body());
    await screen.findByText(/Location : Lahore/);
    expect(screen.getByText('Updated 4 min ago')).toBeTruthy();
    expect(container.querySelector('.sum-wx-big')!.textContent).toBe('21°C');
    expect(container.querySelector('.sum-wx')!.getAttribute('data-offline')).toBe('false');
    expect(screen.getByText(/WARMER/)).toBeTruthy();
    expect(screen.getByText(/Wind from South-west/)).toBeTruthy();
  });
  it('asks for the location when none is set', async () => {
    request.mockResolvedValue(
      dto({ configured: false, online: false, location: null, tempC: null }),
    );
    wrap(body());
    expect(await screen.findByText('Set the site location in Setup')).toBeTruthy();
    expect(screen.getByRole('link', { name: /Weather settings/ }).getAttribute('href')).toBe(
      '/setup/weather',
    );
  });
  it('after a failed refresh it greys out the last good reading and says it is offline', async () => {
    request.mockResolvedValueOnce(dto());
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = wrap(body(), qc);
    await screen.findByText(/Location : Lahore/);
    request.mockResolvedValue(dto({ online: false, tempC: null, icon: null, condition: null }));
    await qc.refetchQueries({ queryKey: ['weather'] });
    await waitFor(() =>
      expect(container.querySelector('.sum-wx')!.getAttribute('data-offline')).toBe('true'),
    );
    expect(container.querySelector('.sum-wx-big')!.textContent).toBe('21°C');
    expect(screen.getByText(/Offline\. Last updated/)).toBeTruthy();
  });
  it('offline with no earlier reading shows no numbers', async () => {
    request.mockResolvedValue(dto({ online: false, tempC: null, icon: null, condition: null }));
    const { container } = wrap(body());
    await screen.findByText(/Weather is offline/);
    expect(container.querySelector('.sum-wx-big')).toBeNull();
  });
});

const ev = (o: Partial<VoltageEvent>): VoltageEvent =>
  ({
    id: 'a',
    siteId: 's',
    ruleId: null,
    kind: 'voltage_ln',
    deviceId: 'm1',
    priority: 'high',
    state: 'cleared',
    startedAt: new Date(NOW - DAY).toISOString(),
    clearedAt: new Date(NOW - DAY + 2000).toISOString(),
    peakValue: 190,
    lastValue: 190,
    threshold: 207,
    unit: 'V',
    tagKey: 'v_ln_avg',
    direction: 'low',
    detail: {},
    acknowledgedAt: null,
    acknowledgedBy: null,
    ackNote: null,
    ...o,
  }) as VoltageEvent;

describe('itic points', () => {
  it('duration is cleared minus raised, or the API value', () => {
    expect(eventDurationS(ev({}))).toBe(2);
    expect(eventDurationS(ev({ durationS: 7.5 }))).toBe(7.5);
    expect(eventDurationS(ev({ clearedAt: null }))).toBeNull();
  });
  it('magnitude is the API percentage, else the extreme over the nominal', () => {
    expect(eventMagnitudePct(ev({ magnitudePct: 78.2 }))).toBe(78.2);
    expect(eventMagnitudePct(ev({ detail: { nominal: 230 }, extremeValue: 184 }))).toBeCloseTo(80);
    expect(eventMagnitudePct(ev({}))).toBeNull();
  });
  it('outside the envelope follows the mockup steps', () => {
    expect(outsideEnvelope(0.1, 65)).toBe(true);
    expect(outsideEnvelope(0.1, 75)).toBe(false);
    expect(outsideEnvelope(5, 79)).toBe(true);
    expect(outsideEnvelope(20, 89)).toBe(true);
    expect(outsideEnvelope(20, 95)).toBe(false);
    expect(outsideEnvelope(1, 125)).toBe(true);
  });
  it('keeps closed events in range that have a magnitude, names them by meter', () => {
    const events = [
      ev({ id: '1', magnitudePct: 70 }),
      ev({ id: '2', magnitudePct: 70, clearedAt: null }),
      ev({ id: '3' }),
      ev({ id: '4', magnitudePct: 70, startedAt: new Date(NOW - 40 * DAY).toISOString() }),
    ];
    const pts = toIticPoints(events, NOW - 30 * DAY, NOW, (id) => (id === 'm1' ? 'Feeder 1' : 'x'));
    expect(pts).toHaveLength(1);
    expect(pts[0]).toMatchObject({ durationS: 2, pct: 70, outside: true });
    expect(pts[0]!.name.startsWith('Feeder 1 - ')).toBe(true);
  });
});

describe('csv hand-over', () => {
  it('the lazy table reads what the body published last', async () => {
    function Pub({ rows }: { rows: number[][] }) {
      usePublishCsv('doc1', 'last_7d', { headers: ['a'], rows });
      return null;
    }
    const lazy = lazyCsv('doc1', 'last_7d', 'f');
    expect(lazy.rows).toEqual([]);
    const { rerender } = render(<Pub rows={[[1]]} />);
    await waitFor(() => expect(lazy.rows).toEqual([[1]]));
    rerender(<Pub rows={[[2]]} />);
    await waitFor(() => expect(lazy.rows).toEqual([[2]]));
    expect(lazy.headers).toEqual(['a']);
    expect(lazy.filename).toBe('f');
  });
});

describe('csv hand-over lifecycle', () => {
  it('clears the published table when the body unmounts', async () => {
    function Pub({ csv }: { csv: { headers: string[]; rows: number[][] } }) {
      usePublishCsv('doc-unmount', 'last_7d', csv);
      return null;
    }
    const csv = { headers: ['a'], rows: [[1]] };
    const { unmount } = render(<Pub csv={csv} />);
    await waitFor(() => expect(published.has('doc-unmount|last_7d')).toBe(true));
    unmount();
    expect(published.has('doc-unmount|last_7d')).toBe(false);
  });
  it('does not republish on an unrelated re-render with the same table', async () => {
    const set = vi.spyOn(published, 'set');
    const csv = { headers: ['a'], rows: [[1]] };
    function Pub({ n }: { n: number }) {
      usePublishCsv('doc-stable', null, csv);
      return <span>{n}</span>;
    }
    const { rerender } = render(<Pub n={1} />);
    await waitFor(() => expect(set).toHaveBeenCalledTimes(1));
    rerender(<Pub n={2} />);
    rerender(<Pub n={3} />);
    expect(set).toHaveBeenCalledTimes(1);
    set.mockRestore();
  });
});

describe('registration', () => {
  it('registers the four types of the group', () => {
    register();
    for (const t of ['carbon', 'period_compare', 'weather', 'itic_scatter'])
      expect(getV2Gadget(t)?.Body).toBeTruthy();
  });
});

describe('itic: names are escaped once, by the preset tooltip', () => {
  it('keeps the raw name in the point and the scatterItic formatter escapes it exactly once', () => {
    const name = '<img src=x onerror=alert(1)>';
    const pts = toIticPoints([ev({ magnitudePct: 70 })], NOW - 30 * DAY, NOW, () => name);
    expect(pts[0]!.name.startsWith(`${name} - `)).toBe(true);
    const opt = scatterIticOption({ points: pts });
    const html: string = opt.tooltip.formatter({
      seriesName: 'Events',
      data: { name: pts[0]!.name },
      value: [pts[0]!.durationS, pts[0]!.pct],
    });
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('&amp;lt;');
  });
});

const node = (o: Record<string, unknown>) => ({
  deviceId: null,
  isTotal: false,
  sortOrder: 0,
  path: '',
  ...o,
});
const H = {
  siteId: 's1',
  revision: 1,
  nodes: [
    node({ id: 'site', parentId: null, kind: 'site', name: 'Site' }),
    node({
      id: 'tot',
      parentId: 'site',
      kind: 'meter',
      name: 'Total',
      deviceId: 'dTot',
      isTotal: true,
    }),
    node({ id: 'area', parentId: 'site', kind: 'area', name: 'Area' }),
    node({ id: 'f1', parentId: 'area', kind: 'meter', name: 'F1', deviceId: 'd1' }),
    node({ id: 'f2', parentId: 'area', kind: 'meter', name: 'F2', deviceId: 'd2' }),
  ],
  unassigned: [],
  retired: [],
} as unknown as HierarchyResponse;

describe('sources the summary bodies read (shared resolver)', () => {
  it('empty sources are the site total meter', () => {
    expect(resolveGadgetSources([], H).deviceIds).toEqual(['dTot']);
  });
  it('never adds an ancestor to its descendant: the ancestor wins', () => {
    const r = resolveGadgetSources(
      [
        { kind: 'node', id: 'area' },
        { kind: 'node', id: 'f1' },
      ],
      H,
    );
    expect(r.deviceIds).toEqual(['d1', 'd2']);
    const withTotal = resolveGadgetSources(
      [
        { kind: 'node', id: 'site' },
        { kind: 'node', id: 'area' },
      ],
      H,
    );
    expect(withTotal.deviceIds).toEqual(['dTot']);
  });
});

const docOf = (o: Partial<GadgetDoc>) =>
  ({ ...DOC, id: 'g', title: 'T', ...o }) as unknown as GadgetDoc;

describe('CarbonBody', () => {
  it('asks for the emission factor when it is not set', () => {
    q.settings.data = { emissionFactorKgPerKwh: null };
    q.devices.data = [{ id: 'dTot', name: 'Total', enabled: true }];
    q.energy.data = undefined;
    wrap(
      <CarbonBody
        doc={docOf({ type: 'carbon' })}
        period="this_year"
        maximized={false}
        sources={{ deviceIds: ['dTot'], groups: null }}
      />,
    );
    expect(screen.getByText('Emission factor not set')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open Limits and targets' }).getAttribute('href')).toBe(
      '/setup/settings',
    );
  });

  it('names the unallocated energy of gaps over 7 days and says it is not in the CO2 (owner, 2026-12-18)', () => {
    q.settings.data = { emissionFactorKgPerKwh: 0.5 };
    q.devices.data = [{ id: 'dTot', name: 'Total', enabled: true }];
    q.energy.data = {
      grain: 'day',
      from: '',
      to: '',
      tags: [
        { deviceId: 'dTot', tagKey: 'e_act_del', unit: 'kWh', series: [], unallocatedKwh: 11520 },
      ],
    } as never;
    wrap(
      <CarbonBody
        doc={docOf({ type: 'carbon' })}
        period="this_year"
        maximized={false}
        sources={{ deviceIds: ['dTot'], groups: null }}
      />,
    );
    expect(screen.getByText('Unallocated energy: 11,520 kWh (not in CO2)')).toBeTruthy();
  });
});

describe('IticBody', () => {
  const start = (d: number) => new Date(NOW - d * DAY).toISOString();
  const event = (id: string, deviceId: string | null, extra: Partial<VoltageEvent> = {}) =>
    ev({
      id,
      deviceId,
      magnitudePct: 70,
      startedAt: start(1),
      clearedAt: new Date(NOW - DAY + 2000).toISOString(),
      ...extra,
    });
  const body = (sourcesInDoc: GadgetDoc['sources'], deviceIds: string[] | null) => (
    <IticBody
      doc={docOf({ type: 'itic_scatter', sources: sourcesInDoc })}
      period="last_30d"
      maximized={false}
      sources={{ deviceIds, groups: null }}
    />
  );
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    q.site.siteId = 's1';
    q.site.isLoading = false;
    q.devices.data = [
      { id: 'd1', name: 'Feeder 1', enabled: true },
      { id: 'd2', name: 'Feeder 2', enabled: true },
      { id: 'old', name: 'Retired', enabled: true },
    ];
    q.hier.data = {
      siteId: 's1',
      revision: 1,
      nodes: [],
      unassigned: [],
      retired: [{ id: 'old' }],
    };
    q.history.data = {
      pages: [{ items: [event('1', 'd1'), event('2', 'd2'), event('3', 'old')] }],
    };
    q.history.hasNextPage = false;
  });
  afterEach(() => vi.useRealTimers());
  const label = () =>
    screen
      .getByRole('img', { name: /voltage events on the ITIC envelope/ })
      .getAttribute('aria-label');

  it('excludes a retired meter (hierarchy retired list) with no sources', async () => {
    wrap(body([], null));
    expect(await screen.findByRole('img', { name: /2 voltage events/ })).toBeTruthy();
  });
  it('with chosen sources keeps only those meters', async () => {
    wrap(body([{ kind: 'device', id: 'd1' }], ['d1']));
    expect(await screen.findByRole('img', { name: /1 voltage events/ })).toBeTruthy();
    expect(label()).toContain('1 voltage events');
  });
  it('shows a message instead of loading for ever when there is no site', () => {
    q.site.siteId = undefined;
    wrap(body([], null));
    expect(screen.getByText('No site selected.')).toBeTruthy();
  });
  it('says so when it stopped at the page limit', async () => {
    q.history.hasNextPage = true;
    q.history.data = { pages: Array.from({ length: 20 }, () => ({ items: [] })) };
    wrap(body([], null));
    expect(await screen.findByText('Showing latest 1000 events')).toBeTruthy();
  });
});

describe('PeriodCompareBody table (X3Q-P2R-02)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    q.site.siteId = 's1';
    q.devices.data = [{ id: 'd1', name: 'Feeder 1', enabled: true }];
  });
  afterEach(() => vi.useRealTimers());

  it('keeps no-data days as null (a dash in the table) and a partial today as its value', async () => {
    const today = siteMidnight(2026, 11, 3);
    // day buckets start at the day start (C3)
    const buckets = [-6, -5, -4, -3, -2, -1, 0].map((d) => today + d * DAY + 6 * 3_600_000);
    q.energy.data = energy('d1', buckets, [10, 20, 30, null, null, null, 1.4]);
    wrap(
      <PeriodCompareBody
        doc={docOf({ type: 'period_compare', id: 'pc-null' })}
        period="last_7d"
        maximized={false}
        sources={{ deviceIds: ['d1'], groups: null }}
      />,
    );
    await waitFor(() => expect(published.has('pc-null|last_7d')).toBe(true));
    const rows = published.get('pc-null|last_7d')!.rows;
    expect(rows.map((r) => r[r.length - 1])).toEqual([10, 20, 30, null, null, null, 1]);
    expect(csvCellText(rows[3]![1])).toBe('-');
    expect(csvCellText(rows[6]![1])).toBe('1');
  });
});
