import {
  memo,
  useCallback,
  useId,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { FocusEvent, KeyboardEvent, MouseEvent, ReactNode } from 'react';
import type { AlarmDto } from '@qtech-ems/contracts';
import {
  FaceplateDefs,
  MeterFaceplate,
  SmallFaceplate,
  SmallFaceplateDefs,
  ariaLabel,
  fitStatus,
} from '@/design/faceplate';
import { SLD_SVG, type SldName } from '@/design/icons/sldMarkup';
import type { ShiftEnergy } from '@/shared/api/shiftEnergy';
import { fmtNumber } from '@/shared/lib/format';
import { fmtSiteDateTime } from '@/shared/lib/time';
import {
  MEASURES,
  layoutOneLine,
  nameLines,
  SRC_MAX,
  areaName,
  clip,
  plateSizeFor,
  plateTopOf,
  type OlBranch,
  type LoadIconName,
  type Measures,
  type OlItem,
  type OneLineModel,
  type PlateSize,
} from './layout';
import { plateData, shiftText, type PlateContext, type PlateData } from './plate';
import {
  busTitle,
  busVoltage,
  fmtKwText,
  fmtVoltText,
  sinceText,
  sumKw,
  voltageAlarmLine,
  type LiveMap,
  type MeterBadge,
} from './model';
import './oneline.css';

const LOAD_ICONS: ReadonlySet<string> = new Set([
  'motor',
  'fan',
  'lighting',
  'pump',
  'process',
  'building',
  'generic',
]);

/** A symbol of the design kit as a nested <svg> at (x, y). The markup is a trusted constant (never user text). */
const Sld = memo(function Sld({
  name,
  x,
  y,
  size,
}: {
  name: SldName;
  x: number;
  y: number;
  size: number;
}) {
  const svg = SLD_SVG[name].replace(
    'width="48" height="48"',
    `x="${x}" y="${y}" width="${size}" height="${size}"`,
  );
  return <g dangerouslySetInnerHTML={{ __html: svg }} />;
});

/** A drawing made smaller about one of its points; at full size it is left as it is. */
function Shrunk({ k, x, y, children }: { k: number; x: number; y: number; children: ReactNode }) {
  if (k === 1) return <>{children}</>;
  return <g transform={`translate(${x} ${y}) scale(${k}) translate(${-x} ${-y})`}>{children}</g>;
}

function Breaker({ cx, y, k }: { cx: number; y: number; k: number }) {
  return (
    <Shrunk k={k} x={cx} y={y}>
      <rect x={cx - 7} y={y} width={14} height={22} fill="#fff" />
      <path className="dg-zig" d={`M${cx} ${y}v3l-5 3 10 5-10 5 5 3v3`} fill="none" />
      <circle cx={cx} cy={y} r={1.8} fill="#111" />
      <circle cx={cx} cy={y + 22} r={1.8} fill="#111" />
    </Shrunk>
  );
}

/** The full plate is the design's 400 x 270, drawn into the same place as the diagram's. */
const FULL_SCALE = MEASURES.diagram.plateW / 400;

interface MeterPlateProps extends PlateData {
  deviceId: string;
  name: string;
  cx: number;
  /** Top of the meter's plate. */
  y: number;
  size: PlateSize | 's' | 'm';
  /** Measures of the diagram's size; one object per size, so it does not break the memo. */
  at: Measures;
  ghostId: string;
  /** Highlighted by the voltage alarm navigator. */
  hl: boolean;
  icon?: SldName;
  /** Room for the status beside the plate (the incomer); 0 writes it under the plate. */
  beside?: number;
}

/**
 * One meter: the faceplate, clickable as a whole, with the ring of hover, focus and the voltage navigator around it,
 * and its status in words outside it. Every prop is a plain value, so a live message draws only the plates whose
 * values changed.
 */
const MeterPlate = memo(function MeterPlate(props: MeterPlateProps) {
  const { cx, y, hl, at, beside = 0, statusColour, ...plate } = props;
  const { deviceId, name, size, ...data } = plate;
  const dead = data.state === 'lost' || data.state === 'never';
  // the small plates stand on whole units, so that their thin lines stay sharp at 100 %
  const small = size === 's' || size === 'm';
  const x = small ? Math.round(cx - at.plateW / 2) : cx - at.plateW / 2;
  return (
    <g className={`dg-meter${dead ? ' off' : ''}${hl ? ' hl' : ''}`} data-device={deviceId}>
      <g transform={`translate(${x} ${y})${size === 'full' ? ` scale(${FULL_SCALE})` : ''}`}>
        {small ? (
          <SmallFaceplate {...data} name={name} size={size} deviceId={deviceId} />
        ) : (
          <MeterFaceplate {...data} name={name} size={size} deviceId={deviceId} />
        )}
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
        aria-label={ariaLabel({ ...data, name }, 'Open device page')}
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
          x={beside ? x + at.plateW + at.statusBeside : cx}
          y={beside ? y + at.plateH / 2 + at.statusBesideDrop : y + at.plateH + at.statusBelow}
          textAnchor={beside ? 'start' : 'middle'}
          style={{ fill: statusColour, fontSize: at.statusFont }}
        >
          {fitStatus(data.status, data.statusShort, at.statusFont, beside || at.plateW)}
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

type Trend = 'up' | 'down';

const NO_LIVE: LiveMap = new Map();

function useTrend(branches: readonly OlBranch[], live: LiveMap): ReadonlyMap<string, Trend> {
  const prev = useRef(new Map<string, number>());
  const [trend, setTrend] = useState<Map<string, Trend>>(new Map());
  useEffect(() => {
    let changed = false;
    const next = new Map(trend);
    for (const b of branches) {
      const id = b.incomerDeviceId;
      const l = id ? live.get(id) : undefined;
      if (!id || !l || !l.online || l.vll === null) continue;
      const before = prev.current.get(id);
      const dir: Trend = before === undefined || l.vll >= before ? 'up' : 'down';
      prev.current.set(id, l.vll);
      if (next.get(id) !== dir) {
        next.set(id, dir);
        changed = true;
      }
    }
    if (changed) setTrend(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
  const nodes: JSX.Element[] = [];
  const at = MEASURES[model.size];
  const top = at.top;
  const size = model.size === 'diagram' ? plateSizeFor(at.plateW * scale) : model.size;
  const ctx: PlateContext = { live, badges, shelved, energy, screenStale, now };
  const plate = (
    deviceId: string,
    name: string,
    cx: number,
    y: number,
    icon: LoadIconName,
    beside = 0,
  ) => (
    <MeterPlate
      key="m"
      {...plateData(deviceId, ctx)}
      deviceId={deviceId}
      name={name}
      cx={cx}
      y={y}
      size={size}
      at={at}
      ghostId={ghostId}
      hl={highlightDeviceId === deviceId}
      icon={(LOAD_ICONS.has(icon) ? icon : 'generic') as SldName}
      beside={beside}
    />
  );
  // a screen that is not updating has no current figure: the hover texts give the names only
  const figures = screenStale ? NO_LIVE : live;
  const kwOf = (ids: readonly string[]) => fmtKwText(sumKw(ids, figures));
  /**
   * A bus, with the hover text of its figures. It is thin, so a wider invisible line lies over it. One drop has no
   * length of bus: `hover` then says where that line lies.
   */
  const bus = (testId: string, d: string | null, hover: string, title: string) => (
    <g key="bus" data-testid={testId}>
      {!screenStale && <title>{title}</title>}
      {d && <path className="dg-bus" d={d} />}
      <path className="dg-over" d={hover} />
    </g>
  );
  const volts = (ids: readonly string[]) => {
    const bv = busVoltage(ids, live);
    return bv.value === null ? busTitle(bv) : `${busTitle(bv)}: ${fmtVoltText(bv.value)}`;
  };

  // supplies: one utility column per supply, wired to every branch it feeds
  const bySupply = new Map<string, OlBranch[]>();
  for (const b of model.branches)
    if (b.supply) bySupply.set(b.supply.id, [...(bySupply.get(b.supply.id) ?? []), b]);
  let firstUtility = true;

  model.branches.forEach((b) => {
    const { cxI } = b;
    const k = b.key;
    const fed = b.supply ? (bySupply.get(b.supply.id) ?? [b]) : [b];
    if (!model.beside && b.supply && b.drawsUtility && b.cxU !== null) {
      const cu = b.cxU;
      const xs = fed.map((x) => x.cxI);
      const temp = firstUtility && tempC !== null ? `, ${fmtNumber(tempC, 0)} °C` : '';
      nodes.push(
        <g key={`${k}-u`} data-testid={`dg-supply-${b.supply.id}`}>
          <g>
            <title>
              {screenStale
                ? b.supply.name
                : `${b.supply.name}: ${kwOf(fed.flatMap((x) => x.totalDeviceIds))}${temp}`}
            </title>
            <Sld name="utility" x={cu - top.utility / 2 - 1} y={2} size={top.utility} />
            <text
              className="dg-t dg-src"
              x={cu + top.utility / 2 + 9}
              y={top.utilityNameY}
              style={{ fontSize: at.srcFont }}
            >
              {clip(b.supply.name, SRC_MAX)}
            </text>
          </g>
          <path
            className="dg-w"
            d={`M${cu} ${top.utility + 2}V${top.supplyY}M${Math.min(...xs, cu)} ${top.supplyY}H${Math.max(...xs, cu)}`}
          />
        </g>,
      );
      firstUtility = false;
    }
    if (model.beside && b.supply) {
      // utility, transformer and main breaker in a line that ends at the main meter's left side
      const midY = model.incomerTop + at.plateH / 2;
      const left = cxI - at.plateW / 2;
      const r = top.r;
      const step = top.c2 - top.c1;
      // the transformer's name, up to 104 wide under it, must end before the plate
      const tx = left - 62;
      const ux = tx - 112;
      const under = (name: string, x: number) =>
        nameLines(name, 104, at.srcFont).map((line, i) => (
          <text
            key={i}
            className="dg-t dg-src"
            x={x}
            y={midY + top.utility / 2 + 13 + i * at.nameLine}
            textAnchor="middle"
            style={{ fontSize: at.srcFont }}
          >
            {line}
          </text>
        ));
      const temp = tempC !== null ? `, ${fmtNumber(tempC, 0)} °C` : '';
      const t = b.transformer;
      const after = t ? tx + step / 2 + r : ux + top.utility / 2;
      nodes.push(
        <path key={`${k}-h`} className="dg-w" d={`M${ux + top.utility / 2} ${midY}H${left}`} />,
        <g key={`${k}-u`} data-testid={`dg-supply-${b.supply.id}`}>
          <title>
            {screenStale ? b.supply.name : `${b.supply.name}: ${kwOf(b.totalDeviceIds)}${temp}`}
          </title>
          <Sld
            name="utility"
            x={ux - top.utility / 2}
            y={midY - top.utility / 2}
            size={top.utility}
          />
          {under(b.supply.name, ux)}
        </g>,
      );
      if (t)
        nodes.push(
          <g key={`${k}-x`} data-testid={`dg-transformer-${t.id}`}>
            <title>{t.ratingKva ? `${t.name}: ${fmtNumber(t.ratingKva, 0)} kVA` : t.name}</title>
            <circle
              cx={tx - step / 2}
              cy={midY}
              r={r}
              fill="#fff"
              stroke="#111"
              strokeWidth={1.8}
            />
            <circle
              cx={tx + step / 2}
              cy={midY}
              r={r}
              fill="none"
              stroke="#111"
              strokeWidth={1.8}
            />
            {under(t.name, tx)}
          </g>,
        );
      const mid = (after + left) / 2;
      nodes.push(
        <g key={`${k}-ib`} transform={`rotate(-90 ${mid} ${midY})`}>
          <Breaker cx={mid} y={midY - 11 * at.symbols} k={at.symbols} />
        </g>,
      );
      if (b.incomerDeviceId)
        nodes.push(
          <path
            key={`${k}-d`}
            className="dg-w"
            d={`M${cxI} ${model.incomerTop + at.plateH}V${model.busY}`}
          />,
        );
      else nodes.push(<path key={`${k}-w`} className="dg-w" d={`M${cxI} ${midY}V${model.busY}`} />);
    } else {
      // the wire down from the supply line; a branch with no supply starts at its transformer or bus (no dangling stub)
      if (b.supply)
        nodes.push(
          <path key={`${k}-t0`} className="dg-w" d={`M${cxI} ${top.supplyY}V${top.c1 - top.r}`} />,
        );
      if (b.transformer) {
        const t = b.transformer;
        nodes.push(
          <g key={`${k}-x`} data-testid={`dg-transformer-${t.id}`}>
            <g>
              <title>{t.ratingKva ? `${t.name}: ${fmtNumber(t.ratingKva, 0)} kVA` : t.name}</title>
              <circle cx={cxI} cy={top.c1} r={top.r} fill="#fff" stroke="#111" strokeWidth={1.8} />
              <circle cx={cxI} cy={top.c2} r={top.r} fill="#fff" stroke="#111" strokeWidth={1.8} />
              <text
                className="dg-t dg-src"
                x={cxI + top.r + 10}
                y={top.transformerNameY}
                style={{ fontSize: at.srcFont }}
              >
                {clip(t.name, SRC_MAX)}
              </text>
            </g>
            <path className="dg-w" d={`M${cxI} ${top.c2 + top.r}V${model.busY}`} />
          </g>,
        );
      } else
        nodes.push(
          <path key={`${k}-w`} className="dg-w" d={`M${cxI} ${top.c1 - top.r}V${model.busY}`} />,
        );
    }
    // incomer
    if (!model.beside)
      nodes.push(<Breaker key={`${k}-ib`} cx={cxI} y={top.mainBreaker} k={at.symbols} />);
    if (b.incomerDeviceId) {
      const id = b.incomerDeviceId;
      const t = trend.get(id) ?? 'up';
      // the voltage arrow stands to the right of the incomer's plate
      const trendX = cxI + at.plateW / 2 + 8 * at.symbols;
      const trendY = model.incomerTop + 8 * at.symbols;
      nodes.push(
        <g key={`${k}-i`}>
          {plate(
            id,
            b.incomerName,
            cxI,
            model.incomerTop,
            'building',
            b.x1 - cxI - at.plateW / 2 - at.statusBeside,
          )}
          <g className={`dg-trend ${t}`} data-testid={`dg-trend-${id}`}>
            <title>{t === 'up' ? 'Voltage rising' : 'Voltage falling'}</title>
            <Shrunk k={at.symbols} x={trendX} y={trendY}>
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
                transform={t === 'up' ? undefined : `translate(0 ${2 * trendY + 27}) scale(1 -1)`}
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
        </g>,
      );
    }
    // main bus; without a main meter's plate the hover text has the sum too
    const onBus = b.incomerDeviceId ? [b.incomerDeviceId] : b.roots.flatMap((r) => r.busDeviceIds);
    const sum = b.incomerDeviceId ? '' : ` · Sum: ${kwOf(b.totalDeviceIds)}`;
    nodes.push(
      <g key={`${k}-b`}>
        {bus(
          `dg-bus-${b.key}`,
          `M${b.busX1} ${model.busY}H${b.busX2}`,
          `M${b.busX1 - 8} ${model.busY}H${b.busX2 + 8}`,
          volts(onBus) + sum,
        )}
      </g>,
    );
  });

  // drops
  const drop = (it: OlItem) => {
    const n = it.node;
    const { cx, y0 } = it;
    const els: JSX.Element[] = [];
    const id = n.deviceId;
    if (it.kind === 'leaf' && it.side) {
      // wrapped columns: a short wire from the vertical bus, the breaker lying on it
      const { dir, spineX } = it.side;
      const edge = cx - (dir * at.plateW) / 2;
      const mid = (spineX + edge) / 2;
      const midY = y0 + at.plateTop + at.plateH / 2;
      els.push(<path key="w" className="dg-w" d={`M${spineX} ${midY}H${edge}`} />);
      els.push(
        <g key="br" transform={`rotate(-90 ${mid} ${midY})`}>
          <Breaker cx={mid} y={midY - 11 * at.symbols} k={at.symbols} />
        </g>,
      );
      if (id) els.push(plate(id, n.name, cx, y0 + at.plateTop, n.icon));
    } else if (it.kind === 'leaf') {
      els.push(<path key="w" className="dg-w" d={`M${cx} ${y0}V${y0 + at.plateTop}`} />);
      els.push(<Breaker key="br" cx={cx} y={y0 + at.breaker} k={at.symbols} />);
      if (id) els.push(plate(id, n.name, cx, y0 + at.plateTop, n.icon));
    } else {
      // one drop under the area: no length of bus to draw, its voltage is on the wire
      const single = it.busX1 === it.busX2;
      const name = areaName(it, at);
      els.push(<path key="w" className="dg-w" d={`M${cx} ${y0}V${it.busY}`} />);
      els.push(<Breaker key="br" cx={cx} y={y0 + at.breaker} k={at.symbols} />);
      els.push(
        <g key="gn" data-testid={`dg-gn-${it.id}`}>
          <title>{screenStale ? n.name : `${n.name}: ${kwOf(it.sumDeviceIds)}`}</title>
          <text className="dg-t dg-gn" x={name.x} y={name.y} style={{ fontSize: at.font }}>
            {name.lines.map((line, i) => (
              <tspan key={i} x={name.x} dy={i ? at.nameLine : 0}>
                {line}
              </tspan>
            ))}
          </text>
        </g>,
      );
      if (id) els.push(plate(id, n.name, cx, y0 + plateTopOf(it, at), n.icon));
      // one drop: under the breaker and, with a plate of its own, under that plate's status
      const from =
        y0 +
        (id ? at.groupPlateTop + at.plateH + at.statusBelow : at.breaker + 22 * at.symbols + 2);
      els.push(
        bus(
          `dg-gv-${it.id}`,
          single ? null : `M${it.busX1} ${it.busY}H${it.busX2}`,
          single ? `M${cx} ${from}V${it.busY}` : `M${it.busX1 - 8} ${it.busY}H${it.busX2 + 8}`,
          volts(it.busDeviceIds),
        ),
      );
    }
    return <g key={it.id}>{els}</g>;
  };
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={`0 0 ${model.width} ${model.height}`}
      width={Math.round(model.width * scale)}
      height={Math.round(model.height * scale)}
      role="group"
      aria-label="One-line diagram"
      data-plate={size}
      data-highlight={highlightDeviceId ?? undefined}
    >
      <defs>
        {model.size === 'diagram' ? (
          <FaceplateDefs ghostId={ghostId} />
        ) : (
          <SmallFaceplateDefs ghostId={ghostId} size={model.size} />
        )}
      </defs>
      {model.wires.map((w) => (
        <path key={w.key} className={w.bus ? 'dg-bus' : 'dg-w'} d={w.d} />
      ))}
      {nodes}
      {model.items.map(drop)}
    </svg>
  );
});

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
  // S and M: the drawing is laid out for the room of the card; a change of a few px changes nothing, and a chosen
  // zoom keeps the arrangement it was made on
  const wraps = given.size !== 'diagram' && !given.empty;
  const [card, setCard] = useState<{ w: number; h: number } | null>(null);
  const model = useMemo(
    () =>
      wraps && card
        ? layoutOneLine(given.source, given.size, {
            card,
            arrangement: given.arrangement,
            head: given.head,
          })
        : given,
    [given, wraps, card],
  );
  const [fitScale, setFitScale] = useState(1);
  const at = MEASURES[model.size];
  const zooms = at.zooms;
  const minScale = zooms[0]!;
  const maxScale = zooms[zooms.length - 1]!;
  const scale = zoom ?? Math.max(fitScale, minScale);
  const [flow, setFlow] = useState(false);
  const [tip, setTip] = useState<Tip | null>(null);
  const [idx, setIdx] = useState(0);

  /** The "Fit" scale of the card as it is now; null while the card has no size. */
  const fitFor = useCallback(() => {
    const a = area.current;
    if (!a) return null;
    const cw = a.clientWidth - 4;
    const ch = a.clientHeight - 4;
    if (cw <= 0 || ch <= 0) return null;
    return Math.max(Math.min(cw / model.width, ch / model.height, at.fitMax), minScale);
  }, [model.width, model.height, at, minScale]);

  const fit = useCallback(() => {
    const s = fitFor();
    if (s !== null) setFitScale(s);
  }, [fitFor]);

  const measure = useCallback(() => {
    const a = area.current;
    if (!a || !wraps || zoom !== null) return;
    // the outer size: a scroll bar must not change the arrangement that made it
    const w = a.offsetWidth - 4;
    const h = a.offsetHeight - 4;
    if (w <= 0 || h <= 0) return;
    setCard((c) => (c && Math.abs(c.w - w) <= 12 && Math.abs(c.h - h) <= 12 ? c : { w, h }));
  }, [wraps, zoom]);

  useLayoutEffect(() => {
    measure();
    fit();
    const a = area.current;
    if (!a || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      measure();
      fit();
    });
    ro.observe(a);
    return () => ro.disconnect();
  }, [fit, measure]);

  const list = voltageAlarms;
  const safeIdx = list.length ? Math.max(0, Math.min(list.length - 1, idx)) : 0;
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
      if (focused?.classList.contains('dg-hit') && a.contains(focused)) {
        const r = focused.getBoundingClientRect();
        const left = r.left - view.left;
        const top = r.top - view.top;
        if (
          left + r.width > 0 &&
          left < a.clientWidth &&
          top + r.height > 0 &&
          top < a.clientHeight
        ) {
          plate = focused;
          x = left + r.width / 2;
          y = top + r.height / 2;
        }
      }
      // measured from the drawing itself, which stands centred when it is narrower than the card
      const u = (view.left + x - drawing.left) / scale;
      const v = (view.top + y - drawing.top) / scale;
      anchor.current = { u, v, x, y, plate };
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
    if (!at.plate) return;
    // a plate near an edge grows over it: in by what is missing (a plate larger than the card shows its start)
    const r = at.plate.getBoundingClientRect();
    const past = (lo: number, hi: number, size: number) =>
      lo < 0 ? lo : hi > size ? Math.min(hi - size, lo) : 0;
    a.scrollLeft += past(r.left - view.left, r.right - view.left, a.clientWidth);
    a.scrollTop += past(r.top - view.top, r.bottom - view.top, a.clientHeight);
  }, [scale]);

  // the navigator must never cover a label or a plate: if it would, it takes its own row for good
  const clearNav = useCallback(() => {
    const n = nav.current;
    const a = area.current;
    if (!n || !a || n.classList.contains('flow')) return;
    // not before the drawing of this card's size is on screen
    if (wraps && !card) return;
    // the first drawing is at 100 %, before "Fit" is applied: what it covers then must not move the navigator
    const want = fitFor();
    if (zoom === null && want !== null && Math.abs(want - scale) > 0.0001) return;
    const nr = n.getBoundingClientRect();
    const view = a.getBoundingClientRect();
    let hit = false;
    body.current
      ?.querySelectorAll('.dg-zoom button,.dg-svg .dg-t,.dg-svg svg svg,.dg-svg .dg-hit')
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
  }, [fitFor, zoom, scale, wraps, card]);
  useLayoutEffect(clearNav, [clearNav, scale, model, list.length]);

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
  const canZoomOut = scale > minScale + 0.001;
  /** The next step above or below the scale on screen (which may be a "Fit" scale between two steps). */
  const step = (dir: 1 | -1) => {
    const next =
      dir > 0
        ? zooms.find((z) => z > scale + 0.001)
        : [...zooms].reverse().find((z) => z < scale - 0.001);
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
    const want = fitFor();
    if (!a || !main || opened.current || zoom !== null || want === null) return;
    if (Math.abs(want - scale) > 0.0001) return;
    opened.current = true;
    const left = (main.cxI - at.plateW / 2) * scale;
    const right = (main.cxI + at.plateW / 2) * scale;
    if (main.supply || main.incomerDeviceId)
      if (right > a.clientWidth) a.scrollLeft = (left + right - a.clientWidth) / 2;
  }, [fitFor, model, scale, zoom, at]);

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
            ['Power', fmtKwText(tipLive.kw)],
            ['Voltage L-L', fmtVoltText(tipLive.vll)],
            ['Current', tipLive.iAvg === null ? '—' : `${fmtNumber(tipLive.iAvg, 1)} A`],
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
        onScroll={clearNav}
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
        Power and current are live. Energy this shift is updated about every 5 minutes.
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
                      : `${fmtNumber(tipData.kwh, 1)} kWh${tipData.energyLabel === 'Shift, partial' ? ', partial' : ''}`}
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
      <div className={`dg-nav${flow ? ' flow' : ''}`} ref={nav} data-testid="dg-nav">
        <div className="dg-nav-title">Recent Voltage Alarms</div>
        <div className="dg-nav-row">
          <button
            type="button"
            className="dg-nav-btn"
            aria-label="Older voltage alarm"
            disabled={!list.length || safeIdx >= list.length - 1}
            onClick={() => setIdx(safeIdx + 1)}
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
            disabled={!list.length || safeIdx <= 0}
            onClick={() => setIdx(safeIdx - 1)}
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
        <div className="dg-nav-who">{who}</div>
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
