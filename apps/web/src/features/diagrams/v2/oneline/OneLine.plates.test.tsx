import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ShiftEnergy } from '@/shared/api/shiftEnergy';
import { layoutOneLine, M } from './layout';
import type { LeadingAlarm, MeterLive } from './model';
import { OneLine, type OneLineProps } from './OneLine';
import { tree, twoBranch } from './testTree';

const drawn = vi.hoisted(() => ({ names: [] as string[] }));
vi.mock('@/design/faceplate', async (original) => {
  const real = await original<typeof import('@/design/faceplate')>();
  return {
    ...real,
    // counts the plates that are drawn again
    MeterFaceplate: (props: Parameters<typeof real.MeterFaceplate>[0]) => {
      drawn.names.push(props.name);
      return <real.MeterFaceplate {...props} />;
    },
  };
});

const on = (kw: number): MeterLive => ({
  online: true,
  lastSeen: '2026-12-29T09:00:00Z',
  kw,
  vll: 400,
  iAvg: 12.3,
  pf: 0.91,
});

const base = (over: Partial<OneLineProps> = {}): OneLineProps => ({
  model: layoutOneLine(twoBranch(1, 3)),
  live: new Map([
    ['d-inc1', on(60)],
    ['d-m1-1', on(10)],
    ['d-m1-2', on(20)],
    ['d-m1-3', on(30)],
  ]),
  badges: new Map(),
  tempC: null,
  names: new Map([['d-m1-1', 'Load 1.1']]),
  voltageAlarms: [],
  now: Date.parse('2026-12-29T09:00:00Z'),
  onOpen: () => undefined,
  ...over,
});

const meter = (root: ParentNode, id: string) =>
  root.querySelector<SVGGElement>(`.dg-meter[data-device="${id}"]`)!;
const unit = (root: ParentNode, id: string) =>
  meter(root, id).querySelector('[data-testid="faceplate"]')!;

afterEach(() => {
  vi.restoreAllMocks();
  drawn.names.length = 0;
});

describe('faceplates in the one-line (FP-5)', () => {
  it('takes the compact, diagram and full look from the width of the plate on screen', () => {
    const { container } = render(<OneLine {...base()} />);
    const look = () => unit(container, 'd-m1-1').getAttribute('data-size');
    const scaled = () => unit(container, 'd-m1-1').parentElement!.getAttribute('transform');
    expect(look()).toBe('diagram');
    for (let i = 0; i < 4; i += 1)
      fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }));
    expect(look()).toBe('compact');
    expect(scaled()).not.toContain('scale');
    for (let i = 0; i < 5; i += 1) fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(look()).toBe('full');
    expect(scaled()).toContain(`scale(${M.plateW / 400})`);
  });

  it('keeps the names outside the plates at 11 px or more at every zoom', () => {
    const { container } = render(<OneLine {...base()} />);
    const svg = container.querySelector<SVGSVGElement>('.dg-svg > svg')!;
    const units = Number(svg.getAttribute('viewBox')!.split(' ')[2]);
    const px = () =>
      parseFloat(svg.style.getPropertyValue('--dg-name')) *
      (Number(svg.getAttribute('width')) / units);
    for (let i = 0; i < 4; i += 1) {
      fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }));
      expect(px()).toBeGreaterThanOrEqual(10.99);
    }
  });

  it('writes the name of the incomer on its plate only', () => {
    const { container } = render(<OneLine {...base()} />);
    const outside = [...container.querySelectorAll('.dg-t')].map((t) => t.textContent);
    expect(outside).not.toContain('Incomer 1');
    expect(unit(container, 'd-inc1').textContent).toContain('Incomer 1');
    // a load's name is on its plate too; only areas, the utility and the transformer are named outside
    expect(outside).not.toContain('Load 1.1');
    expect(unit(container, 'd-m1-1').textContent).toContain('Load 1.1');
  });

  it('shows the hover box on keyboard focus, with the energy and the shift', () => {
    const energy: ShiftEnergy = {
      shift: { name: 'A', start: Date.parse('2026-12-29T01:00:00Z'), end: 0 },
      byDevice: new Map([['d-m1-1', { kwh: 2884.15, coverage: 1, partial: false }]]),
      state: 'ready',
    };
    const { container } = render(<OneLine {...base({ energy })} />);
    const tip = screen.getByRole('tooltip', { hidden: true });
    fireEvent.focus(meter(container, 'd-m1-1'));
    expect(tip.textContent).toContain('Status Live');
    expect(tip.textContent).toContain('Energy this shift 2,884.2 kWh');
    expect(tip.textContent).toContain('Shift A since 06:00');
    fireEvent.blur(meter(container, 'd-m1-1'));
    expect(tip.textContent).toBe('');
  });

  const tipOf = (props: Partial<OneLineProps>) => {
    const { container } = render(<OneLine {...base(props)} />);
    fireEvent.focus(meter(container, 'd-m1-1'));
    const tip = screen.getByRole('tooltip', { hidden: true });
    const line = (start: string) =>
      [...tip.querySelectorAll('div')]
        .map((d) => d.textContent!)
        .filter((t) => t.startsWith(start));
    return { line, text: tip.textContent! };
  };

  it.each([
    ['partial', 2884.15, 'Energy this shift 2,884.2 kWh, partial'],
    ['partial without a value', null, 'Energy this shift —'],
  ])('writes the energy of a %s shift in the hover box as the plate says it', (_c, kwh, said) => {
    const energy: ShiftEnergy = {
      shift: null,
      byDevice: new Map([['d-m1-1', { kwh, coverage: 0.82, partial: true }]]),
      state: 'ready',
    };
    expect(tipOf({ energy }).line('Energy this')).toEqual([said]);
  });

  const alarmed = (over: Partial<LeadingAlarm> = {}): OneLineProps['badges'] =>
    new Map([
      [
        'd-m1-1',
        {
          priority: 'high',
          letter: 'H',
          count: 1,
          lead: {
            id: 'a',
            priority: 'high',
            message: 'Average current high',
            ruleType: 'threshold',
            tagKey: 'i_avg',
            direction: 'high',
            state: 'active',
            acknowledged: false,
            startedAt: '2026-12-29T08:00:00Z',
            lastValue: 636,
            peakValue: 640,
            threshold: 600,
            unit: 'A',
            ...over,
          },
        },
      ],
    ]);
  const current: MeterLive = { ...on(10), iAvg: 636, currents: { i_avg: 636 } };
  const gone: MeterLive = { ...current, online: false, lastSeen: '2026-12-29T08:47:00Z' };
  // a limit nobody is above: an alarm on current that is not a high-current one
  const normal = { threshold: null };
  const ended = { state: 'cleared' as const };
  const lost = 'Status Comm lost since 13:47';
  const stale = 'Status Screen not updating';
  const named = ['Alarm Average current high'];

  it.each([
    ['a normal live alarm', current, normal, false, 'Status Average current high', []],
    ['a live overcurrent', current, {}, false, 'Status Overcurrent 106%', named],
    ['an ended alarm', current, ended, false, 'Status Ended, not acknowledged', named],
    ['no data and a normal alarm', gone, normal, false, lost, named],
    ['no data and a high-current alarm', gone, {}, false, lost, named],
    [
      'no data and an ended alarm',
      gone,
      ended,
      false,
      lost,
      ['Alarm Average current high, ended, not acknowledged'],
    ],
    ['a stale screen and an alarm', current, {}, true, stale, named],
  ])('names the alarm once in the hover box: %s', (_c, l, over, screenStale, status, alarm) => {
    const tip = tipOf({
      live: new Map([['d-m1-1', l]]),
      badges: alarmed(over),
      screenStale,
    });
    expect(tip.line('Status')).toEqual([status]);
    expect(tip.line('Alarm ')).toEqual(alarm);
    expect(tip.text.split('Average current high').length - 1).toBe(1);
  });

  it('says what is live in the footer', () => {
    const { container } = render(<OneLine {...base()} />);
    expect(container.querySelector('.dg-foot')!.textContent).toBe(
      'Power and current are live. Energy this shift is updated about every 5 minutes.',
    );
  });

  it('draws again only the plate whose values changed', () => {
    const props = base({ model: layoutOneLine(twoBranch(2, 100)) });
    const live = new Map(props.model.meterDeviceIds.map((id) => [id, on(5)]));
    const { rerender } = render(<OneLine {...props} live={live} />);
    expect(drawn.names).toHaveLength(202);
    drawn.names.length = 0;
    // a new map with the same values: nothing is drawn again
    rerender(<OneLine {...props} live={new Map(live)} now={props.now + 30_000} />);
    expect(drawn.names).toEqual([]);
    rerender(<OneLine {...props} live={new Map([...live, ['d-m2-7', on(6)]])} />);
    expect(drawn.names).toEqual(['Load 2.7']);
  });

  it('two meters below each other: each plate has its own reading, the sum is not doubled', () => {
    const h = tree([
      { id: 'site', parent: null, kind: 'site' },
      { id: 'a', parent: 'site', kind: 'area', name: 'Spinning' },
      { id: 'at', parent: 'a', kind: 'meter', total: true },
      { id: 'f', parent: 'a', kind: 'area', name: 'Ring' },
      { id: 'm1', parent: 'f', kind: 'meter' },
      { id: 'm2', parent: 'f', kind: 'meter' },
    ]);
    const { container } = render(
      <OneLine
        {...base({
          model: layoutOneLine(h),
          live: new Map([
            ['d-at', on(100)],
            ['d-m1', on(30)],
            ['d-m2', on(40)],
          ]),
        })}
      />,
    );
    const kw = (id: string) => screen.getByTestId(`dg-kw-${id}`).textContent;
    expect([kw('d-at'), kw('d-m1'), kw('d-m2')]).toEqual(['100.0 kW', '30.0 kW', '40.0 kW']);
    expect(screen.getByTestId('dg-gkw-f').textContent).toBe('70.0 kW');
    // the area with its own meter shows its name and that meter's figure, not a sum with what is below
    expect(container.querySelector('.dg-gn')!.textContent).toBe('Spinning');
    expect(screen.getByTestId('dg-gkw-a').textContent).toBe('100.0 kW');
    expect(screen.getByTestId('dg-bus-site').textContent).toContain('100.0 kW');
  });

  it('with a retired or missing main meter there is no incomer plate, the sum stays as text', () => {
    for (const retired of [true, false]) {
      const h = tree([
        { id: 'site', parent: null, kind: 'site' },
        ...(retired
          ? [
              {
                id: 'inc',
                parent: 'site',
                kind: 'meter' as const,
                total: true,
                retired: true,
              },
            ]
          : []),
        { id: 'm1', parent: 'site', kind: 'meter' },
        { id: 'm2', parent: 'site', kind: 'meter' },
      ]);
      const { container, unmount } = render(
        <OneLine
          {...base({
            model: layoutOneLine(h),
            live: new Map([
              ['d-m1', on(30)],
              ['d-m2', on(40)],
            ]),
          })}
        />,
      );
      expect(container.querySelectorAll('.dg-meter[data-device]')).toHaveLength(2);
      expect(screen.getByTestId('dg-bus-site').textContent).toContain('70.0 kW');
      unmount();
    }
  });

  it('the voltage alarm box leaves the diagram when a plate is, or scrolls, under it', () => {
    let plateLeft = 2000;
    const rect = (x: number, y: number, w: number, h: number) =>
      ({ left: x, top: y, right: x + w, bottom: y + h, width: w, height: h }) as DOMRect;
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      if (this.classList.contains('dg-nav')) return rect(700, 0, 270, 90);
      if (this.classList.contains('dg-area')) return rect(0, 0, 1000, 600);
      if (this.classList.contains('dg-hit')) return rect(plateLeft, 40, 150, 100);
      return rect(0, 0, 0, 0);
    });
    const { container } = render(<OneLine {...base()} />);
    const box = screen.getByTestId('dg-nav');
    // out of the visible part of the diagram: nothing is covered
    expect(box.classList.contains('flow')).toBe(false);
    plateLeft = 650;
    fireEvent.scroll(container.querySelector('.dg-area')!);
    expect(box.classList.contains('flow')).toBe(true);
  });
});

describe('a screen that is not updating', () => {
  it('shows a dash for the supply power, the bus voltages and the area sums, not the old figures', () => {
    const props = base();
    const { container, rerender } = render(<OneLine {...props} />);
    const bus = `dg-bus-${props.model.branches[0]!.key}`;
    const figures = () => [
      screen.getByTestId('dg-supply-sup').querySelector('.dg-sub')!.textContent,
      screen.getByTestId(bus).textContent,
      screen.getByTestId('dg-gkw-a1').textContent,
      screen.getByTestId('dg-gv-a1').textContent,
    ];
    const titles = () =>
      [...container.querySelectorAll('.dg-svg title')]
        .map((t) => t.textContent!)
        .filter((t) => t.startsWith('Bus voltage'));
    expect(figures()).toEqual(['60.0 kW', '400.0 V', '60.0 kW', '400.0 V']);
    expect(titles()).toEqual(['Bus voltage: avg of 1 meter', 'Bus voltage: avg of 3 meters']);
    rerender(<OneLine {...props} screenStale />);
    expect(figures()).toEqual(['—', '—', '—', '—']);
    expect(titles()).toEqual([]);
  });

  it('shows one dash on a bus without a main meter', () => {
    const model = layoutOneLine(
      tree([
        { id: 'site', parent: null, kind: 'site' },
        { id: 'm1', parent: 'site', kind: 'meter' },
        { id: 'm2', parent: 'site', kind: 'meter' },
      ]),
    );
    const live = new Map([
      ['d-m1', on(30)],
      ['d-m2', on(40)],
    ]);
    render(<OneLine {...base({ model, live, screenStale: true })} />);
    expect(screen.getByTestId('dg-bus-site').textContent).toBe('—');
  });
});
