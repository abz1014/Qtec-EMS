import {
  memo,
  useCallback,
  type CSSProperties,
  useId,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { FocusEvent, KeyboardEvent, MouseEvent, ReactNode } from 'react';
import type { AlarmDto, HierarchyNode } from '@qtech-ems/contracts';
import { OwnerMeter, OwnerMeterDefs, ariaLabel, fitStatus } from '@/design/faceplate';
import type { ShiftEnergy } from '@/shared/api/shiftEnergy';
import { fmtNumber } from '@/shared/lib/format';
import { fmtSiteDateTime } from '@/shared/lib/time';
import {
  MEASURES,
  METERED_STATUS,
  layoutOneLine,
  arrangeOneLine,
  SPARE,
  FIT_MIN,
  SRC_MAX,
  areaName,
  clip,
  plateTopOf,
  tagText,
  type OlBranch,
  type OlBreaker,
  type Measures,
  type OlGroup,
  type OlItem,
  type Spot,
  type Card,
  type OneLineModel,
} from './layout';
import {
  breakerNames,
  busTitleText,
  supplyKind,
  supplyLines,
  transformerLines,
  windingsOf,
} from './labels';
import { BREAKER, Breaker, Equipment, Transformer } from './symbols';
import { plateData, shiftText, type PlateContext, type PlateData } from './plate';
import {
  busTitle,
  shownVoltage,
  fmtKwText,
  fmtVoltText,
  sinceText,
  sumKw,
  voltageAlarmLine,
  type BusVoltage,
  type LiveMap,
  type MeterBadge,
} from './model';
import './oneline.css';

/** A drawing made smaller about one of its points; at full size it is left as it is. */
function Shrunk({ k, x, y, children }: { k: number; x: number; y: number; children: ReactNode }) {
  if (k === 1) return <>{children}</>;
  return <g transform={`translate(${x} ${y}) scale(${k}) translate(${-x} ${-y})`}>{children}</g>;
}

interface MeterPlateProps extends PlateData {
  deviceId: string;
  name: string;
  cx: number;
  /** Top of the meter's plate. */
  y: number;
  /** Measures of the diagram's size; one object per size, so it does not break the memo. */
  at: Measures;
  ghostId: string;
  /** Highlighted by the voltage alarm navigator. */
  hl: boolean;
  /** A main meter or an area's own: the status under the plate, right of the wire that runs on downwards. */
  onWire?: boolean;
}

/**
 * One meter: the faceplate, clickable as a whole, with the ring of hover, focus and the voltage navigator around it,
 * and its status in words outside it. Every prop is a plain value, so a live message draws only the plates whose
 * values changed.
 */
const MeterPlate = memo(function MeterPlate(props: MeterPlateProps) {
  const { cx, y, hl, at, onWire = false, statusColour, ...plate } = props;
  const { deviceId, name, ...data } = plate;
  const dead = data.state === 'lost' || data.state === 'never';
  // on whole units, so that the thin lines stay sharp at 100 %
  const x = Math.round(cx - at.plateW / 2);
  return (
    <g className={`dg-meter${dead ? ' off' : ''}${hl ? ' hl' : ''}`} data-device={deviceId}>
      <g transform={`translate(${x} ${y})`}>
        <OwnerMeter {...data} name={name} deviceId={deviceId} />
      </g>
      {/* the link is the empty rectangle over the plate: its name is a sentence, not the letters drawn under it */}
      <rect
        className="dg-hit"
        x={x}
        y={y}
        width={at.plateW}
        height={at.plateH}
        fill="transparent"
        tabIndex={0}
        role="link"
        aria-label={ariaLabel({ ...data, name }, 'Open device page', 2)}
      />
      <rect
        className="dg-ring"
        x={x - at.ring}
        y={y - at.ring}
        width={at.plateW + 2 * at.ring}
        height={at.plateH + 2 * at.ring}
        rx={at.ring * 4}
        fill="none"
      />
      {data.status !== 'Live' && (
        <text
          className="dg-t dg-status"
          aria-hidden="true"
          x={onWire ? cx + METERED_STATUS.gap : cx}
          y={y + at.plateH + at.statusBelow}
          textAnchor={onWire ? 'start' : 'middle'}
          style={{ fill: statusColour, fontSize: at.statusFont }}
        >
          {fitStatus(
            data.status,
            data.statusShort,
            at.statusFont,
            onWire ? METERED_STATUS.room : at.plateW,
          )}
        </text>
      )}
    </g>
  );
});

interface DiagramProps {
  model: OneLineModel;
  live: LiveMap;
  badges: ReadonlyMap<string, MeterBadge>;
  shelved: ReadonlyMap<string, number>;
  energy: ShiftEnergy;
  screenStale: boolean;
  now: number;
  /** Utility temperature; null hides it. */
  tempC: number | null;
  /** Highest voltage reading direction memory lives here, not in the page. */
  highlightDeviceId: string | null;
  scale: number;
}

/** A name with its stored figures below it, from the baseline of the name. */
function Named({
  at,
  spot,
  name,
  lines,
}: {
  at: Measures;
  spot: Spot;
  name: string;
  lines: readonly string[];
}) {
  return (
    <>
      <text
        className="dg-t dg-src"
        x={spot.x}
        y={spot.y}
        textAnchor={spot.anchor}
        style={{ fontSize: at.srcFont }}
      >
        {clip(name, SRC_MAX)}
      </text>
      {lines.map((line, i) => (
        <text
          key={line}
          className="dg-t dg-sub"
          x={spot.x}
          y={spot.y + (i + 1) * at.detailLine}
          textAnchor={spot.anchor}
          style={{ fontSize: at.detailFont }}
        >
          {line}
        </text>
      ))}
    </>
  );
}

/**
 * A breaker and its stored name, cut to its room. Its position is not monitored; the symbol itself says so to a
 * screen reader, with the whole name.
 */
function NamedBreaker({ at, b, name }: { at: Measures; b: OlBreaker; name: string | undefined }) {
  const tag = name ? tagText(name, b.room, at.tagFont) : '';
  return (
    <>
      <Breaker
        cx={b.cx}
        cy={b.cy}
        k={at.breakerK}
        lying={b.lying}
        label={name ?? 'Breaker'}
        state="notMonitored"
      />
      {tag && (
        <text
          className="dg-t dg-tag"
          aria-hidden="true"
          x={b.tag.x}
          y={b.tag.y}
          textAnchor={b.tag.anchor}
          style={{ fontSize: at.tagFont }}
        >
          {tag}
        </text>
      )}
    </>
  );
}

type Trend = 'up' | 'down';

const NO_LIVE: LiveMap = new Map();

function useTrend(branches: readonly OlBranch[], live: LiveMap): ReadonlyMap<string, Trend> {
  const prev = useRef(new Map<string, number>());
  // what was last asked for: the state can lag behind a fast stream, so it is not what the next message compares with
  const asked = useRef(new Map<string, Trend>());
  const [trend, setTrend] = useState<ReadonlyMap<string, Trend>>(asked.current);
  useEffect(() => {
    let changed = false;
    const next = new Map(asked.current);
    // a meter that is no longer a main meter on the diagram is forgotten: it starts afresh if it comes back
    const shown = new Set(branches.map((b) => b.incomerDeviceId));
    for (const id of next.keys())
      if (!shown.has(id)) {
        next.delete(id);
        prev.current.delete(id);
        changed = true;
      }
    for (const b of branches) {
      const id = b.incomerDeviceId;
      const l = id ? live.get(id) : undefined;
      if (!id || !l || !l.online || l.vll === null) continue;
      const before = prev.current.get(id);
      // the same voltage keeps the arrow: a message for another value or meter must not turn it
      if (l.vll === before) continue;
      const dir: Trend = before === undefined || l.vll > before ? 'up' : 'down';
      prev.current.set(id, l.vll);
      if (next.get(id) !== dir) {
        next.set(id, dir);
        changed = true;
      }
    }
    if (!changed) return;
    asked.current = next;
    setTrend(next);
  }, [branches, live]);
  return trend;
}

const Diagram = memo(function Diagram({
  model,
  live,
  badges,
  shelved,
  energy,
  screenStale,
  now,
  tempC,
  highlightDeviceId,
  scale,
}: DiagramProps) {
  const ghostId = `dg-ghost-${useId().replace(/:/g, '')}`;
  const trend = useTrend(model.branches, live);
  const at = MEASURES[model.size];
  const names = useMemo(() => breakerNames(model), [model]);
  const size = model.size;
  const ctx: PlateContext = { live, badges, shelved, energy, screenStale, now };
  const plate = (deviceId: string, name: string, cx: number, y: number, onWire = false) => (
    <MeterPlate
      {...plateData(deviceId, ctx)}
      deviceId={deviceId}
      name={name}
      cx={cx}
      y={y}
      at={at}
      ghostId={ghostId}
      hl={highlightDeviceId === deviceId}
      onWire={onWire}
    />
  );
  // a screen that is not updating has no current figure: the hover texts give the names only
  const figures = screenStale ? NO_LIVE : live;
  /** A meter's name as its plate has it. */
  const meterName = (id: string) => model.source.nodes.find((n) => n.deviceId === id)?.name ?? id;
  /**
   * A total as the hover text has it. Where it is a dash because a meter gives nothing, or because a transformer in it
   * (`bare`) has no meter, it says so; with no meter at all it is a plain dash.
   */
  const kwOf = (ids: readonly string[], bare?: string) => {
    const meters = [...new Set(ids)];
    if (meters.length && bare !== undefined) return `— kW (no meter on ${bare})`;
    const lost = meters.filter((id) => sumKw([id], figures) === null);
    if (!lost.length) return fmtKwText(sumKw(meters, figures));
    const from =
      lost.length === 1 ? meterName(lost[0]!) : `${lost.length} of ${meters.length} meters`;
    return `— kW (no reading from ${from})`;
  };
  /**
   * A bus, with the hover text of its figures. It is thin, so a wider invisible line lies over it. One drop has no
   * length of bus: `hover` then says where that line lies.
   */
  const bus = (testId: string, d: string | null, hover: string, title: string, columns: string) => (
    <g key="bus" data-testid={testId}>
      {!screenStale && <title>{title}</title>}
      {d && <path className="dg-bus" d={d} />}
      <path className="dg-over" d={hover + columns} />
    </g>
  );
  /** The vertical buses of an area's or a branch's wrapped meters: part of its bus, under the pointer too. */
  const wiresOf = (owner: string) =>
    model.wires
      .filter((w) => w.owner === owner)
      .map((w) => w.d)
      .join('');
  const volts = (bv: BusVoltage) =>
    bv.value === null ? busTitle(bv) : `${busTitle(bv)}: ${fmtVoltText(bv.value)}`;

  /** The meters that stand under the site itself, not under a supply: their device ids. */
  const looseIds = () => {
    const nodes = model.source.nodes;
    const site = nodes.find((n) => n.kind === 'site')?.id;
    const under = new Set(nodes.filter((n) => n.parentId === site && n.kind !== 'supply'));
    for (const at of under) for (const n of nodes) if (n.parentId === at.id) under.add(n);
    return new Set([...under].map((n) => n.deviceId));
  };
  /**
   * The total of a supply, over all its transformers: a line's main meter, else what hangs from it. The latter says
   * nothing where another source shares the bus. Nor do meters that stand under the site say anything of solar or a
   * generator (Setup does not say that it feeds them), the site's main meter drawn as its own included. Then the whole
   * total is a dash. So it is, by `kwOf`, while one of its meters gives nothing, or where one of its transformers has
   * no meter.
   */
  const supplyKw = (s: HierarchyNode) => {
    const ids: string[] = [];
    let bare: string | undefined;
    for (const g of model.groups) {
      const shared = g.branches.filter((b) => b.supply).length > 1;
      for (const b of g.branches.filter((o) => o.supply?.id === s.id)) {
        const loose = () => {
          const free = looseIds();
          return b.totalDeviceIds.some((id) => free.has(id));
        };
        if ((!b.incomerDeviceId && shared) || (supplyKind(s) !== 'utility' && loose()))
          return fmtKwText(null);
        ids.push(...b.totalDeviceIds);
        if (!b.totalDeviceIds.length) bare ??= b.transformer?.name;
      }
    }
    return kwOf(ids, bare);
  };

  // the utility's temperature stands on the first supply drawn
  const firstSupply = model.branches.find((b) => b.supply && b.drawsUtility)?.key;

  /** What stands above a bus for one branch: supply, transformer, breaker and main meter. */
  const head = (b: OlBranch) => {
    const { cxI, head: h, supply: s, transformer: t } = b;
    const id = b.incomerDeviceId;
    const dir = id ? (trend.get(id) ?? 'up') : 'up';
    // the voltage arrow stands to the right of the main meter's plate
    const trendX = cxI + at.plateW / 2 + 8 * at.arrowK;
    const trendY = model.incomerTop + 8 * at.arrowK;
    const temp = b.key === firstSupply && tempC !== null ? `, ${fmtNumber(tempC, 0)} °C` : '';
    return (
      <g key={b.key}>
        {h.wires.map((d) => (
          <path key={d} className="dg-w" d={d} />
        ))}
        {s && b.drawsUtility && (h.picture || h.supplyLabel) && (
          <g data-testid={`dg-supply-${s.id}`}>
            <title>{screenStale ? s.name : `${s.name}: ${supplyKw(s)}${temp}`}</title>
            {h.picture && (
              <g className="dg-eq">
                <Equipment kind={supplyKind(s)} cx={h.picture.cx} y={h.picture.y} k={h.picture.k} />
              </g>
            )}
            {h.supplyLabel && (
              <Named at={at} spot={h.supplyLabel} name={s.name} lines={supplyLines(s)} />
            )}
          </g>
        )}
        {t && h.transformer && (
          <g data-testid={`dg-transformer-${t.id}`}>
            <title>{t.ratingKva ? `${t.name}: ${fmtNumber(t.ratingKva, 0)} kVA` : t.name}</title>
            <Transformer {...h.transformer} {...windingsOf(t)} />
            {h.transformerLabel && (
              <Named at={at} spot={h.transformerLabel} name={t.name} lines={transformerLines(t)} />
            )}
          </g>
        )}
        {h.breaker && <NamedBreaker at={at} b={h.breaker} name={names.get(`branch:${b.key}`)} />}
        {id && (
          <>
            {plate(id, b.incomerName, cxI, model.incomerTop, true)}
            <g className={`dg-trend ${dir}`} data-testid={`dg-trend-${id}`}>
              <title>{dir === 'up' ? 'Voltage rising' : 'Voltage falling'}</title>
              <Shrunk k={at.arrowK} x={trendX} y={trendY}>
                <rect
                  x={trendX}
                  y={trendY}
                  width={26}
                  height={26}
                  rx={3}
                  fill="#f6f7f8"
                  stroke="#cfd4d9"
                />
                <path
                  className="dg-arr"
                  d={`M${trendX + 7} ${trendY + 19}v-11m-3.5 4 3.5-4 3.5 4`}
                  fill="none"
                  strokeWidth={2.2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  transform={
                    dir === 'up' ? undefined : `translate(0 ${2 * trendY + 27}) scale(1 -1)`
                  }
                />
                <path
                  d={`M${trendX + 13} ${trendY + 8}l3 11 3-11 3 11`}
                  fill="none"
                  stroke="#7a838c"
                  strokeWidth={1.6}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </Shrunk>
            </g>
          </>
        )}
      </g>
    );
  };

  /** An area's own meter and every meter inside it. */
  const metersIn = (n: OlItem['node']): string[] => [
    ...(n.deviceId ? [n.deviceId] : []),
    ...n.children.flatMap(metersIn),
  ];

  // drops
  const drop = (it: OlItem) => {
    const n = it.node;
    const { cx, y0 } = it;
    const id = n.deviceId;
    const breaker = (
      <>
        <path className="dg-w" d={it.wire} />
        <NamedBreaker at={at} b={it.breaker} name={names.get(it.id)} />
      </>
    );
    if (it.kind === 'leaf')
      return (
        <g key={it.id}>
          {breaker}
          {id && plate(id, n.name, cx, y0 + at.plateTop)}
        </g>
      );
    // one drop under the area: no length of bus to draw, its voltage is on the wire
    const single = it.busX1 === it.busX2;
    const name = areaName(it, at);
    // one drop: under the breaker and, with a plate of its own, under that plate's status
    const from = id
      ? y0 + at.groupPlateTop + at.plateH + at.statusBelow
      : it.breaker.cy + (BREAKER.h * at.breakerK) / 2 + 2;
    return (
      <g key={it.id}>
        {breaker}
        <g data-testid={`dg-gn-${it.id}`}>
          <title>{screenStale ? n.name : `${n.name}: ${kwOf(it.sumDeviceIds)}`}</title>
          <text className="dg-t dg-gn" x={name.x} y={name.y} style={{ fontSize: at.font }}>
            {name.lines.map((line, i) => (
              <tspan key={i} x={name.x} dy={i ? at.nameLine : 0}>
                {line}
              </tspan>
            ))}
          </text>
        </g>
        {id && plate(id, n.name, cx, y0 + plateTopOf(it, at), true)}
        {bus(
          `dg-gv-${it.id}`,
          single ? null : `M${it.busX1} ${it.busY}H${it.busX2}`,
          single ? `M${cx} ${from}V${it.busY}` : `M${it.busX1 - 8} ${it.busY}H${it.busX2 + 8}`,
          volts(shownVoltage(it.busDeviceIds, live, metersIn(it.node))),
          wiresOf(it.id),
        )}
      </g>
    );
  };

  /** One bus: what feeds it, the bus with its name and voltage, then what hangs from it. */
  const group = (g: OlGroup) => {
    const mains = g.branches.flatMap((b) => (b.incomerDeviceId ? [b.incomerDeviceId] : []));
    const onBus = mains.length
      ? mains
      : g.branches.flatMap((b) => b.roots.flatMap((r) => r.busDeviceIds));
    const unmetered = g.branches.filter((b) => b.supply && !b.incomerDeviceId).length;
    // every meter drawn on this bus, inside areas too: the highest reading of them all counts
    const onIt = g.items.flatMap((it) => (it.node.deviceId ? [it.node.deviceId] : []));
    const busV = mains.length
      ? shownVoltage(mains, live, onIt, unmetered)
      : shownVoltage(onBus, live, onIt);
    // without a main meter's plate the hover text has the sum too
    const sum = mains.length ? '' : ` · Sum: ${kwOf(g.branches.flatMap((b) => b.totalDeviceIds))}`;
    return (
      <g key={g.key}>
        {g.branches.map(head)}
        {bus(
          `dg-bus-${g.key}`,
          `M${g.busX1} ${model.busY}H${g.busX2}`,
          `M${g.busX1 - 8} ${model.busY}H${g.busX2 + 8}`,
          volts(busV) + sum,
          g.branches.map((b) => wiresOf(b.key)).join(''),
        )}
        <text
          className="dg-t dg-busname"
          x={g.busLabel.x}
          y={g.busLabel.y}
          textAnchor={g.busLabel.anchor}
          style={{ fontSize: at.tagFont }}
        >
          {busTitleText(screenStale ? null : busV.value, g.named)}
        </text>
        {g.items.map(drop)}
      </g>
    );
  };
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={`0 0 ${model.width} ${model.height}`}
      width={Math.round(model.width * scale)}
      height={Math.round(model.height * scale)}
      role="group"
      aria-label="One-line diagram"
      // what is drawn finer than a unit can ask for the size on screen (not on paper: oneline.css)
      style={{ '--dg-scale': scale } as CSSProperties}
      data-plate={size}
      data-highlight={highlightDeviceId ?? undefined}
    >
      <defs>
        <OwnerMeterDefs ghostId={ghostId} />
      </defs>
      {model.wires.map((w) => (
        <path key={w.key} className="dg-bus" d={w.d} />
      ))}
      {/* bus by bus, its main meters first: the order of the tab stops */}
      {model.groups.map(group)}
    </svg>
  );
});

/**
 * A card that only grew by a scroll bar's worth keeps the room it had: a bar that the drawing itself brings and takes
 * would else change the scale back and forth for ever.
 */
function keepRoom(was: Card | null, now: Card): Card {
  const little = (a: number, b: number) => a >= b && a - b <= SPARE;
  return was && little(now.w, was.w) && little(now.h, was.h) ? was : now;
}

/** The drawing chosen for a card. */
interface Laid {
  of: OneLineModel;
  card: Card;
  /** the card the drawing's width was last chosen for */
  spreadFor: Card;
  model: OneLineModel;
}

/** How often a card goes back to a size it has just had before the drawing stays, see `measure`. */
const OWN_MAX = 4;

/** Whether any part of `plate` shows in the diagram's area. */
function inView(area: HTMLElement, plate: Element): boolean {
  const view = area.getBoundingClientRect();
  const r = plate.getBoundingClientRect();
  return (
    r.right > view.left &&
    r.left < view.left + area.clientWidth &&
    r.bottom > view.top &&
    r.top < view.top + area.clientHeight
  );
}

/**
 * Scrolls by what a plate is past an edge of the area; a plate larger than the area shows its start. `top` and
 * `bottom` are the window's edges, where only a part of the area is in it.
 */
function showPlate(area: HTMLElement, plate: Element, top = -Infinity, bottom = Infinity) {
  const view = area.getBoundingClientRect();
  const r = plate.getBoundingClientRect();
  const past = (lo: number, hi: number, size: number) =>
    lo < 0 ? lo : hi > size ? Math.min(hi - size, lo) : 0;
  area.scrollLeft += past(r.left - view.left, r.right - view.left, area.clientWidth);
  const from = Math.max(view.top, top);
  const height = Math.min(view.top + area.clientHeight, bottom) - from;
  area.scrollTop +=
    height > 0
      ? past(r.top - from, r.bottom - from, height)
      : past(r.top - view.top, r.bottom - view.top, area.clientHeight);
}

/**
 * Where the page or the dialog scrolls as well as the drawing (a low window, "Maximize"): the drawing scrolls the
 * plate into its part that is in the window and under neither the dialog's head nor the zoom buttons stuck there, so
 * that the arrow box does not move. What is then still hidden (the drawing is at its end) the page or the dialog
 * scrolls, as far as the plate needs and no further, also where that takes the arrow box out of the window: the
 * meter wins.
 */
function showInWindow(area: HTMLElement, plate: Element) {
  let outer = area.parentElement;
  while (
    outer &&
    !(
      outer.scrollHeight > outer.clientHeight &&
      /auto|scroll/.test(getComputedStyle(outer).overflowY)
    )
  )
    outer = outer.parentElement;
  const scroller = outer ?? document.documentElement;
  const edge = outer ? outer.getBoundingClientRect().top + outer.clientTop : 0;
  const bottom = edge + scroller.clientHeight;
  const head = outer?.querySelector(':scope > .m-head');
  const top =
    head && getComputedStyle(head).position === 'sticky'
      ? Math.max(edge, head.getBoundingClientRect().bottom)
      : edge;
  showPlate(area, plate, top, bottom);
  // the zoom buttons count only where they stand over this plate and there is room under them for it
  const zoom = area.parentElement?.querySelector('.dg-zoom')?.getBoundingClientRect();
  let r = plate.getBoundingClientRect();
  const free =
    zoom && zoom.left < r.right && zoom.right > r.left && zoom.bottom + r.height <= bottom
      ? Math.max(top, zoom.bottom)
      : top;
  showPlate(area, plate, free, bottom);
  r = plate.getBoundingClientRect();
  const by =
    r.top < free ? r.top - free : r.bottom > bottom ? Math.min(r.bottom - bottom, r.top - free) : 0;
  scroller.scrollTop += by;
}

export interface OneLineProps {
  model: OneLineModel;
  live: LiveMap;
  badges: ReadonlyMap<string, MeterBadge>;
  tempC: number | null;
  /** Names of the meters by device id (hierarchy node names). */
  names: ReadonlyMap<string, string>;
  /** Voltage alarms, newest first. */
  voltageAlarms: readonly AlarmDto[];
  now: number;
  onOpen: (deviceId: string) => void;
  /** Energy of the running shift per meter. */
  energy?: ShiftEnergy;
  /** Shelved alarms per meter. */
  shelved?: ReadonlyMap<string, number>;
  screenStale?: boolean;
}

/** The least width of the drawing's room at which the alarm box of a shrunk drawing stands as one line. */
const LINE_MIN = 700;

const NO_ENERGY: ShiftEnergy = { shift: null, byDevice: new Map(), state: 'loading' };
const NO_SHELVED: ReadonlyMap<string, number> = new Map();

/** What a zoom keeps in place: a point of the drawing (in its units) and where it stands in the card (px). */
interface ZoomAnchor {
  u: number;
  v: number;
  x: number;
  y: number;
  /** The focused plate, which also has to stay wholly in view. */
  plate: Element | null;
  /** Without one, on "100%": a main meter that was wholly in view, which has to stay so. */
  main: Element | null;
}

interface Tip {
  id: string;
  x: number;
  y: number;
}

/** The one-line diagram card body: SVG fitted to the card, hover tooltip, click-through, voltage alarm navigator. */
export function OneLine({
  model: given,
  live,
  badges,
  tempC,
  names,
  voltageAlarms,
  now,
  onOpen,
  energy = NO_ENERGY,
  shelved = NO_SHELVED,
  screenStale = false,
}: OneLineProps) {
  const body = useRef<HTMLDivElement>(null);
  const area = useRef<HTMLDivElement>(null);
  const nav = useRef<HTMLDivElement>(null);
  const tipEl = useRef<HTMLDivElement>(null);
  // null = "Fit": the scale follows the card. A chosen zoom is kept while the page is open.
  const [zoom, setZoom] = useState<number | null>(null);
  // the size and the columns follow the card (see layoutOneLine); a chosen zoom keeps them until "Fit"
  const [laid, setLaid] = useState<Laid | null>(null);
  // what `measure` and `fit` found last. They work from here and give the state finished values, never a function
  // that builds one: React can work such a function out again with each drawing, and a new object every time, which
  // the next measuring answers with another, never ends (error 185)
  const last = useRef<{
    room: Card | null;
    outer: Card | null;
    laid: Laid | null;
    taken: { of: OneLineModel; cause: string; card: Card; seen: Set<string>; back: number } | null;
  }>({ room: null, outer: null, laid: null, taken: null });
  const model = laid && laid.of === given ? laid.model : given;
  // the room in the card, for "Fit"
  const [room, setRoom] = useState<Card | null>(null);
  // a lower or higher card moves the drawing, which stands in its middle
  const [areaHeight, setAreaHeight] = useState(0);
  const at = MEASURES[model.size];
  const zooms = at.zooms;
  const minScale = zooms[0]!;
  const maxScale = zooms[zooms.length - 1]!;
  // "Fit", worked out while drawing, so that a new drawing is never shown at the scale of the one before it
  const fitScale = room ? Math.min(room.w / model.width, room.h / model.height, at.fitMax) : 1;
  const [flow, setFlow] = useState(false);
  // the card's outer room, as if the alarm box lay over the drawing, and what the box takes with a row of its own:
  // neither changes with a scroll bar or with where the box stands, so a shrunk "Fit" cannot chase itself
  const [outer, setOuter] = useState<Card | null>(null);
  const [navRow, setNavRow] = useState(0);
  const row = flow ? navRow : 0;
  const fitsIn = (h: number) => Math.min(outer!.w / model.width, h / model.height);
  // not all of it in view at 100 % with the box as it is: "Fit" shrinks, and the box stands beside the zoom
  // buttons, where it takes no height (on a card too narrow for that it stays as it is)
  const shrunk = outer !== null && !model.empty && fitsIn(outer.h - row) < 1;
  const line = shrunk && outer.w >= LINE_MIN;
  const least = shrunk
    ? Math.max(FIT_MIN, Math.min(1, fitsIn(line ? outer.h : outer.h - row)))
    : minScale;
  const scale = zoom ?? (shrunk ? least : Math.max(fitScale, minScale));
  const [tip, setTip] = useState<Tip | null>(null);
  // the alarm an arrow chose, and its place then; null before any press and back at the newest: the newest is shown
  const [chosen, setChosen] = useState<{ id: string; at: number } | null>(null);
  // presses of the alarm box's arrows, and the meter the last one brought into view. Only a press moves the drawing
  // to a marked meter: not a new alarm, not a live value
  const [presses, setPresses] = useState(0);
  const pressed = useRef<string | null>(null);
  const goTo = useRef(false);

  /** The room in the card as it is now; null while the card has no size. */
  const roomNow = useCallback((): Card | null => {
    const a = area.current;
    if (!a) return null;
    const w = a.clientWidth - 4;
    const h = a.clientHeight - 4;
    return w > 0 && h > 0 ? { w, h } : null;
  }, []);

  const fit = useCallback(() => {
    // not under a chosen zoom: its scroll bars would be taken for a smaller card, and "Fit" would keep that
    if (zoom !== null) return;
    const c = roomNow();
    if (!c) return;
    last.current.room = keepRoom(last.current.room, c);
    setRoom(last.current.room);
  }, [roomNow, zoom]);

  /** False: this report of the card is not followed (see below), and "Fit" must not follow it either. */
  const measure = useCallback(() => {
    const a = area.current;
    if (!a || given.empty) return true;
    // the card's outer size, so that a bar of the drawing's own changes nothing (one around the card can: keepRoom);
    // and as if the voltage alarm box lay over it,
    // so that the box taking its own row changes nothing either
    const n = nav.current;
    // what the box's own row takes from the drawing: its height and the 2px under it, less what it is pulled up
    // into the row of the zoom buttons (a negative top margin)
    const own = n?.classList.contains('flow')
      ? n.offsetHeight + 2 + (parseFloat(getComputedStyle(n).marginTop) || 0)
      : 0;
    const w = a.offsetWidth - 4;
    const h = a.offsetHeight - 4 + own;
    const sized = w > 0 && h > 0;
    if (sized) {
      // a drawing can bring a bar around the card, which changes the card, which changes the drawing. Such a change
      // is a bar's worth and goes back to a size the card has had, with the same window, library, hierarchy and
      // zoom; only a few are followed, then the drawing stays until the card is more than a bar from the one it was
      // drawn for, or one of those changes. A card that moves on (the library panel on its way) is always followed
      const library = document.querySelector('.lib-collapsed') ? 'closed' : 'open';
      const cause = `${window.innerWidth} ${window.innerHeight} ${library} ${zoom}`;
      const t = last.current.taken;
      const bar =
        t !== null &&
        t.of === given &&
        t.cause === cause &&
        Math.abs(w - t.card.w) <= SPARE &&
        Math.abs(h - t.card.h) <= SPARE;
      const size = `${w} ${h}`;
      const back = bar && (w !== t.card.w || h !== t.card.h) && t.seen.has(size);
      if (back && t.back >= OWN_MAX) return false;
      last.current.taken = {
        of: given,
        cause,
        card: { w, h },
        seen: (bar ? t.seen : new Set<string>()).add(size),
        back: (bar ? t.back : 0) + (back ? 1 : 0),
      };
    }
    if (own > 0) setNavRow(own);
    if (sized) {
      last.current.outer = keepRoom(last.current.outer, { w, h });
      setOuter(last.current.outer);
    }
    const was = last.current.laid;
    const take = (next: Laid) => {
      last.current.laid = next;
      setLaid(next);
    };
    if (zoom !== null) {
      // a changed hierarchy under a chosen zoom: the same size and columns
      if (was && was.of !== given)
        take({
          ...was,
          of: given,
          model: arrangeOneLine(given.source, was.model.choice, was.card.h, was.model.wide),
        });
      return true;
    }
    if (!sized) return true;
    if (was && was.of === given && was.card.w === w && was.card.h === h) return true;
    const before = was && was.of === given ? was.model : null;
    // a card that has hardly changed (a scroll bar more or less) keeps the width its drawing is spread over
    const near =
      before !== null &&
      Math.abs(w - was!.spreadFor.w) <= SPARE &&
      Math.abs(h - was!.spreadFor.h) <= SPARE;
    const next = layoutOneLine(
      given.source,
      { w, h },
      before?.choice ?? null,
      near ? before.wide : null,
    );
    // the same drawing again: the same object, so that nothing is drawn again
    const same =
      before !== null &&
      next.width === before.width &&
      next.height === before.height &&
      JSON.stringify(next.choice) === JSON.stringify(before.choice);
    take({
      of: given,
      card: { w, h },
      spreadFor: near && next.wide === before.wide ? was!.spreadFor : { w, h },
      model: same ? before : next,
    });
    return true;
  }, [given, zoom]);

  useLayoutEffect(() => {
    // one decision for one report: what the drawing does not follow, the scale does not follow
    const look = () => {
      if (measure()) fit();
    };
    look();
    const a = area.current;
    if (!a || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      look();
      setAreaHeight(a.clientHeight);
    });
    ro.observe(a);
    return () => ro.disconnect();
    // not the drawing itself: the scroll bars it brings or takes change what the observer watches
  }, [fit, measure]);

  const list = voltageAlarms;
  // the chosen alarm wherever newer ones have moved it; once it has left the list, the one now in its place
  const found = list.findIndex((a) => a.id === chosen?.id);
  const safeIdx = found >= 0 ? found : Math.max(0, Math.min(list.length - 1, chosen?.at ?? 0));
  const current = list[safeIdx];
  const hlId = current?.deviceId ?? null;
  const onDiagram = hlId !== null && model.meterDeviceIds.includes(hlId);

  // a zoom keeps a point where it is: the middle of the card's width at its upper edge, or the focused plate
  const anchor = useRef<ZoomAnchor | null>(null);
  const zoomTo = (next: number) => {
    const a = area.current;
    const svg = a?.querySelector('.dg-svg > svg');
    // no change of size draws nothing, and an anchor left waiting would move a later "Fit"
    if (a && svg && Math.abs(next - scale) > 0.0001) {
      const view = a.getBoundingClientRect();
      const drawing = svg.getBoundingClientRect();
      const focused = document.activeElement;
      let plate: Element | null = null;
      let x = a.clientWidth / 2;
      let y = 0;
      if (focused?.classList.contains('dg-hit') && a.contains(focused) && inView(a, focused)) {
        const r = focused.getBoundingClientRect();
        plate = focused;
        x = r.left - view.left + r.width / 2;
        y = r.top - view.top + r.height / 2;
      }
      // measured from the drawing itself, which stands centred when it is smaller than the card
      const u = (view.left + x - drawing.left) / scale;
      const v = (view.top + y - drawing.top) / scale;
      const main = model.branches
        .map((b) => a.querySelector(`[data-device="${b.incomerDeviceId}"] .dg-hit`))
        .find((e) => {
          // only "100%": a + or - keeps the middle of the card, also where that cuts the main meter
          if (next !== 1) return false;
          const r = !plate && e?.getBoundingClientRect();
          const [right, bottom] = [view.left + a.clientWidth, view.top + a.clientHeight];
          return (
            r && r.left >= view.left && r.right <= right && r.top >= view.top && r.bottom <= bottom
          );
        });
      anchor.current = { u, v, x, y, plate, main: main ?? null };
    }
    setZoom(next);
  };
  useLayoutEffect(() => {
    const a = area.current;
    const svg = a?.querySelector('.dg-svg > svg');
    const at = anchor.current;
    anchor.current = null;
    if (!a || !svg || !at) return;
    const view = a.getBoundingClientRect();
    const drawing = svg.getBoundingClientRect();
    a.scrollLeft += drawing.left + at.u * scale - view.left - at.x;
    a.scrollTop += drawing.top + at.v * scale - view.top - at.y;
    // a plate near an edge grows over it: in by what is missing
    if (at.plate) showPlate(a, at.plate);
    // the main meter too, where the card can hold it: it may stand beside the middle that is kept
    const r = at.main?.getBoundingClientRect();
    if (r && r.width <= a.clientWidth && r.height <= a.clientHeight) showPlate(a, at.main!);
  }, [scale]);

  // the navigator must never cover a label or a plate: if it would, it takes its own row for good
  const clearNav = useCallback(() => {
    const n = nav.current;
    const a = area.current;
    if (!n || !a || n.classList.contains('flow') || n.classList.contains('line')) return;
    // not before the drawing of this card's size is on screen
    if (a.offsetWidth > 4 && !given.empty && !laid) return;
    // the first drawing is at 100 %, before "Fit" is applied: what it covers then must not move the navigator
    if (zoom === null && !room && roomNow()) return;
    const nr = n.getBoundingClientRect();
    const view = a.getBoundingClientRect();
    let hit = false;
    body.current
      ?.querySelectorAll('.dg-zoom button,.dg-svg .dg-t,.dg-svg .dg-eq,.dg-svg .dg-hit')
      .forEach((e) => {
        let r: { left: number; right: number; top: number; bottom: number } =
          e.getBoundingClientRect();
        // what is scrolled out of the diagram is not seen, so it is not covered
        if (a.contains(e))
          r = {
            left: Math.max(r.left, view.left),
            right: Math.min(r.right, view.right),
            top: Math.max(r.top, view.top),
            bottom: Math.min(r.bottom, view.bottom),
          };
        if (
          r.right > r.left &&
          r.left < nr.right + 6 &&
          r.right > nr.left - 6 &&
          r.top < nr.bottom + 6 &&
          r.bottom > nr.top - 6
        )
          hit = true;
      });
    if (hit) setFlow(true);
  }, [roomNow, room, zoom, given, laid]);
  useLayoutEffect(clearNav, [clearNav, scale, model, list.length, areaHeight, line]);

  // whether the focused plate was in view when last looked at: on focus and on every scroll
  const seen = useRef(false);
  const focusedPlate = () => {
    const e = document.activeElement;
    return e?.classList.contains('dg-hit') && area.current?.contains(e) ? e : null;
  };
  const noteSeen = () => {
    const plate = focusedPlate();
    seen.current = !!plate && inView(area.current!, plate);
    // scrolled away by the person: the arrow's meter is no longer held in view
    const marked = pressedPlate();
    if (marked && !inView(area.current!, marked)) pressed.current = null;
  };
  const pressedPlate = () =>
    pressed.current
      ? (area.current?.querySelector(`.dg-meter[data-device="${CSS.escape(pressed.current)}"]`) ??
        null)
      : null;
  /** A press of an arrow: the next alarm that way, if there is one. */
  const show = (next: number) => {
    const alarm = list[next];
    if (!alarm) return;
    pressed.current = alarm.deviceId;
    goTo.current = true;
    setChosen(next === 0 ? null : { id: alarm.id, at: next });
    setPresses((n) => n + 1);
  };
  // a card of another size, or the navigator's own row, must not cut off the focused plate, or the meter an arrow
  // has just brought into view (the box's text changes with the press, and its height with it)
  useLayoutEffect(() => {
    const plate = focusedPlate();
    if (plate && seen.current) showPlate(area.current!, plate);
    const marked = pressedPlate();
    if (!marked) return;
    if (goTo.current) showInWindow(area.current!, marked);
    else showPlate(area.current!, marked);
    goTo.current = false;
  }, [presses, flow, areaHeight, room, model]);

  const deviceOf = (t: EventTarget | null): string | null => {
    const g = (t as Element | null)?.closest?.('.dg-meter[data-device]');
    return g ? g.getAttribute('data-device') : null;
  };
  const clampTip = (id: string, atX: number, atY: number) => {
    const r = body.current!.getBoundingClientRect();
    const tw = tipEl.current?.offsetWidth || 190;
    const th = tipEl.current?.offsetHeight || 110;
    const x = Math.max(4, Math.min(atX - r.left, r.width - tw - 6));
    const y = Math.max(4, Math.min(atY - r.top, r.height - th - 6));
    setTip({ id, x, y });
  };
  /** Keyboard focus shows the same box beside the plate. */
  const focus = (e: FocusEvent) => {
    const id = deviceOf(e.target);
    if (!id || !body.current) return;
    // the browser does not scroll to a plate that is partly in view; a mouse click must not move the drawing
    if (area.current && (e.target as Element).matches(':focus-visible'))
      showInWindow(area.current, e.target as Element);
    noteSeen();
    const r = (e.target as Element).getBoundingClientRect();
    clampTip(id, r.right + 8, r.top);
  };
  // the box has grown or shrunk: keep its lower edge inside the card
  useLayoutEffect(() => {
    const el = tipEl.current;
    const b = body.current;
    if (!tip || !el || !b) return;
    const max = b.clientHeight - el.offsetHeight - 6;
    if (el.offsetHeight && tip.y > Math.max(4, max)) el.style.top = `${Math.max(4, max)}px`;
  });
  const move = (e: MouseEvent) => {
    const id = deviceOf(e.target);
    if (!id || !body.current) {
      setTip(null);
      return;
    }
    clampTip(id, e.clientX + 14, e.clientY + 14);
  };
  const canZoomIn = scale < maxScale - 0.001;
  // "-" goes as far as "Fit" does for this card, not further
  const canZoomOut = scale > least + 0.001;
  /** The next step above or below the scale on screen (which may be a "Fit" scale between two steps). */
  const step = (dir: 1 | -1) => {
    const next =
      dir > 0
        ? zooms.find((z) => z > scale + 0.001)
        : (least < minScale ? [least, ...zooms] : zooms).filter((z) => z < scale - 0.001).at(-1);
    if (next !== undefined) zoomTo(next);
  };
  /**
   * The supply stands over the middle of its meters. Where the card opens too narrow to show it, it is scrolled
   * into the middle, once: after that the scroll position is the person's.
   */
  const opened = useRef(false);
  useLayoutEffect(() => {
    const a = area.current;
    const main = model.branches[0];
    if (!a || !main || opened.current || zoom !== null || !room) return;
    // not on the drawing that was there before the card was measured
    if (a.offsetWidth > 4 && !laid) return;
    opened.current = true;
    const left = (main.cxI - at.plateW / 2) * scale;
    const right = (main.cxI + at.plateW / 2) * scale;
    if (main.supply || main.incomerDeviceId)
      if (right > a.clientWidth) a.scrollLeft = (left + right - a.clientWidth) / 2;
  }, [room, model, scale, zoom, at, laid]);

  const fitAll = () => {
    setZoom(null);
    if (area.current) {
      area.current.scrollLeft = 0;
      area.current.scrollTop = 0;
    }
  };
  const onZoomKey = (e: KeyboardEvent) => {
    // leave the browser's own zoom shortcuts alone
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === '+' || e.key === '=') step(1);
    else if (e.key === '-') step(-1);
    else if (e.key === '0') zoomTo(1);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Enter') return;
    const id = deviceOf(e.target);
    if (id) onOpen(id);
  };

  const tipLive = tip ? live.get(tip.id) : undefined;
  const tipName = tip ? (names.get(tip.id) ?? tip.id) : '';
  const tipData = tip
    ? plateData(tip.id, { live, badges, shelved, energy, screenStale, now })
    : null;
  const rows = useMemo(
    () =>
      tipLive?.online && !screenStale
        ? ([
            ['Power', tipLive.kw === null ? '—' : `${fmtNumber(tipLive.kw, 2)} kW`],
            ['Voltage L-L', fmtVoltText(tipLive.vll)],
            ['Current', tipLive.iAvg === null ? '—' : `${fmtNumber(tipLive.iAvg, 2)} A`],
            ['Power factor', tipLive.pf === null ? '—' : fmtNumber(tipLive.pf, 2)],
          ] as const)
        : null,
    [tipLive, screenStale],
  );

  const who = current
    ? voltageAlarmLine(
        current,
        current.deviceId ? (names.get(current.deviceId) ?? current.deviceId) : 'Site',
      ) + (onDiagram ? '' : ' (not on diagram)')
    : '';

  return (
    <div
      className="dg-sld-body"
      ref={body}
      data-testid="oneline-body"
      onKeyDown={onZoomKey}
      role="presentation"
    >
      {/* aria-disabled, not disabled: the button keeps the focus (and the keys) at the last step */}
      <div className="dg-zoom" role="group" aria-label="Zoom">
        <button
          type="button"
          className="q-btn sm"
          aria-label="Zoom out"
          aria-disabled={!canZoomOut}
          onClick={() => step(-1)}
        >
          −
        </button>
        <span className="dg-zoom-pct" aria-live="polite">
          {Math.round(scale * 100)}%
        </span>
        <button
          type="button"
          className="q-btn sm"
          aria-label="Zoom in"
          aria-disabled={!canZoomIn}
          onClick={() => step(1)}
        >
          +
        </button>
        <button type="button" className="q-btn sm" aria-pressed={zoom === null} onClick={fitAll}>
          Fit
        </button>
        <button
          type="button"
          className="q-btn sm"
          aria-pressed={zoom === 1}
          onClick={() => zoomTo(1)}
        >
          100%
        </button>
      </div>
      <div
        className="dg-area"
        ref={area}
        onScroll={() => {
          noteSeen();
          clearNav();
        }}
        tabIndex={0}
        role="region"
        aria-label="Diagram area. Scroll to pan; plus and minus keys zoom."
      >
        <div
          className="dg-svg"
          onMouseOver={move}
          onMouseMove={move}
          onMouseOut={(e) => {
            if (deviceOf(e.target)) setTip(null);
          }}
          onClick={(e) => {
            const id = deviceOf(e.target);
            if (id) onOpen(id);
          }}
          onKeyDown={onKey}
          onFocus={focus}
          onBlur={() => setTip(null)}
          role="presentation"
        >
          <Diagram
            model={model}
            live={live}
            badges={badges}
            shelved={shelved}
            energy={energy}
            screenStale={screenStale}
            now={now}
            tempC={tempC}
            highlightDeviceId={hlId}
            scale={scale}
          />
        </div>
      </div>
      <div className="dg-foot">
        <span className="dg-key">
          <svg width="14" height="26" viewBox={`0 0 ${BREAKER.w} ${BREAKER.h}`} aria-hidden="true">
            <Breaker
              cx={BREAKER.w / 2}
              cy={BREAKER.h / 2}
              k={1}
              label="Breaker"
              state="notMonitored"
            />
          </svg>
          Position not monitored
        </span>
        <span>Power and current are live. Energy this shift is updated about every 5 minutes.</span>
      </div>
      <div
        className="dg-tip"
        role="tooltip"
        ref={tipEl}
        style={tip ? { display: 'block', left: tip.x, top: tip.y } : undefined}
      >
        {tip && tipData && (
          <>
            <b>{tipName}</b>
            <div>
              Status <span>{tipData.status}</span>
            </div>
            {tipData.alarmText && (
              <div>
                Alarm <span>{tipData.alarmText}</span>
              </div>
            )}
            {rows ? (
              <>
                {rows.map(([k, v]) => (
                  <div key={k}>
                    {k} <span>{v}</span>
                  </div>
                ))}
                <div>
                  Energy this shift{' '}
                  <span>
                    {tipData.kwh === null
                      ? '—'
                      : `${fmtNumber(tipData.kwh, 2)} kWh${tipData.energyLabel === 'Shift, partial' ? ', partial' : ''}`}
                  </span>
                </div>
                {energy.shift && <div className="dg-tip-h">{shiftText(energy)}</div>}
              </>
            ) : screenStale ? null : (
              <div className="bad">
                {tipLive?.lastSeen
                  ? `Offline - last seen ${fmtSiteDateTime(Date.parse(tipLive.lastSeen))}`
                  : 'Offline - never connected'}
              </div>
            )}
            {tipData.notes &&
              tipData.notes.split('\n').map((line) => (
                <div key={line} className="dg-tip-note">
                  {line}
                </div>
              ))}
            <div className="dg-tip-h">Click to open device page</div>
          </>
        )}
      </div>
      <div
        className={`dg-nav${line ? ' line' : flow ? ' flow' : ''}`}
        ref={nav}
        data-testid="dg-nav"
      >
        <div className="dg-nav-title">Recent Voltage Alarms</div>
        <div className="dg-nav-row">
          <button
            type="button"
            className="dg-nav-btn"
            aria-label="Older voltage alarm"
            aria-disabled={!list.length || safeIdx >= list.length - 1}
            onClick={() => show(safeIdx + 1)}
          >
            <NavArrow />
          </button>
          <div className="dg-nav-time">
            {current
              ? `Time Since : ${sinceText(now - Date.parse(current.startedAt))}`
              : 'No voltage alarms'}
          </div>
          <button
            type="button"
            className="dg-nav-btn"
            aria-label="Newer voltage alarm"
            aria-disabled={!list.length || safeIdx <= 0}
            onClick={() => show(safeIdx - 1)}
          >
            <span style={{ display: 'block', transform: 'scaleX(-1)' }}>
              <NavArrow />
            </span>
          </button>
        </div>
        <div className="dg-nav-cnt">
          {current
            ? `Alarm ${safeIdx + 1} of ${list.length}${safeIdx === 0 ? ' (Most Recent)' : ''}`
            : ''}
        </div>
        <div className="dg-nav-who" title={who || undefined}>
          {who}
        </div>
      </div>
    </div>
  );
}

function NavArrow() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="18"
      height="18"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M15 18l-6-6 6-6" />
    </svg>
  );
}
