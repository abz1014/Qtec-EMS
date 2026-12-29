import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AlarmDto } from '@qtech-ems/contracts';
import { layoutOneLine, SRC_MAX, M } from './layout';
import type { LiveMap, MeterBadge, MeterLive } from './model';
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
    />,
  );
  return { ...utils, onOpen };
}

describe('OneLine', () => {
  it('gives live kW on the plates, the area sum and the bus voltage over online meters on hover', () => {
    setup();
    expect(screen.getByTestId('dg-kw-d-m1-1').textContent).toBe('10.0 kW');
    expect(screen.getByTestId('dg-kw-d-m1-3').textContent).toBe('—');
    expect(screen.getByTestId('dg-kw-d-inc1').textContent).toBe('60.0 kW');
    // area: 10 + 20 (the offline meter adds nothing); bus V = (399 + 401) / 2 over the 2 online meters
    expect(title('dg-gn-a1')).toBe('Area 1: 30.0 kW');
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
    expect(title('dg-gn-a1')).toBe('Area 1: —');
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
    expect([...dead.querySelectorAll('path[data-row]')].map((p) => p.getAttribute('fill'))).toEqual(
      Array(dead.querySelectorAll('path[data-row]').length).fill('#7C8B8F'),
    );
    expect(screen.getByTestId('dg-kw-d-m1-3').textContent).toBe('—');
    const plate = container.querySelector('.dg-meter[data-device="d-m1-1"]')!;
    expect(plate.classList.contains('off')).toBe(false);
    expect(plate.querySelector('[data-part="badge"]')?.textContent).toBe('H');
    expect(dead.querySelector('[data-part="badge"]')).toBeNull();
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
    expect(tip.textContent).toContain('Power 10.0 kW');
    expect(tip.textContent).toContain('Voltage L-L 399.0 V');
    expect(tip.textContent).toContain('Current 12.3 A');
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
    expect(newer.disabled).toBe(true);
    fireEvent.click(older);
    expect(nav.textContent).toContain('Alarm 2 of 2');
    expect(nav.textContent).toContain('(not on diagram)');
    expect(container.querySelector('.dg-meter.hl')).toBeNull();
    expect(older.disabled).toBe(true);
    fireEvent.click(newer);
    expect(nav.textContent).toContain('Most Recent');
  });

  it('navigator with no voltage alarms', () => {
    setup();
    expect(screen.getByTestId('dg-nav').textContent).toContain('No voltage alarms');
    expect(
      (screen.getByRole('button', { name: 'Older voltage alarm' }) as HTMLButtonElement).disabled,
    ).toBe(true);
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

  it('opens on "Fit", never under 0.85', () => {
    card(100, 100);
    setup({ model });
    expect(width()).toBe(at(0.85));
    expect(svg().getAttribute('data-plate')).toBe('diagram');
    expect(button('Fit').getAttribute('aria-pressed')).toBe('true');
    expect(button('Zoom out').getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(button('Zoom out'));
    expect(width()).toBe(at(0.85));
  });

  it('opens with the supply in view when the card is too narrow for the whole tree', () => {
    card(300, 600);
    setup({ model });
    const main = model.branches[0]!;
    const area = document.querySelector('.dg-area')!;
    expect(area.scrollLeft).toBeCloseTo(main.cxI * 0.85 - 150, 0);
  });

  it('"Fit" uses the card, up to 1.25', () => {
    card(10_000, 10_000);
    setup({ model });
    expect(width()).toBe(at(1.25));
    expect(pct()).toContain('125%');
  });

  it('plus, minus, "100%" and "Fit" change the size and the look of the plates', () => {
    card(100, 100);
    setup({ model });
    fireEvent.click(button('Zoom in'));
    expect(width()).toBe(at(1));
    fireEvent.click(button('100%'));
    expect(width()).toBe(at(1));
    expect(button('100%').getAttribute('aria-pressed')).toBe('true');
    expect(svg().getAttribute('data-plate')).toBe('diagram');
    fireEvent.click(button('Zoom in'));
    fireEvent.click(button('Zoom in'));
    expect(width()).toBe(at(1.5));
    expect(svg().getAttribute('data-plate')).toBe('full');
    fireEvent.click(button('Zoom in'));
    fireEvent.click(button('Zoom in'));
    expect(width()).toBe(at(2));
    expect(button('Zoom in').getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(button('Zoom out'));
    expect(width()).toBe(at(1.5));
    fireEvent.click(button('Fit'));
    expect(width()).toBe(at(0.85));
  });

  it('works by keyboard (+ - 0) from the diagram, and leaves the browser shortcuts alone', () => {
    card(100, 100);
    const { container } = setup({ model });
    const region = screen.getByRole('region', { name: /plus and minus keys zoom/ });
    expect(region.getAttribute('tabindex')).toBe('0');
    fireEvent.keyDown(region, { key: '+' });
    expect(width()).toBe(at(1));
    fireEvent.keyDown(container.querySelector('.dg-meter[data-device]')!, { key: '=' });
    expect(width()).toBe(at(1.25));
    fireEvent.keyDown(region, { key: '-' });
    expect(width()).toBe(at(1));
    fireEvent.keyDown(region, { key: '-' });
    expect(width()).toBe(at(0.85));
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
      model.branches[0]!.cxI - M.plateW / 2,
      M.incomerTop,
      M.plateW,
      M.plateH,
    ]);
    const ring = meter.querySelector('.dg-ring')!;
    expect(at(ring, 'width')).toBe(M.plateW + 6);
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
  const FIGURE = /kW|kVA|°C|\d\s*V\b|—/;
  const titles = (svg: Element, testId: string) =>
    [...svg.querySelectorAll(`[data-testid^="${testId}"] title`)].map((t) => t.textContent!);

  it.each(cases)('%s, %s temperature: figures on hover only', (_what, _with, spec, temp) => {
    const svg = draw(spec, temp);
    expect(written(svg).filter((t) => FIGURE.test(t))).toEqual([]);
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
    expect(written(svg).filter((t) => FIGURE.test(t))).toEqual([]);
    const said = [...svg.querySelectorAll('title')]
      .map((t) => t.textContent!)
      .filter((t) => !t.startsWith('Voltage ') && !t.includes('\n'));
    // the transformer's rating is no reading
    for (const t of said) expect(t.replace(/: 1,600 kVA$/, '')).not.toMatch(/\d+\.\d|°C|kW|—/);
    for (const t of titles(svg, 'dg-gn-')) expect(t).toMatch(/^Part \w+$/);
    for (const t of titles(svg, 'dg-supply-')) expect(t).toMatch(/^Part \w+$/);
    expect(titles(svg, 'dg-bus-')).toEqual([]);
  });

  it('puts the voltage of an area with one drop on that wire', () => {
    const svg = draw([site, node('a', 'site', 'area'), node('m', 'a', 'meter')], null);
    const hover = svg.querySelector('[data-testid="dg-gv-a"]')!;
    expect(hover.querySelector('.dg-bus')).toBeNull();
    expect(hover.querySelector('.dg-over')!.getAttribute('d')).toMatch(/^M[\d.]+ \d+V\d+$/);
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
    expect(pct()).toBe('85%');
    for (const next of ['100%', '125%', '150%', '200%']) {
      fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
      expect(pct()).toBe(next);
      rows();
    }
  });
});
