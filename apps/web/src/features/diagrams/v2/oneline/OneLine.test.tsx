import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AlarmDto, AlarmV2Dto } from '@qtech-ems/contracts';
import { layoutOneLine, SRC_MAX, MEASURES } from './layout';
import { ownerDigits } from '@/design/faceplate/OwnerMeter';
const M = MEASURES.m;
import { meterBadgesAd3, type LiveMap, type MeterBadge, type MeterLive } from './model';
import { OneLine } from './OneLine';
import { tree, twoBranch } from './testTree';

const on = (kw: number, vll = 400): MeterLive => ({
  online: true,
  lastSeen: null,
  kw,
  vll,
  iAvg: 12.3,
  pf: 0.91,
});
const badge = (over: Partial<MeterBadge> = {}): MeterBadge => ({
  priority: 'high',
  letter: 'H',
  count: 1,
  lead: {
    id: 'a1',
    priority: 'high',
    message: 'Average current high',
    ruleType: 'threshold',
    tagKey: 'i_avg',
    direction: 'high',
    state: 'active',
    acknowledged: false,
    startedAt: '2026-12-03T10:00:00Z',
    lastValue: 636,
    peakValue: 640,
    threshold: 600,
    unit: 'A',
  },
  ...over,
});
const off: MeterLive = {
  online: false,
  lastSeen: '2026-12-02T08:30:00Z',
  kw: null,
  vll: null,
  iAvg: null,
  pf: null,
};

const loneMeter = { id: 'lone', parent: 'site', kind: 'meter' as const };

/** The hover text of a part of the drawing. */
const title = (testId: string) => screen.getByTestId(testId).querySelector('title')?.textContent;

function setup(over: Partial<Parameters<typeof OneLine>[0]> = {}) {
  const model = over.model ?? layoutOneLine(twoBranch(1, 3));
  const live: LiveMap =
    over.live ??
    new Map<string, MeterLive>([
      ['d-inc1', on(60, 400)],
      ['d-m1-1', on(10, 399)],
      ['d-m1-2', on(20, 401)],
      ['d-m1-3', off],
    ]);
  const onOpen = vi.fn();
  const utils = render(
    <OneLine
      model={model}
      live={live}
      badges={over.badges ?? new Map<string, MeterBadge>()}
      tempC={over.tempC === undefined ? 19 : over.tempC}
      names={
        over.names ??
        new Map([
          ['d-m1-1', 'Load 1.1'],
          ['d-m1-3', 'Load 1.3'],
        ])
      }
      voltageAlarms={over.voltageAlarms ?? []}
      now={Date.parse('2026-12-04T00:00:00Z')}
      onOpen={onOpen}
      screenStale={over.screenStale ?? false}
    />,
  );
  return { ...utils, onOpen };
}

describe('OneLine', () => {
  it('gives live kW on the plates, the area sum and the bus voltage over online meters on hover', () => {
    setup();
    expect(screen.getByTestId('dg-kw-d-m1-1').textContent).toBe('10.00 kW');
    expect(screen.getByTestId('dg-kw-d-m1-3').textContent).toBe('—');
    expect(screen.getByTestId('dg-kw-d-inc1').textContent).toBe('60.00 kW');
    // area: its third meter is lost, so there is no total; bus V = (399 + 401) / 2 over the 2 online meters
    expect(title('dg-gn-a1')).toBe('Area 1: — kW (no reading from Load 1.3)');
    expect(title('dg-gv-a1')).toBe('Bus voltage: avg of 2 meters: 400.0 V');
    // the incomer's plate shows its power: it is not said a second time at the bus
    expect(title('dg-bus-sup/x1')).toBe('Bus voltage: avg of 1 meter: 400.0 V');
  });

  it('says a dash for an area with no online meter and omits the temperature when unknown', () => {
    setup({
      live: new Map([
        ['d-inc1', on(60)],
        ['d-m1-1', off],
        ['d-m1-2', off],
        ['d-m1-3', off],
      ]),
      tempC: null,
    });
    expect(title('dg-gn-a1')).toBe('Area 1: — kW (no reading from 3 of 3 meters)');
    expect(title('dg-gv-a1')).toBe('Bus voltage: no meter online');
    expect(title('dg-supply-sup')).toBe('Utility 11 kV: 60.0 kW');
  });

  it('names the utility and the transformer, with temperature and rating on hover', () => {
    const h = twoBranch(1, 1);
    const rated = {
      ...h,
      nodes: h.nodes.map((n) => (n.id === 'x1' ? { ...n, ratingKva: 1600 } : n)),
    };
    setup({ model: layoutOneLine(rated), live: new Map([['d-inc1', on(231.3)]]), tempC: 31 });
    expect(title('dg-supply-sup')).toBe('Utility 11 kV: 231.3 kW, 31 °C');
    expect(title('dg-transformer-x1')).toBe('Transformer 1: 1,600 kVA');
    expect(screen.getByTestId('dg-supply-sup').querySelector('.dg-src')!.textContent).toBe(
      'Utility 11 kV',
    );
    expect(screen.getByTestId('dg-transformer-x1').querySelector('.dg-src')!.textContent).toBe(
      'Transformer 1',
    );
  });

  it('a long utility or transformer name is cut with an ellipsis and keeps its full name on a title (B-5, G24)', () => {
    const long = 'Lahore Grid Station Feeder Number Eleven';
    const h = twoBranch(1, 1);
    const named = {
      ...h,
      nodes: h.nodes.map((n) =>
        n.id === 'sup' || n.id === 'x1' ? { ...n, name: `${long} ${n.id}` } : n,
      ),
    };
    setup({ model: layoutOneLine(named), live: new Map() });
    for (const [testId, id] of [
      ['dg-supply-sup', 'sup'],
      ['dg-transformer-x1', 'x1'],
    ] as const) {
      const block = screen.getByTestId(testId);
      const name = block.querySelector('.dg-src')!.textContent!;
      expect(name.length).toBeLessThanOrEqual(SRC_MAX);
      expect(name).toMatch(/…$/);
      expect(block.querySelector('title')?.textContent).toMatch(new RegExp(`^${long} ${id}`));
    }
  });

  it('gives a transformer without a rating its name alone on hover', () => {
    setup();
    expect(title('dg-transformer-x1')).toBe('Transformer 1');
  });

  it('draws two transformers as two branches', () => {
    setup({ model: layoutOneLine(twoBranch(2, 2)), live: new Map() });
    expect(screen.getByTestId('dg-transformer-x1')).toBeTruthy();
    expect(screen.getByTestId('dg-transformer-x2')).toBeTruthy();
    expect(screen.getAllByTestId(/^dg-supply-/)).toHaveLength(1);
  });

  it('draws no utility or transformer on a site without them', () => {
    setup({
      model: layoutOneLine(
        tree([
          { id: 'site', parent: null, kind: 'site' },
          { id: 'm1', parent: 'site', kind: 'meter', name: 'Only meter' },
        ]),
      ),
      live: new Map([['d-m1', on(5)]]),
    });
    expect(screen.queryByTestId(/^dg-supply-/)).toBeNull();
    expect(screen.queryByTestId(/^dg-transformer-/)).toBeNull();
  });

  it('marks a meter without data by grey dashes and its status, and puts the alarm letter on the plate', () => {
    const { container } = setup({ badges: new Map([['d-m1-1', badge({ count: 2 })]]) });
    const dead = container.querySelector('.dg-meter.off[data-device="d-m1-3"]')!;
    expect(dead.querySelector('[data-part="status"], title')?.textContent).toContain(
      'Comm lost since',
    );
    // the link is the empty rectangle over the plate, so that its name is not compared with the drawn letters
    const link = dead.querySelector('.dg-hit[role="link"]')!;
    expect(link.getAttribute('aria-label')).toContain('Comm lost since');
    expect(link.getAttribute('tabindex')).toBe('0');
    const rows = [...dead.querySelectorAll('path[data-row]')];
    expect(rows.map((p) => p.getAttribute('stroke'))).toEqual(Array(3).fill('#7C8B8F'));
    expect(screen.getByTestId('dg-kw-d-m1-3').textContent).toBe('—');
    const plate = container.querySelector('.dg-meter[data-device="d-m1-1"]')!;
    expect(plate.classList.contains('off')).toBe(false);
    expect(plate.querySelector('[data-part="badge"]')?.textContent).toBe('H');
    expect(dead.querySelector('[data-part="badge"]')).toBeNull();
  });

  it('draws the plate by the alarm still active, not by a newer one that has ended', () => {
    const alarm = (over: object) =>
      ({
        deviceId: 'd-m1-1',
        level: '',
        kind: 'threshold',
        ruleType: 'threshold',
        ruleName: 'Average current',
        priority: 'high',
        direction: 'high',
        tagKey: 'i_avg',
        unit: 'A',
        threshold: 600,
        lastValue: 636,
        peakValue: 640,
        acknowledgedAt: null,
        ...over,
      }) as unknown as AlarmV2Dto;
    const active = alarm({ id: 'on', state: 'active', startedAt: '2026-12-03T08:00:00Z' });
    const ended = alarm({ id: 'off', state: 'cleared', startedAt: '2026-12-03T11:00:00Z' });
    const live = new Map([['d-m1-1', { ...on(10), iAvg: 636, currents: { i_avg: 636 } }]]);
    const plate = (items: AlarmV2Dto[]) => {
      const { container, unmount } = setup({ live, badges: meterBadgesAd3(items) });
      const meter = container.querySelector('.dg-meter[data-device="d-m1-1"]')!;
      const made = {
        said: meter.querySelector('.dg-hit')!.getAttribute('aria-label')!,
        digits: [...meter.querySelectorAll('path[data-row]')].map((p) => p.getAttribute('stroke')),
      };
      unmount();
      return made;
    };
    const alone = plate([active]);
    expect(plate([ended]).digits).not.toEqual(alone.digits);
    for (const items of [
      [active, ended],
      [ended, active],
    ]) {
      const both = plate(items);
      expect(both.said).toContain('Overcurrent 106%');
      expect(both.said).not.toContain('not acknowledged');
      expect(both.digits).toEqual(alone.digits);
    }
  });

  it('opens the device page on click and on Enter', () => {
    const { container, onOpen } = setup();
    fireEvent.click(container.querySelector('.dg-meter[data-device="d-m1-2"] .dg-hit')!);
    expect(onOpen).toHaveBeenCalledWith('d-m1-2');
    fireEvent.keyDown(container.querySelector('.dg-meter[data-device="d-inc1"]')!, {
      key: 'Enter',
    });
    expect(onOpen).toHaveBeenLastCalledWith('d-inc1');
    expect(onOpen).toHaveBeenCalledTimes(2);
    // the utility's own symbol is not a link
    expect(container.querySelector('.dg-static[data-device]')).toBeNull();
  });

  it('tooltip: live readings for an online meter, last seen for an offline one', () => {
    const { container } = setup();
    fireEvent.mouseOver(container.querySelector('.dg-meter[data-device="d-m1-1"] .dg-hit')!);
    let tip = screen.getByRole('tooltip', { hidden: true });
    expect(within(tip).getByText('Load 1.1')).toBeTruthy();
    expect(tip.textContent).toContain('Power 10.00 kW');
    expect(tip.textContent).toContain('Voltage L-L 399.0 V');
    expect(tip.textContent).toContain('Current 12.30 A');
    expect(tip.textContent).toContain('Power factor 0.91');
    fireEvent.mouseOut(container.querySelector('.dg-meter[data-device="d-m1-1"] .dg-hit')!);
    fireEvent.mouseOver(container.querySelector('.dg-meter[data-device="d-m1-3"] .dg-hit')!);
    tip = screen.getByRole('tooltip', { hidden: true });
    expect(tip.textContent).toContain('Offline - last seen');
  });

  it('escapes user text: a hostile meter name stays text', () => {
    const evil = '<img src=x onerror=alert(1)>';
    const h = tree([
      { id: 'site', parent: null, kind: 'site' },
      { id: 'a', parent: 'site', kind: 'area', name: evil },
      { id: 'm1', parent: 'a', kind: 'meter', name: evil },
    ]);
    const { container } = setup({
      model: layoutOneLine(h),
      live: new Map([['d-m1', on(1)]]),
      names: new Map([['d-m1', evil]]),
    });
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toContain(evil.split(/\s+/)[0]!.slice(0, 4));
    fireEvent.mouseOver(container.querySelector('.dg-meter[data-device="d-m1"] .dg-hit')!);
    expect(container.querySelector('.dg-tip img')).toBeNull();
    expect(container.querySelector('.dg-tip b')?.textContent).toBe(evil);
  });

  it('voltage alarm navigator: newest first, steps older and newer, flags an alarm not on the diagram', () => {
    const mk = (id: string, device: string | null, startedAt: string): AlarmDto => ({
      id,
      siteId: 's',
      ruleId: null,
      kind: 'voltage_ln',
      deviceId: device,
      priority: 'high',
      state: 'active',
      startedAt,
      clearedAt: null,
      peakValue: 200,
      lastValue: 200,
      threshold: 207,
      unit: 'V',
      tagKey: 'v_ln_avg',
      direction: 'low',
      detail: { message: 'Voltage L-N low (phase B)' },
      acknowledgedAt: null,
      acknowledgedBy: null,
      ackNote: null,
    });
    const { container } = setup({
      voltageAlarms: [
        mk('n', 'd-m1-1', '2026-12-03T16:21:00Z'),
        mk('o', 'd-gone', '2026-12-02T00:00:00Z'),
      ],
    });
    const nav = screen.getByTestId('dg-nav');
    expect(nav.textContent).toContain('Time Since : 7h 39m');
    expect(nav.textContent).toContain('Alarm 1 of 2 (Most Recent)');
    expect(nav.textContent).toContain('Load 1.1 · Voltage L-N low (phase B)');
    expect(container.querySelector('.dg-meter.hl[data-device="d-m1-1"]')).toBeTruthy();
    const newer = screen.getByRole('button', { name: 'Newer voltage alarm' }) as HTMLButtonElement;
    const older = screen.getByRole('button', { name: 'Older voltage alarm' }) as HTMLButtonElement;
    expect(newer.getAttribute('aria-disabled')).toBe('true');
    // a press at the end does nothing
    fireEvent.click(newer);
    expect(nav.textContent).toContain('Alarm 1 of 2 (Most Recent)');
    fireEvent.click(older);
    expect(nav.textContent).toContain('Alarm 2 of 2');
    expect(nav.textContent).toContain('(not on diagram)');
    expect(container.querySelector('.dg-meter.hl')).toBeNull();
    expect(older.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(older);
    expect(nav.textContent).toContain('Alarm 2 of 2');
    fireEvent.click(newer);
    expect(nav.textContent).toContain('Most Recent');
  });

  it('navigator with no voltage alarms', () => {
    setup();
    expect(screen.getByTestId('dg-nav').textContent).toContain('No voltage alarms');
    expect(
      screen.getByRole('button', { name: 'Older voltage alarm' }).getAttribute('aria-disabled'),
    ).toBe('true');
  });
});

describe('OneLine zoom (FP-4)', () => {
  afterEach(() => vi.restoreAllMocks());

  /** jsdom has no layout: give every element the size of the card, so that "Fit" can work. */
  const card = (w: number, h: number) => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(w);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(h);
  };
  const svg = () => screen.getByRole('group', { name: 'One-line diagram' });
  const button = (name: string) => screen.getByRole('button', { name });
  const pct = () => svg().parentElement!.parentElement!.parentElement!.textContent;
  const width = () => Number(svg().getAttribute('width'));
  const model = layoutOneLine(twoBranch(1, 3));
  const at = (scale: number) => Math.round(model.width * scale);

  it('opens on "Fit", never under 100 %', () => {
    card(100, 100);
    setup({ model });
    expect(width()).toBe(at(1));
    expect(svg().getAttribute('data-plate')).toBe('m');
    expect(button('Fit').getAttribute('aria-pressed')).toBe('true');
    expect(button('Zoom out').getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(button('Zoom out'));
    expect(width()).toBe(at(1));
  });

  it('opens with the supply in view when the card is too narrow for the whole tree', () => {
    card(200, 600);
    setup({ model });
    const main = model.branches[0]!;
    // the main meter's plate would be cut off at the right without scrolling
    expect(main.cxI + M.plateW / 2).toBeGreaterThan(200);
    const area = document.querySelector('.dg-area')!;
    expect(area.scrollLeft).toBeCloseTo(main.cxI - 100, 0);
  });

  it('"Fit" uses the card, up to 120 %: a plate at most 128 x 1.2 px wide', () => {
    card(10_000, 10_000);
    setup({ model });
    expect(width()).toBe(at(1.2));
    expect(pct()).toContain('120%');
  });

  it.each([
    ['one meter', tree([{ id: 'site', parent: null, kind: 'site' }, loneMeter])],
    ['a small plant', twoBranch(1, 3)],
  ])('keeps a plate of %s at 128 x 1.2 px on a very large card', (_what, h) => {
    card(10_000, 10_000);
    // the card is measured too, so that the drawing is made again for its size
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(10_000);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(10_000);
    setup({ model: layoutOneLine(h) });
    const units = Number(svg().getAttribute('viewBox')!.split(' ')[2]);
    const plate = Number(svg().querySelector('.dg-hit')!.getAttribute('width'));
    expect(plate).toBe(128);
    expect((plate * width()) / units).toBeCloseTo(128 * 1.2, 0);
  });

  it('plus, minus, "100%" and "Fit" change the size of the drawing', () => {
    card(100, 100);
    setup({ model });
    fireEvent.click(button('Zoom in'));
    expect(width()).toBe(at(1.25));
    fireEvent.click(button('100%'));
    expect(width()).toBe(at(1));
    expect(button('100%').getAttribute('aria-pressed')).toBe('true');
    for (const next of [1.25, 1.5, 2, 2.5]) {
      fireEvent.click(button('Zoom in'));
      expect(width()).toBe(at(next));
    }
    expect(button('Zoom in').getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(button('Zoom out'));
    expect(width()).toBe(at(2));
    fireEvent.click(button('Fit'));
    expect(width()).toBe(at(1));
  });

  it('works by keyboard (+ - 0) from the diagram, and leaves the browser shortcuts alone', () => {
    card(100, 100);
    const { container } = setup({ model });
    const region = screen.getByRole('region', { name: /plus and minus keys zoom/ });
    expect(region.getAttribute('tabindex')).toBe('0');
    fireEvent.keyDown(region, { key: '+' });
    expect(width()).toBe(at(1.25));
    fireEvent.keyDown(container.querySelector('.dg-meter[data-device]')!, { key: '=' });
    expect(width()).toBe(at(1.5));
    fireEvent.keyDown(region, { key: '-' });
    expect(width()).toBe(at(1.25));
    fireEvent.keyDown(region, { key: '-' });
    expect(width()).toBe(at(1));
    fireEvent.keyDown(region, { key: '-' });
    expect(width()).toBe(at(1));
    fireEvent.keyDown(region, { key: '0' });
    expect(width()).toBe(at(1));
    for (const mod of ['ctrlKey', 'metaKey', 'altKey'])
      fireEvent.keyDown(region, { key: '-', [mod]: true });
    expect(width()).toBe(at(1));
  });

  it('keeps a chosen zoom when new values arrive', () => {
    card(100, 100);
    const props = {
      model,
      live: new Map<string, MeterLive>(),
      badges: new Map<string, MeterBadge>(),
      tempC: null,
      names: new Map<string, string>(),
      voltageAlarms: [],
      now: 0,
      onOpen: () => undefined,
    };
    const { rerender } = render(<OneLine {...props} />);
    fireEvent.click(button('100%'));
    rerender(<OneLine {...props} live={new Map([['d-m1-1', on(5)]])} />);
    expect(width()).toBe(Math.round(model.width));
  });

  it('draws the plate in its place, with the click area and the ring around the whole of it', () => {
    const { container } = setup({ model });
    const meter = container.querySelector('.dg-meter[data-device="d-inc1"]')!;
    const hit = meter.querySelector('.dg-hit')!;
    const at = (e: Element, k: string) => Number(e.getAttribute(k));
    expect([at(hit, 'x'), at(hit, 'y'), at(hit, 'width'), at(hit, 'height')]).toEqual([
      // on whole units across
      Math.round(model.branches[0]!.cxI - M.plateW / 2),
      model.incomerTop,
      M.plateW,
      M.plateH,
    ]);
    const ring = meter.querySelector('.dg-ring')!;
    expect(at(ring, 'width')).toBe(M.plateW + 2 * M.ring);
  });
});

describe('no loose values on the drawing', () => {
  afterEach(() => vi.restoreAllMocks());
  type Spec = Parameters<typeof tree>[0][number];
  const site: Spec = { id: 'site', parent: null, kind: 'site' };
  const node = (id: string, parent: string, kind: Spec['kind'], total = false): Spec => ({
    id,
    parent,
    kind,
    total,
    name: `Part ${id}`,
  });
  const supplied = (main: boolean, sup: string): Spec[] => [
    node(sup, 'site', 'supply'),
    node(`x${sup}`, sup, 'transformer'),
    ...(main ? [node(`inc${sup}`, `x${sup}`, 'meter', true)] : []),
    node(`a${sup}`, `x${sup}`, 'area'),
    node(`m${sup}`, `a${sup}`, 'meter'),
    node(`n${sup}`, `a${sup}`, 'meter'),
  ];
  const TREES: [string, Spec[]][] = [
    ['with a main meter', [site, ...supplied(true, 's')]],
    ['without a main meter', [site, ...supplied(false, 's')]],
    ['with two supplies', [site, ...supplied(true, 's'), ...supplied(false, 't')]],
    [
      'with an area in an area',
      [
        site,
        node('a', 'site', 'area'),
        node('at', 'a', 'meter', true),
        node('b', 'a', 'area'),
        node('m', 'b', 'meter'),
      ],
    ],
  ];
  const cases = TREES.flatMap(([what, spec]) =>
    [31, null].map((temp) => [what, temp === null ? 'without' : 'with', spec, temp] as const),
  );

  const draw = (spec: Spec[], tempC: number | null, screenStale = false) => {
    const h = tree(spec);
    const rated = {
      ...h,
      nodes: h.nodes.map((n) => (n.kind === 'transformer' ? { ...n, ratingKva: 1600 } : n)),
    };
    const model = layoutOneLine(rated);
    const { container } = render(
      <OneLine
        model={model}
        live={new Map(model.meterDeviceIds.map((id) => [id, on(123.4, 399)]))}
        badges={new Map()}
        tempC={tempC}
        names={new Map()}
        voltageAlarms={[]}
        now={0}
        onOpen={() => undefined}
        screenStale={screenStale}
      />,
    );
    return container.querySelector<SVGSVGElement>('.dg-svg > svg')!;
  };
  /** Words written in the drawing, plates left out. */
  const written = (svg: Element) =>
    [...svg.querySelectorAll('text')]
      .filter((t) => !t.closest('[data-testid="faceplate"]'))
      .map((t) => t.textContent!);
  const FIGURE = /kW|kVA|kV\b|°C|%|\d\s*V\b|—/;
  /** The only figures the design writes outside the plates: a stored rating, and a bus title. */
  const RATING = /^(1,600 kVA|[\d.]+ kV)$/;
  const BUS = / bus, ([\d,]+|—) V$/;
  const figuresOf = (svg: Element) => written(svg).filter((t) => FIGURE.test(t) && !RATING.test(t));
  const titles = (svg: Element, testId: string) =>
    [...svg.querySelectorAll(`[data-testid^="${testId}"] title`)].map((t) => t.textContent!);

  it.each(cases)('%s, %s temperature: figures on hover only', (_what, _with, spec, temp) => {
    const svg = draw(spec, temp);
    const buses = figuresOf(svg);
    expect(buses.length).toBeGreaterThan(0);
    for (const t of buses) expect(t).toMatch(/ bus, 399 V$/);
    expect(buses).toHaveLength(titles(svg, 'dg-bus-').length);
    expect(svg.querySelector('.dg-field')).toBeNull();
    for (const t of titles(svg, 'dg-bus-')) expect(t).toMatch(/: 399\.0 V/);
    for (const t of titles(svg, 'dg-gn-')) expect(t).toMatch(/: [\d,.]+ kW$/);
    for (const t of titles(svg, 'dg-transformer-')) expect(t).toMatch(/: 1,600 kVA$/);
    titles(svg, 'dg-supply-').forEach((t, i) => {
      expect(t).toMatch(/: [\d,.]+ kW/);
      // the temperature is said once, at the first supply
      expect(t.endsWith(', 31 °C')).toBe(i === 0 && temp !== null);
    });
    // a bus without a main meter says the sum of its branch too
    const summed = titles(svg, 'dg-bus-').filter((t) => t.includes('Sum:'));
    const plain = spec.filter((n) => n.kind === 'transformer').length || 1;
    expect(summed).toHaveLength(
      plain - spec.filter((n) => n.total && n.parent?.startsWith('x')).length,
    );
  });

  it.each(cases)('%s, %s temperature, stale screen: no old figure at all', (_w, _t, spec, temp) => {
    const svg = draw(spec, temp, true);
    const buses = figuresOf(svg);
    expect(buses.length).toBeGreaterThan(0);
    for (const t of buses) expect(t).toMatch(/ bus, — V$/);
    for (const t of buses) expect(t).toMatch(BUS);
    const said = [...svg.querySelectorAll('title')]
      .map((t) => t.textContent!)
      .filter((t) => !t.startsWith('Voltage ') && !t.includes('\n'));
    // the transformer's rating is no reading, and a breaker's words hold no figure
    for (const t of said) expect(t.replace(/: 1,600 kVA$/, '')).not.toMatch(/\d+\.\d|°C|kW|—/);
    for (const t of titles(svg, 'dg-gn-')) expect(t).toMatch(/^Part \w+$/);
    for (const t of titles(svg, 'dg-supply-')) expect(t).toMatch(/^Part \w+$/);
    expect(titles(svg, 'dg-bus-')).toEqual([]);
  });

  it('puts the voltage of an area with one drop on that wire', () => {
    const svg = draw([site, node('a', 'site', 'area'), node('m', 'a', 'meter')], null);
    const hover = svg.querySelector('[data-testid="dg-gv-a"]')!;
    expect(hover.querySelector('.dg-bus')).toBeNull();
    expect(hover.querySelector('.dg-over')!.getAttribute('d')).toMatch(/^M[\d.]+ [\d.]+V[\d.]+$/);
    expect(hover.querySelector('title')!.textContent).toBe('Bus voltage: avg of 1 meter: 399.0 V');
  });

  it('writes a long area name in two lines, cut, with the whole name on hover', () => {
    const long = 'Production and Finishing Department Block';
    const svg = draw(
      [site, { id: 'a', parent: 'site', kind: 'area', name: long }, node('m', 'a', 'meter')],
      null,
    );
    const lines = [...svg.querySelectorAll('[data-testid="dg-gn-a"] tspan')].map(
      (t) => t.textContent!,
    );
    expect(lines).toHaveLength(2);
    expect(lines[1]).toMatch(/…$/);
    expect(titles(svg, 'dg-gn-')).toEqual([`${long}: 123.4 kW`]);
  });

  it('shows all three rows on every plate of a big plant, at "Fit" and at every zoom step', () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1366);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
    const model = layoutOneLine(twoBranch(2, 20));
    const { container } = render(
      <OneLine
        model={model}
        live={new Map(model.meterDeviceIds.map((id) => [id, on(5)]))}
        badges={new Map()}
        tempC={null}
        names={new Map()}
        voltageAlarms={[]}
        now={0}
        onOpen={() => undefined}
      />,
    );
    const svg = container.querySelector('.dg-svg > svg')!;
    const rows = () => {
      expect(svg.getAttribute('data-plate')).not.toBe('compact');
      const plates = [...svg.querySelectorAll('[data-testid="faceplate"]')];
      expect(plates).toHaveLength(42);
      for (const p of plates)
        expect(
          [...p.querySelectorAll('path[data-row]')].map((r) => r.getAttribute('data-row')),
        ).toEqual(['p', 'i', 'e']);
    };
    const pct = () => container.querySelector('.dg-zoom-pct')!.textContent;
    rows();
    expect(pct()).toBe('100%');
    for (const next of ['125%', '150%', '200%', '250%']) {
      fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
      expect(pct()).toBe(next);
      rows();
    }
  });
});

describe("the owner's design", () => {
  type Spec = Parameters<typeof tree>[0][number];
  const SPECS: Spec[] = [
    { id: 'site', parent: null, kind: 'site' },
    { id: 'grid', parent: 'site', kind: 'supply', name: 'Utility' },
    { id: 'tx', parent: 'grid', kind: 'transformer', name: 'Transformer 1' },
    { id: 'inc', parent: 'tx', kind: 'meter', total: true, name: 'Grid Incomer' },
    { id: 'a', parent: 'tx', kind: 'meter', name: 'Spinning' },
    { id: 'b', parent: 'tx', kind: 'meter', name: 'HVAC' },
    { id: 'solar', parent: 'site', kind: 'supply', name: 'Solar' },
    { id: 'sm', parent: 'solar', kind: 'meter', total: true, name: 'Solar Incomer' },
    { id: 'gen', parent: 'site', kind: 'supply', name: 'Generator' },
    { id: 'gm', parent: 'gen', kind: 'meter', total: true, name: 'Generator meter' },
  ];
  const plant = (rated = true) => {
    const h = tree(SPECS);
    const more: Record<string, object> = {
      grid: rated ? { ratingKv: 11 } : {},
      tx: rated ? { ratingKva: 1600 } : {},
      solar: { supplyType: 'solar' },
      gen: { supplyType: 'generator' },
    };
    return layoutOneLine({ ...h, nodes: h.nodes.map((n) => ({ ...n, ...more[n.id] })) });
  };
  const readings = (genKw = 0, vll = 396) =>
    new Map(
      ['d-inc', 'd-a', 'd-b', 'd-sm', 'd-gm'].map((id) => [
        id,
        on(id === 'd-gm' ? genKw : 100, vll),
      ]),
    );
  const draw = (over: Partial<Parameters<typeof OneLine>[0]> = {}) =>
    setup({ model: plant(), live: readings(), tempC: null, names: new Map(), ...over });
  const svg = () => screen.getByRole('group', { name: 'One-line diagram' });
  const texts = (root: Element) => [...root.querySelectorAll('text')].map((t) => t.textContent!);
  const busNames = () => [...svg().querySelectorAll('.dg-busname')].map((t) => t.textContent);

  /** The plant with a breaker name stored on every node but the site's. */
  const named = (name: (id: string) => string) => {
    const o = plant();
    const nodes = o.source.nodes.map((n) =>
      n.kind === 'site' ? n : { ...n, breakerName: name(n.id) },
    );
    return layoutOneLine({ ...o.source, nodes });
  };
  const NAMES: Record<string, string> = { tx: 'Q1', solar: 'Q2', gen: 'Q3', a: 'Q4', b: 'Q5' };
  const tags = () => [...svg().querySelectorAll('.dg-tag')].map((t) => t.textContent);

  it('writes no name where none is stored, and says only "Breaker"', () => {
    draw();
    const breakers = [...svg().querySelectorAll('.dg-breaker')];
    expect(breakers).toHaveLength(5);
    for (const b of breakers) {
      expect(b.getAttribute('aria-label')).toBe('Breaker: position not monitored');
      expect(b.querySelector('title')!.textContent).toBe('Breaker: position not monitored');
    }
    expect(tags()).toEqual([]);
  });

  it('cuts a long name on the drawing; title and label keep it whole', () => {
    const long = 'WWWWWWWWWWWWWWWW';
    draw({ model: named(() => long) });
    for (const b of svg().querySelectorAll('.dg-breaker'))
      expect(b.getAttribute('aria-label')).toBe(`${long}: position not monitored`);
    expect(tags()).toHaveLength(5);
    // whole where there is room (beside a main breaker), cut beside the two loads' breakers in their slots
    for (const t of tags()) expect(t).toMatch(/^(W{16}|W{2,15}…)$/);
    expect(tags().slice(-2)).toEqual([expect.stringMatching(/…$/), expect.stringMatching(/…$/)]);
  });

  it('says of every breaker only that its position is not monitored, in the drawing and the strip', () => {
    const { container } = draw({ model: named((id) => NAMES[id] ?? '') });
    expect(tags().sort()).toEqual(['Q1', 'Q2', 'Q3', 'Q4', 'Q5']);
    const breakers = [...svg().querySelectorAll('.dg-breaker')];
    // three incomers and two loads
    expect(breakers).toHaveLength(5);
    expect(breakers.map((b) => b.getAttribute('aria-label')).sort()).toEqual(
      [1, 2, 3, 4, 5].map((n) => `Q${n}: position not monitored`),
    );
    for (const b of breakers) {
      expect(b.getAttribute('data-state')).toBe('notMonitored');
      expect(b.getAttribute('role')).toBe('img');
      expect(b.querySelector('title')!.textContent).toBe(b.getAttribute('aria-label'));
    }
    expect(svg().querySelector('.dg-breaker[aria-label^="Q4:"] title')!.textContent).toBe(
      'Q4: position not monitored',
    );
    const strip = container.querySelector('.dg-foot')!;
    expect(strip.querySelector('.dg-key')!.textContent).toContain('Position not monitored');
    // every text, title and label; "Open device page" is what a plate's link does, not a breaker's state
    const said = [svg(), strip].flatMap((root) => [
      root.textContent!,
      ...[...root.querySelectorAll('[aria-label]')].map((e) =>
        e.getAttribute('aria-label')!.replace('Open device page', ''),
      ),
    ]);
    for (const t of said) expect(t).not.toMatch(/closed|\bopen\b/i);
  });

  it.each([0, 300])(
    'says "No status" and "Diesel unknown" of a generator whose meter reads %d kW',
    (kw) => {
      draw({ live: readings(kw) });
      const gen = screen.getByTestId('dg-supply-gen');
      expect([...gen.querySelectorAll('.dg-sub')].map((t) => t.textContent)).toEqual([
        'No status',
        'Diesel unknown',
      ]);
      const art = gen.querySelector('.dg-equipment[data-kind="generator"]')!;
      expect(texts(art)).toEqual(['--']);
      // the lamp is grey: neither running nor off is known
      expect(art.querySelector('circle')!.getAttribute('fill')).toBe('#9aa4ab');
      expect(gen.textContent).not.toMatch(/running|stopped|standby|\boff\b/i);
    },
  );

  it('writes the stored ratings under the supply and the transformer', () => {
    draw();
    const lines = (id: string) =>
      [...screen.getByTestId(id).querySelectorAll('.dg-sub')].map((t) => t.textContent);
    expect(lines('dg-supply-grid')).toEqual(['11 kV']);
    expect(lines('dg-transformer-tx')).toEqual(['1,600 kVA']);
    // solar's kWp is not stored in Setup
    expect(lines('dg-supply-solar')).toEqual([]);
  });

  it('draws nothing for a figure that is not stored', () => {
    draw({ model: plant(false) });
    for (const id of ['dg-supply-grid', 'dg-transformer-tx', 'dg-supply-solar'])
      expect(screen.getByTestId(id).querySelectorAll('.dg-sub')).toHaveLength(0);
    const outside = [...svg().querySelectorAll('.dg-t')].map((t) => t.textContent!);
    expect(outside.filter((t) => /kVA|kWp|kV\b|%/.test(t))).toEqual([]);
  });

  it('titles the bus with its voltage, and with "—" without a reading or on a stale screen', () => {
    const first = draw();
    expect(busNames()).toEqual(['Main LV bus, 396 V']);
    first.unmount();
    const none = draw({ live: new Map() });
    expect(busNames()).toEqual(['Main bus, — V']);
    none.unmount();
    draw({ screenStale: true });
    expect(busNames()).toEqual(['Main bus, — V']);
  });

  it('names each bus after its transformer, without "LV", when there are several', () => {
    const model = layoutOneLine(twoBranch(2, 2));
    setup({ model, live: new Map(model.meterDeviceIds.map((id) => [id, on(5, 396)])) });
    expect(busNames()).toEqual(['Transformer 1 bus, 396 V', 'Transformer 2 bus, 396 V']);
  });

  it('shows dashes, never 0, for an offline meter', () => {
    const live = readings();
    live.set('d-a', off);
    draw({ live });
    const meter = svg().querySelector('.dg-meter[data-device="d-a"]')!;
    const rows = [...meter.querySelectorAll('path[data-row]')];
    expect(rows).toHaveLength(3);
    for (const row of rows) expect(row.getAttribute('d')).toBe(ownerDigits('----').d);
    expect(screen.getByTestId('dg-kw-d-a').textContent).toBe('—');
    const label = meter.querySelector('.dg-hit')!.getAttribute('aria-label')!;
    expect(label).not.toMatch(/\d+(\.\d+)? (kW|A|kWh)\b/);
    expect(meter.querySelector('title')!.textContent).not.toMatch(/\b0(\.0+)? (kW|A|kWh)\b/);
  });
});

/** A diagram that can be given new readings: the props stay, only `live` changes. */
function live1(model: ReturnType<typeof layoutOneLine>, first: LiveMap, screenStale = false) {
  const draw = (live: LiveMap) => (
    <OneLine
      model={model}
      live={live}
      badges={new Map<string, MeterBadge>()}
      tempC={null}
      names={new Map()}
      voltageAlarms={[]}
      now={Date.parse('2026-12-04T00:00:00Z')}
      onOpen={vi.fn()}
      screenStale={screenStale}
    />
  );
  const utils = render(draw(first));
  return { ...utils, read: (live: LiveMap) => utils.rerender(draw(live)) };
}

describe('the voltage arrow of a main meter', () => {
  it('points down after a falling reading and up again after a rising one', () => {
    const at = (v: number): LiveMap => new Map([['d-inc1', on(60, v)]]);
    const { read } = live1(layoutOneLine(twoBranch(1, 1)), at(400));
    const arrow = () => {
      const g = screen.getByTestId('dg-trend-d-inc1');
      return {
        title: g.querySelector('title')!.textContent,
        down: g.classList.contains('down'),
        turned: /scale\(1 -1\)/.test(g.querySelector('.dg-arr')!.getAttribute('transform') ?? ''),
      };
    };
    const rising = { title: 'Voltage rising', down: false, turned: false };
    const falling = { title: 'Voltage falling', down: true, turned: true };
    expect(arrow()).toEqual(rising);
    read(at(390));
    expect(arrow()).toEqual(falling);
    read(at(395));
    expect(arrow()).toEqual(rising);
  });
});

describe('a supply over two transformers', () => {
  it('says the sum of both main meters on hover', () => {
    live1(
      layoutOneLine(twoBranch(2, 1)),
      new Map([
        ['d-inc1', on(60)],
        ['d-inc2', on(40)],
      ]),
    );
    expect(title('dg-supply-sup')).toBe('Utility 11 kV: 100.0 kW');
  });
});

describe('the words under the plates on a screen that is not updating', () => {
  const words = (c: HTMLElement) =>
    [...c.querySelectorAll('.dg-meter .dg-status')].map((t) => t.textContent);

  it('says it under every plate, and not on a fresh screen', () => {
    const model = layoutOneLine(twoBranch(1, 2));
    const live: LiveMap = new Map(model.meterDeviceIds.map((id) => [id, on(5)]));
    const fresh = live1(model, live);
    expect(words(fresh.container)).toEqual([]);
    fresh.unmount();
    const stale = live1(model, live, true);
    expect(words(stale.container)).toHaveLength(model.meterDeviceIds.length);
    for (const w of words(stale.container))
      expect(['Screen not updating', 'Not updating']).toContain(w);
  });
});

describe('loose meters under the site beside buses named after transformers', () => {
  const h = twoBranch(2, 1);
  const loose = {
    ...h,
    nodes: [
      ...h.nodes,
      { ...h.nodes.at(-1)!, id: 'lm', parentId: 'site', name: 'Loose', deviceId: 'd-lm' },
    ],
  };
  const busNames = () => [...document.querySelectorAll('.dg-busname')].map((t) => t.textContent);

  it('are on a bus titled "Supply not set", not "Main LV bus"', () => {
    const model = layoutOneLine(loose);
    const { read } = live1(model, new Map(model.meterDeviceIds.map((id) => [id, on(5, 396)])));
    expect(busNames()).toEqual([
      'Transformer 1 bus, 396 V',
      'Transformer 2 bus, 396 V',
      'Supply not set, 396 V',
    ]);
    read(new Map());
    expect(busNames()).toEqual([
      'Transformer 1 bus, — V',
      'Transformer 2 bus, — V',
      'Supply not set, — V',
    ]);
  });
});

describe('a source that shows no voltage on the common bus', () => {
  const bare = tree([
    { id: 'site', parent: null, kind: 'site' },
    { id: 'u', parent: 'site', kind: 'supply' },
    { id: 'um', parent: 'u', kind: 'meter', total: true },
    { id: 'load', parent: 'u', kind: 'meter' },
    { id: 'pv', parent: 'site', kind: 'supply' },
    { id: 'pvm', parent: 'pv', kind: 'meter', total: true },
    { id: 'gen', parent: 'site', kind: 'supply' },
    { id: 'genm', parent: 'gen', kind: 'meter', total: true },
  ]);
  const types: Record<string, 'solar' | 'generator'> = { pv: 'solar', gen: 'generator' };
  const plant = {
    ...bare,
    nodes: bare.nodes.map((n) => (types[n.id] ? { ...n, supplyType: types[n.id] } : n)),
  };
  const readings = (u: MeterLive, pv: MeterLive, gen: MeterLive): LiveMap =>
    new Map([
      ['d-um', u],
      ['d-pvm', pv],
      ['d-genm', gen],
      ['d-load', on(5, 380)],
    ]);
  const draw = (live: LiveMap) => {
    const model = layoutOneLine(plant);
    expect(model.groups).toHaveLength(1);
    const utils = live1(model, live);
    const bus = () => ({
      name: utils.container.querySelector('.dg-busname')!.textContent,
      hover: title(`dg-bus-${model.groups[0]!.key}`),
    });
    return { ...utils, bus };
  };
  const two = {
    name: 'Main LV bus, 396 V',
    hover: 'Bus voltage: avg of 2 meters: 396.0 V',
  };

  it('is left out of the title and the hover text, and counts again when it starts', () => {
    const stopped = readings(on(60, 396), on(10, 396), on(0, 0));
    const { bus, read } = draw(stopped);
    expect(bus()).toEqual(two);
    read(readings(on(60, 396), on(10, 396), on(20, 399)));
    expect(bus()).toEqual({
      name: 'Main LV bus, 397 V',
      hover: 'Bus voltage: avg of 3 meters: 397.0 V',
    });
    read(stopped);
    expect(bus()).toEqual(two);
  });

  it('is left out at a few volts too, under half of the highest one', () => {
    const { bus } = draw(readings(on(60, 396), on(10, 396), on(0, 3)));
    expect(bus()).toEqual(two);
  });

  it('gives 0 V, not a dash, when every main meter shows 0 and no load shows voltage', () => {
    const dead = { name: 'Main LV bus, 0 V', hover: 'Bus voltage: avg of 3 meters: 0.0 V' };
    const at = (load: MeterLive) =>
      new Map([...readings(on(0, 0), on(0, 0), on(0, 0)), ['d-load', load]]);
    const { bus, read } = draw(at(on(0, 0)));
    expect(bus()).toEqual(dead);
    read(at(off));
    expect(bus()).toEqual(dead);
  });

  it('gives a dash, not 0 V, while a load on the bus shows voltage', () => {
    const { bus } = draw(readings(on(0, 0), on(0, 0), on(0, 0)));
    expect(bus()).toEqual({ name: 'Main bus, — V', hover: 'Bus voltage: not known' });
  });

  it('does not say 0 V while the utility has no reading', () => {
    const { bus, read } = draw(readings(off, on(0, 0), on(0, 0)));
    const unknown = { name: 'Main bus, — V', hover: 'Bus voltage: not known' };
    expect(bus()).toEqual(unknown);
    read(readings({ ...on(60), vll: null }, on(0, 0), on(0, 0)));
    expect(bus()).toEqual(unknown);
    read(readings(off, on(10, 396), on(0, 0)));
    expect(bus()).toEqual({
      name: 'Main LV bus, 396 V',
      hover: 'Bus voltage: avg of 1 meter: 396.0 V',
    });
  });

  it('gives a dash without a reading on a main meter, never the voltage of the loads', () => {
    const { bus } = draw(readings(off, off, off));
    // the load is online: the dash, and not the sentence that no meter is
    expect(bus()).toEqual({ name: 'Main bus, — V', hover: 'Bus voltage: not known' });
  });
});

describe('a source on a bus without a main meter', () => {
  type Spec = Parameters<typeof tree>[0][number];
  const site: Spec = { id: 'site', parent: null, kind: 'site' };
  const supply = (id: string): Spec => ({ id, parent: 'site', kind: 'supply' });
  const meter = (id: string, parent: string, total = false): Spec => ({
    id,
    parent,
    kind: 'meter',
    total,
  });
  /** The plant with these supply types; the readings are of the meters named. */
  const draw = (
    specs: Spec[],
    types: Record<string, 'solar' | 'generator'>,
    live: Record<string, MeterLive>,
  ) => {
    const h = tree(specs);
    const model = layoutOneLine({
      ...h,
      nodes: h.nodes.map((n) => (types[n.id] ? { ...n, supplyType: types[n.id] } : n)),
    });
    const utils = live1(model, new Map(Object.entries(live)));
    const buses = () =>
      [...utils.container.querySelectorAll('.dg-busname')].map((t) => t.textContent);
    return { model, buses };
  };

  it.each([
    ['has no main meter', [] as Spec[]],
    ['has a retired main meter', [{ ...meter('um', 'u', true), retired: true }]],
  ])('never says 0 V when the utility %s and the generator is stopped', (_what, main) => {
    const { model, buses } = draw(
      [site, supply('u'), ...main, meter('load', 'u'), supply('gen'), meter('genm', 'gen', true)],
      { gen: 'generator' },
      { 'd-genm': on(0, 0), 'd-load': on(5, 380) },
    );
    expect(model.groups).toHaveLength(1);
    expect(buses()).toEqual(['Main bus, — V']);
    expect(title(`dg-bus-${model.groups[0]!.key}`)).toBe('Bus voltage: not known');
  });

  it('gives a dash for the total of a supply without a main meter on a shared bus', () => {
    draw(
      [site, supply('u'), meter('load', 'u'), supply('pv'), meter('pvm', 'pv', true)],
      { pv: 'solar' },
      { 'd-load': on(50), 'd-pvm': on(20) },
    );
    expect(title('dg-supply-u')).toBe('u: —');
    expect(title('dg-supply-pv')).toBe('pv: 20.0 kW');
  });

  it('keeps the sum of its loads for a supply that is alone on its bus', () => {
    draw([site, supply('u'), meter('load', 'u')], {}, { 'd-load': on(50) });
    expect(title('dg-supply-u')).toBe('u: 50.0 kW');
  });

  it.each(['solar', 'generator'] as const)(
    "does not give a %s supply the reading of the site's own main meter as its total",
    (type) => {
      draw(
        [site, supply('a'), supply('u'), meter('um', 'u', true), meter('sm', 'site', true)],
        { a: type },
        { 'd-um': on(20), 'd-sm': on(30) },
      );
      expect(title('dg-supply-a')).toBe('a: —');
      expect(title('dg-supply-u')).toBe('u: 20.0 kW');
    },
  );

  it("keeps the site's main meter as the total of a utility", () => {
    draw([site, supply('u'), meter('sm', 'site', true)], {}, { 'd-sm': on(30) });
    expect(title('dg-supply-u')).toBe('u: 30.0 kW');
  });

  it.each(['solar', 'generator'] as const)(
    'does not say that a %s supply without a main meter feeds the loose meters',
    (type) => {
      // solar and generator alone: each has its own bus, and the loose meter stands under the first
      draw(
        [
          site,
          supply('a'),
          meter('own', 'a'),
          supply('b'),
          meter('bm', 'b', true),
          meter('lm', 'site'),
        ],
        { a: type, b: 'generator' },
        { 'd-own': on(10), 'd-bm': on(20), 'd-lm': on(1) },
      );
      expect(title('dg-supply-a')).toBe('a: —');
      expect(title('dg-supply-b')).toBe('b: 20.0 kW');
    },
  );
});

describe('a plate with the focus stays in view', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  /**
   * jsdom has no layout: the area is 300 px wide and `page.h` high (100 less once the alarm navigator has its own
   * row), the plate of the first load stands at `page.x`, `page.y` of the drawing, 130 x 80.
   */
  function stage(keyboard: boolean) {
    const page = { h: 300, x: 250, y: 50, navOver: false, resize: () => {} };
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          page.resize = cb;
        }
        observe() {}
        disconnect() {}
      },
    );
    const flow = () => !!document.querySelector('.dg-nav.flow');
    const height = () => page.h - (flow() ? 100 : 0);
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(300);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(height);
    const rect = (x: number, y: number, w: number, h: number) =>
      ({ left: x, top: y, right: x + w, bottom: y + h, width: w, height: h }) as DOMRect;
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      const area = document.querySelector('.dg-area') as HTMLElement | null;
      if (this.classList.contains('dg-sld-body')) return rect(0, 0, 600, 600);
      if (this.classList.contains('dg-area')) return rect(0, 0, 300, height());
      if (this.classList.contains('dg-nav')) return rect(200, 0, 100, 40);
      if (this.classList.contains('dg-hit') && area) {
        const first = this.closest('[data-device="d-m1-1"]');
        if (first) return rect(page.x - area.scrollLeft, page.y - area.scrollTop, 130, 80);
        // under the navigator, when asked to be
        if (page.navOver) return rect(220, 10, 20, 20);
      }
      return rect(0, 0, 0, 0);
    });
    const real = Element.prototype.matches;
    vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, sel) {
      return sel === ':focus-visible' ? keyboard : real.call(this, sel);
    });
    setup();
    const area = document.querySelector('.dg-area') as HTMLElement;
    const hit = document.querySelector<SVGElement>('[data-device="d-m1-1"] .dg-hit')!;
    return { page, area, focus: () => act(() => hit.focus()) };
  }

  it('brings a partly hidden plate in on keyboard focus, and sets the hover box beside it there', () => {
    const { area, focus } = stage(true);
    focus();
    // the plate ended at 380 of 300
    expect(area.scrollLeft).toBe(80);
    expect(screen.getByRole('tooltip', { hidden: true }).style.top).toBe('50px');
  });

  it('does not move the drawing on a focus by the mouse', () => {
    const { area, focus } = stage(false);
    focus();
    expect([area.scrollLeft, area.scrollTop]).toEqual([0, 0]);
  });

  it('keeps it in view when the card becomes lower', () => {
    const { page, area, focus } = stage(true);
    page.x = 100;
    page.y = 200;
    focus();
    expect(area.scrollTop).toBe(0);
    page.h = 220;
    act(() => page.resize());
    expect(area.scrollTop).toBe(60);
  });

  it('keeps it in view when the alarm navigator takes its own row', () => {
    const { page, area, focus } = stage(true);
    page.x = 100;
    page.y = 200;
    focus();
    expect(document.querySelector('.dg-nav.flow')).toBeNull();
    page.navOver = true;
    fireEvent.scroll(area);
    expect(document.querySelector('.dg-nav.flow')).not.toBeNull();
    expect(area.scrollTop).toBe(80);
  });

  it('leaves a plate that was scrolled out of view where it is', () => {
    const { page, area, focus } = stage(true);
    page.x = 100;
    page.y = 100;
    focus();
    area.scrollTop = 250;
    fireEvent.scroll(area);
    page.h = 220;
    act(() => page.resize());
    expect(area.scrollTop).toBe(250);
  });
});

describe('a zoom keeps the main meter in view', () => {
  afterEach(() => vi.restoreAllMocks());

  /**
   * The area is 300 x 300 px. After "+" the drawing is at 125 % and the first main meter (130 x 80) stands at `from`
   * px; `button` leads to another size, where it stands at `to` px, `wide` px wide; in both less what is scrolled.
   * Returns how far its right side is past the area's after that, and what was scrolled.
   */
  const past = (from: number, to: number, wide = 130, button = '100%', focus = false) => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(300);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(300);
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      const rect = (x: number, y: number, w: number, h: number) =>
        ({ left: x, top: y, right: x + w, bottom: y + h, width: w, height: h }) as DOMRect;
      if (this.classList.contains('dg-area')) return rect(0, 0, 300, 300);
      const scrolled = document.querySelector('.dg-area')!.scrollLeft;
      // a load's plate at the left, where neither zoom moves it
      if (this.classList.contains('dg-hit') && this.closest('[data-device="d-m1-1"]'))
        return rect(20 - scrolled, 150, 60, 80);
      if (!this.classList.contains('dg-hit') || !this.closest('[data-device="d-inc1"]'))
        return rect(0, 0, 0, 0);
      const svg = document.querySelector('.dg-svg > svg')!;
      const size =
        Number(svg.getAttribute('width')) / Number(svg.getAttribute('viewBox')!.split(' ')[2]);
      const before = Math.abs(size - 1.25) < 0.001;
      const left = (before ? from : to) - scrolled;
      return rect(left, 50, before ? 130 : wide, 80);
    });
    const { unmount } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    const plate = document.querySelector<SVGElement>('[data-device="d-m1-1"] .dg-hit')!;
    if (focus) act(() => plate.focus());
    fireEvent.click(screen.getByRole('button', { name: button }));
    const by = document.querySelector('[data-device="d-inc1"] .dg-hit')!;
    const right = by.getBoundingClientRect().right - 300;
    const scrolled = document.querySelector('.dg-area')!.scrollLeft;
    unmount();
    vi.restoreAllMocks();
    return { right, scrolled };
  };

  it('brings it back on "100%" by what was cut, and only one that was wholly in view and fits', () => {
    expect(past(100, 250).right).toBe(0);
    // cut before the zoom: the zoom keeps its own point and nothing more
    const own = past(250, 260).scrolled;
    // still whole after the zoom: not moved either
    expect(past(100, 120).scrolled).toBe(own);
    // wider than the area after the zoom: not moved for it
    expect(past(100, 250, 320).scrolled).toBe(own);
    // "Zoom in" to another size cuts it and does not move it: the middle of the card is what stays
    const plus = past(100, 250, 130, 'Zoom in');
    expect(plus.right).toBeGreaterThan(0);
    expect(plus.scrolled).toBe(past(250, 250, 130, 'Zoom in').scrolled);
  });

  it('leaves it where it is while a plate has the focus: the focused plate is what a zoom keeps', () => {
    // the main meter is cut after "100%" in both; without the focus it is brought back, with it nothing moves for it
    const cutBefore = past(250, 260, 130, '100%', true).scrolled;
    expect(past(100, 250, 130, '100%', true).scrolled).toBe(cutBefore);
    expect(past(100, 250, 130, '100%', true).right).toBeGreaterThan(0);
    expect(past(100, 250).right).toBe(0);
  });
});

describe('meters below the main meter of a bus at 0 V', () => {
  it.each([
    ['inside an area in an area', 'b'],
    ['directly under the utility', 'u'],
  ])('keeps the bus from saying 0 V: a load %s', (_what, parent) => {
    const model = layoutOneLine(
      tree([
        { id: 'site', parent: null, kind: 'site' },
        { id: 'u', parent: 'site', kind: 'supply' },
        { id: 'um', parent: 'u', kind: 'meter', total: true },
        { id: 'a', parent: 'u', kind: 'area' },
        { id: 'am', parent: 'a', kind: 'meter', total: true },
        { id: 'b', parent: 'a', kind: 'area' },
        { id: 'deep', parent, kind: 'meter' },
      ]),
    );
    const live: LiveMap = new Map([
      ['d-um', on(0, 0)],
      ['d-am', on(0, 0)],
      ['d-deep', on(5, 396)],
    ]);
    live1(model, live);
    expect(document.querySelector('.dg-busname')!.textContent).toBe('Main bus, — V');
    expect(title(`dg-bus-${model.groups[0]!.key}`)).toBe('Bus voltage: not known');
  });
});

describe('loose meters in an area under the site', () => {
  it.each([
    ['an area', 'yard'],
    ['an area in an area', 'shed'],
  ])('are not said to be fed by a solar supply without a main meter: %s', (_what, parent) => {
    const h = tree([
      { id: 'site', parent: null, kind: 'site' },
      { id: 'pv', parent: 'site', kind: 'supply' },
      { id: 'yard', parent: 'site', kind: 'area' },
      { id: 'shed', parent: 'yard', kind: 'area' },
      { id: 'lm', parent, kind: 'meter' },
    ]);
    const nodes = h.nodes.map((n) => (n.id === 'pv' ? { ...n, supplyType: 'solar' as const } : n));
    live1(layoutOneLine({ ...h, nodes }), new Map([['d-lm', on(30)]]));
    expect(title('dg-supply-pv')).toBe('pv: —');
  });
});

describe('a main meter at a fraction of a volt', () => {
  const plant = tree([
    { id: 'site', parent: null, kind: 'site' },
    { id: 'u', parent: 'site', kind: 'supply' },
    { id: 'um', parent: 'u', kind: 'meter', total: true },
    { id: 'load', parent: 'u', kind: 'meter' },
  ]);

  it('is not written "0 V" while a load below shows voltage', () => {
    const at = (load: number): LiveMap =>
      new Map([
        ['d-um', on(0, 0.3)],
        ['d-load', on(5, load)],
      ]);
    const model = layoutOneLine(plant);
    const { read } = live1(model, at(396));
    const name = () => document.querySelector('.dg-busname')!.textContent;
    expect(name()).toBe('Main bus, — V');
    expect(title(`dg-bus-${model.groups[0]!.key}`)).toBe('Bus voltage: not known');
    read(at(0.2));
    expect(name()).toBe('Main LV bus, 0 V');
    expect(title(`dg-bus-${model.groups[0]!.key}`)).toBe('Bus voltage: avg of 1 meter: 0.3 V');
  });
});

describe('a bus without a main meter, and an area, at 0 V', () => {
  const plant = tree([
    { id: 'site', parent: null, kind: 'site' },
    { id: 'u', parent: 'site', kind: 'supply' },
    { id: 't', parent: 'u', kind: 'transformer' },
    { id: 'a', parent: 't', kind: 'area' },
    { id: 'am', parent: 'a', kind: 'meter', total: true },
    { id: 'f1', parent: 'a', kind: 'meter' },
    { id: 'f2', parent: 'a', kind: 'meter' },
    { id: 'f3', parent: 't', kind: 'meter' },
  ]);
  const said = (am: number, f: [number, number, number]) => {
    const model = layoutOneLine(plant);
    const live: LiveMap = new Map([
      ['d-am', on(0, am)],
      ['d-f1', on(0, f[0])],
      ['d-f2', on(0, f[1])],
      ['d-f3', on(0, f[2])],
    ]);
    live1(model, live);
    return {
      name: document.querySelector('.dg-busname')!.textContent,
      bus: title(`dg-bus-${model.groups[0]!.key}`)!.split(' · ')[0],
      area: title('dg-gv-a'),
    };
  };
  const unknown = 'Bus voltage: not known';

  it("does not say 0 V while the area's own meter reads 396 V", () => {
    expect(said(396, [0, 0, 0])).toEqual({ name: 'Main bus, — V', bus: unknown, area: unknown });
  });

  it('takes the one feeder that reads: those under half of it are left out', () => {
    const one = 'Bus voltage: avg of 1 meter: 0.6 V';
    expect(said(0, [0.6, 0, 0])).toEqual({ name: 'Main LV bus, 1 V', bus: one, area: one });
  });

  it('says 0 V when every meter reads 0', () => {
    expect(said(0, [0, 0, 0])).toEqual({
      name: 'Main LV bus, 0 V',
      bus: 'Bus voltage: avg of 3 meters: 0.0 V',
      area: 'Bus voltage: avg of 2 meters: 0.0 V',
    });
  });
});

describe('"no meter online" with a meter online', () => {
  const unknown = 'Bus voltage: not known';
  const none = 'Bus voltage: no meter online';
  const said = (main: MeterLive | null, am: MeterLive, f: MeterLive) => {
    const model = layoutOneLine(
      tree([
        { id: 'site', parent: null, kind: 'site' },
        { id: 'u', parent: 'site', kind: 'supply' },
        ...(main ? [{ id: 'um', parent: 'u', kind: 'meter' as const, total: true }] : []),
        { id: 'a', parent: 'u', kind: 'area' },
        { id: 'am', parent: 'a', kind: 'meter', total: true },
        { id: 'f1', parent: 'a', kind: 'meter' },
      ]),
    );
    const { unmount } = live1(
      model,
      new Map([...(main ? ([['d-um', main]] as const) : []), ['d-am', am], ['d-f1', f]]),
    );
    const out = [title(`dg-bus-${model.groups[0]!.key}`)!.split(' · ')[0], title('dg-gv-a')];
    unmount();
    return out;
  };

  it.each([396, 0])(
    'is not said while the area meter reads %i V and its feeder is offline',
    (v) => {
      expect(said(null, on(0, v), off)).toEqual([unknown, unknown]);
    },
  );

  it('is not said of a bus whose main meter is offline while a load is online', () => {
    expect(said(off, off, on(5, 396))[0]).toBe(unknown);
  });

  const mute: MeterLive = { ...on(5), vll: null };

  it.each([
    ['with a main meter', mute],
    ['without a main meter', null],
  ])('is not said where every meter is online and sends no voltage: a bus %s', (_what, main) => {
    expect(said(main, mute, mute)).toEqual([unknown, unknown]);
    // the same drawing once more, to read its title and plates
    const model = layoutOneLine(
      tree([
        { id: 'site', parent: null, kind: 'site' },
        { id: 'u', parent: 'site', kind: 'supply' },
        ...(main ? [{ id: 'um', parent: 'u', kind: 'meter' as const, total: true }] : []),
        { id: 'a', parent: 'u', kind: 'area' },
        { id: 'am', parent: 'a', kind: 'meter', total: true },
        { id: 'f1', parent: 'a', kind: 'meter' },
      ]),
    );
    const { container } = live1(
      model,
      new Map(model.meterDeviceIds.map((id) => [id, mute] as const)),
    );
    expect(container.querySelector('.dg-busname')!.textContent).toBe('Main bus, — V');
    const states = [...container.querySelectorAll('[data-testid="faceplate"]')].map((p) =>
      p.getAttribute('data-state'),
    );
    expect(states).toEqual(model.meterDeviceIds.map(() => 'live'));
  });

  it('is not said where one meter is online without a voltage and the rest are offline', () => {
    expect(said(off, off, mute)).toEqual([unknown, unknown]);
    expect(said(mute, off, off)[0]).toBe(unknown);
    expect(said(null, mute, off)).toEqual([unknown, unknown]);
  });

  it('stays where really no meter is online', () => {
    expect(said(null, off, off)).toEqual([none, none]);
    expect(said(off, off, off)).toEqual([none, none]);
  });
});

describe('a total with a meter that gives nothing', () => {
  const two = tree([
    { id: 'site', parent: null, kind: 'site' },
    { id: 'u', parent: 'site', kind: 'supply', name: 'Grid' },
    { id: 't1', parent: 'u', kind: 'transformer', name: 'Transformer 1' },
    { id: 't2', parent: 'u', kind: 'transformer', name: 'Transformer 2' },
    { id: 'a', parent: 't1', kind: 'area', name: 'Spinning' },
    { id: 'w', parent: 'a', kind: 'meter', name: 'Winder' },
    { id: 'r', parent: 'a', kind: 'meter', name: 'Ring frame' },
    { id: 'b', parent: 't2', kind: 'area', name: 'Weaving' },
    { id: 'l', parent: 'b', kind: 'meter', name: 'Loom' },
  ]);
  const without = tree([
    { id: 'site', parent: null, kind: 'site' },
    { id: 'u', parent: 'site', kind: 'supply', name: 'Grid' },
    { id: 't1', parent: 'u', kind: 'transformer', name: 'Transformer 1' },
    { id: 't2', parent: 'u', kind: 'transformer', name: 'Transformer 2' },
    { id: 'w', parent: 't1', kind: 'meter', name: 'Winder' },
  ]);
  const said = (plant: typeof two, meters: [string, MeterLive][]) => {
    const model = layoutOneLine(plant);
    const { unmount } = live1(model, new Map(meters));
    const made = {
      supply: title('dg-supply-u'),
      area: plant === two ? title('dg-gn-a') : undefined,
      sums: model.groups.map((g) => title(`dg-bus-${g.key}`)!.split(' · ')[1]),
    };
    unmount();
    return made;
  };
  const all = (winder: MeterLive, ring = on(20), loom = on(5)): [string, MeterLive][] => [
    ['d-w', winder],
    ['d-r', ring],
    ['d-l', loom],
  ];

  it('is a dash that names the one meter, for a supply, an area and a bus', () => {
    expect(said(two, all(on(10)))).toEqual({
      supply: 'Grid: 35.0 kW',
      area: 'Spinning: 30.0 kW',
      sums: ['Sum: 30.0 kW', 'Sum: 5.0 kW'],
    });
    // offline, or online without a kW reading
    for (const winder of [off, { ...on(0), kw: null }])
      expect(said(two, all(winder))).toEqual({
        supply: 'Grid: — kW (no reading from Winder)',
        area: 'Spinning: — kW (no reading from Winder)',
        sums: ['Sum: — kW (no reading from Winder)', 'Sum: 5.0 kW'],
      });
  });

  it('counts the meters where several give nothing', () => {
    expect(said(two, all(off, on(20), off))).toEqual({
      supply: 'Grid: — kW (no reading from 2 of 3 meters)',
      area: 'Spinning: — kW (no reading from Winder)',
      sums: ['Sum: — kW (no reading from Winder)', 'Sum: — kW (no reading from Loom)'],
    });
  });

  it('is a dash where a transformer of the supply has no meter at all', () => {
    expect(said(without, [['d-w', on(10)]]).supply).toBe('Grid: — kW (no meter on Transformer 2)');
    expect(said(without, [['d-w', on(10)]]).sums).toContain('Sum: 10.0 kW');
  });

  it("keeps the utility's total from its own main meter while feeders are lost", () => {
    const fed = tree([
      { id: 'site', parent: null, kind: 'site' },
      { id: 'u', parent: 'site', kind: 'supply', name: 'Grid' },
      { id: 'um', parent: 'u', kind: 'meter', total: true, name: 'Main' },
      { id: 'w', parent: 'u', kind: 'meter', name: 'Winder' },
    ]);
    const model = layoutOneLine(fed);
    const { read } = live1(
      model,
      new Map([
        ['d-um', on(60)],
        ['d-w', off],
      ]),
    );
    expect(title('dg-supply-u')).toBe('Grid: 60.0 kW');
    read(new Map([['d-um', off]]));
    expect(title('dg-supply-u')).toBe('Grid: — kW (no reading from Main)');
  });
});

describe('OneLine voltage alarm arrows', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.documentElement.scrollTop = 0;
  });

  const alarm = (id: string, device: string, startedAt: string): AlarmDto => ({
    id,
    siteId: 's',
    ruleId: null,
    kind: 'voltage_ln',
    deviceId: device,
    priority: 'high',
    state: 'active',
    startedAt,
    clearedAt: null,
    peakValue: 200,
    lastValue: 200,
    threshold: 207,
    unit: 'V',
    tagKey: 'v_ln_avg',
    direction: 'low',
    detail: { message: 'Voltage L-N low' },
    acknowledgedAt: null,
    acknowledgedBy: null,
    ackNote: null,
  });
  const newest = alarm('a', 'd-m1-1', '2026-12-03T16:00:00Z');
  const older = alarm('b', 'd-m1-2', '2026-12-03T15:00:00Z');
  const model = layoutOneLine(twoBranch(1, 3));
  const view = (voltageAlarms: AlarmDto[]) => (
    <OneLine
      model={model}
      live={new Map()}
      badges={new Map()}
      tempC={null}
      names={new Map()}
      voltageAlarms={voltageAlarms}
      now={Date.parse('2026-12-03T17:00:00Z')}
      onOpen={() => undefined}
    />
  );
  const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
  const count = () => screen.getByTestId('dg-nav').querySelector('.dg-nav-cnt')!.textContent;
  const marked = () => document.querySelector('.dg-meter.hl')!.getAttribute('data-device');

  it('keeps the alarm chosen with an arrow when a newer one arrives', () => {
    const { rerender } = render(view([newest, older]));
    press('Older voltage alarm');
    expect(marked()).toBe('d-m1-2');
    rerender(view([alarm('c', 'd-m1-3', '2026-12-03T16:30:00Z'), newest, older]));
    expect(marked()).toBe('d-m1-2');
    expect(count()).toContain('Alarm 3 of 3');
    // the chosen alarm has left the list: the one now in the place of the last press, or the last one
    rerender(view([newest]));
    expect(marked()).toBe('d-m1-1');
    expect(count()).toContain('Alarm 1 of 1');
  });

  it('takes a newer alarm again once an arrow is back at the newest', () => {
    const { rerender } = render(view([newest, older]));
    press('Older voltage alarm');
    press('Newer voltage alarm');
    rerender(view([alarm('c', 'd-m1-3', '2026-12-03T16:30:00Z'), newest, older]));
    expect(marked()).toBe('d-m1-3');
    expect(count()).toContain('Alarm 1 of 3');
  });

  it('shows the newest while nobody has pressed an arrow', () => {
    const { rerender } = render(view([older]));
    rerender(view([newest, older]));
    expect(marked()).toBe('d-m1-1');
  });

  it('scrolls the page to the marked meter for a press only, not for a later redraw', () => {
    let height = 600;
    let resize = () => undefined as void;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          resize = cb;
        }
        observe() {}
        disconnect() {}
      },
    );
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => height);
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000);
    // every plate stands far below the window
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      const top = this.classList.contains('dg-meter') ? 5000 : 0;
      return { top, bottom: top && top + 100, left: 0, right: 100 } as DOMRect;
    });
    const { rerender } = render(view([newest, older]));
    press('Older voltage alarm');
    expect(document.documentElement.scrollTop).toBeGreaterThan(0);
    // the person scrolls away; then the card changes its height, and a new alarm comes
    document.documentElement.scrollTop = 0;
    height = 500;
    act(() => resize());
    rerender(view([alarm('c', 'd-m1-3', '2026-12-03T16:30:00Z'), newest, older]));
    expect(document.documentElement.scrollTop).toBe(0);
  });
});
