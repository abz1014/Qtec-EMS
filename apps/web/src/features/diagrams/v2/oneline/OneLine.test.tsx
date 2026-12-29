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
  it('shows live kW, the area sum and the bus voltage averaged over online meters', () => {
    setup();
    expect(screen.getByTestId('dg-kw-d-m1-1').textContent).toBe('10.0 kW');
    expect(screen.getByTestId('dg-kw-d-m1-3').textContent).toBe('—');
    expect(screen.getByTestId('dg-kw-d-inc1').textContent).toBe('60.0 kW');
    // area: 10 + 20 (the offline meter adds nothing); bus V = (399 + 401) / 2 over the 2 online meters
    expect(screen.getByTestId('dg-gkw-a1').textContent).toBe('30.0 kW');
    const gv = screen.getByTestId('dg-gv-a1');
    expect(gv.textContent).toBe('400.0 V');
    expect(gv.parentElement!.querySelector('title')?.textContent).toBe(
      'Bus voltage: avg of 2 meters',
    );
    expect(screen.getByTestId('dg-bus-sup/x1').textContent).toContain('400.0 V');
    // the incomer's plate shows its power: it is not written a second time at the bus
    expect(screen.getByTestId('dg-bus-sup/x1').textContent).not.toContain('kW');
  });

  it('shows a dash for an area with no online meter and omits the temperature when unknown', () => {
    setup({
      live: new Map([
        ['d-inc1', on(60)],
        ['d-m1-1', off],
        ['d-m1-2', off],
        ['d-m1-3', off],
      ]),
      tempC: null,
    });
    expect(screen.getByTestId('dg-gkw-a1').textContent).toBe('—');
    expect(screen.getByTestId('dg-gv-a1').textContent).toBe('—');
    expect(screen.queryByTestId('dg-temp')).toBeNull();
  });

  it('shows the utility temperature and the transformer', () => {
    setup();
    expect(screen.getByTestId('dg-temp').textContent).toBe('19 °C');
    expect(screen.getByTestId('dg-transformer-x1').textContent).toContain('Transformer 1');
    expect(screen.getByTestId('dg-supply-sup').textContent).toContain('Utility 11 kV');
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
      expect(block.querySelector('title')?.textContent).toBe(`${long} ${id}`);
    }
  });

  it('gives a short utility or transformer name no extra title', () => {
    setup();
    expect(screen.getByTestId('dg-supply-sup').querySelector('title')).toBeNull();
    expect(screen.getByTestId('dg-transformer-x1').querySelector('title')).toBeNull();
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

  it('opens on "Fit", never under 0.6', () => {
    card(100, 100);
    setup({ model });
    expect(width()).toBe(at(0.6));
    expect(svg().getAttribute('data-plate')).toBe('compact');
    expect(button('Fit').getAttribute('aria-pressed')).toBe('true');
    expect(button('Zoom out').getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(button('Zoom out'));
    expect(width()).toBe(at(0.6));
  });

  it('opens with the supply in view when the card is too narrow for the whole tree', () => {
    card(300, 600);
    setup({ model });
    const main = model.branches[0]!;
    const area = document.querySelector('.dg-area')!;
    expect(area.scrollLeft).toBeCloseTo(main.cxI * 0.6 - 150, 0);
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
    expect(width()).toBe(at(0.8));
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
    expect(width()).toBe(at(0.6));
  });

  it('works by keyboard (+ - 0) from the diagram, and leaves the browser shortcuts alone', () => {
    card(100, 100);
    const { container } = setup({ model });
    const region = screen.getByRole('region', { name: /plus and minus keys zoom/ });
    expect(region.getAttribute('tabindex')).toBe('0');
    fireEvent.keyDown(region, { key: '+' });
    expect(width()).toBe(at(0.8));
    fireEvent.keyDown(container.querySelector('.dg-meter[data-device]')!, { key: '=' });
    expect(width()).toBe(at(1));
    fireEvent.keyDown(region, { key: '-' });
    expect(width()).toBe(at(0.8));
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
