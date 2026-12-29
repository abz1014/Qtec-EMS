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
import type { KeyboardEvent, MouseEvent } from 'react';
import type { AlarmDto } from '@qtech-ems/contracts';
import { SLD_SVG, type SldName } from '@/design/icons/sldMarkup';
import { fmtNumber } from '@/shared/lib/format';
import { fmtSiteDateTime } from '@/shared/lib/time';
import { M, plateSizeFor, sideName, type OlBranch, type OlItem, type OneLineModel } from './layout';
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

function Breaker({ cx, y }: { cx: number; y: number }) {
  return (
    <>
      <rect x={cx - 7} y={y} width={14} height={22} fill="#fff" />
      <path className="dg-zig" d={`M${cx} ${y}v3l-5 3 10 5-10 5 5 3v3`} fill="none" />
      <circle cx={cx} cy={y} r={1.8} fill="#111" />
      <circle cx={cx} cy={y + 22} r={1.8} fill="#111" />
    </>
  );
}

interface TProps {
  x: number;
  y: number;
  cls?: string;
  anchor?: 'start' | 'middle' | 'end';
  children: string;
  title?: string;
  testId?: string;
}
function T({ x, y, cls, anchor, children, title, testId }: TProps) {
  const text = (
    <text
      className={`dg-t ${cls ?? ''}`.trim()}
      x={x}
      y={y}
      textAnchor={anchor}
      data-testid={testId}
    >
      {children}
    </text>
  );
  // the hover title sits beside the text so the text node itself stays clean
  return title ? (
    <g>
      <title>{title}</title>
      {text}
    </g>
  ) : (
    text
  );
}

/**
 * A utility or incomer name beside its icon: right-aligned in a fixed column, so it is wrapped on two lines and cut
 * with an ellipsis at `max` characters instead of running past the edge of the drawing. The full name is on the
 * label's `<title>` (hover and screen readers) whenever it was shortened (B-5, G24).
 */
function SideName({ x, y, max, name }: { x: number; y: number; max: number; name: string }) {
  const lines = sideName(name, max);
  const cut = lines.join(' ') !== name.trim().replace(/\s+/g, ' ');
  const first = lines.length > 1 ? y - 8 : y;
  return (
    <g>
      {cut && <title>{name}</title>}
      {lines.map((line, i) => (
        <T key={i} x={x} y={first + i * 16} anchor="end">
          {line}
        </T>
      ))}
    </g>
  );
}

/** Characters of a 12 px label that fit between `left` and `right` (the same 0.58 em estimate the layout uses). */
const fitChars = (left: number, right: number) => Math.max(8, Math.floor((right - left) / 6.96));

/** Zoom steps of the buttons; the lowest is also the smallest scale of "Fit". */
const ZOOMS = [0.62, 0.8, 1, 1.25, 1.5, 2] as const;
const MIN_SCALE = ZOOMS[0];
const MAX_SCALE = ZOOMS[ZOOMS.length - 1]!;
/** The meter symbol (36) sits in the middle of the plate's place. */
const SYMBOL_DY = (M.plateH - 36) / 2;

interface MeterGProps {
  deviceId: string;
  name: string;
  cx: number;
  /** Top of the meter's plate. */
  plateY: number;
  off: boolean;
  badge?: MeterBadge;
  hatch: string;
  /** Device id of the meter highlighted by the voltage alarm navigator. */
  hl: string | null;
}

/** Clickable meter symbol with the alarm badge and the highlight ring. */
const MeterG = memo(function MeterG(props: MeterGProps) {
  const { deviceId, name, cx, plateY, off, badge, hatch, hl } = props;
  const y = plateY + SYMBOL_DY;
  return (
    <g
      className={`dg-meter${off ? ' off' : ''}${hl === deviceId ? ' hl' : ''}`}
      data-device={deviceId}
      tabIndex={0}
      role="link"
      aria-label={`${name} - open device page`}
    >
      <rect className="dg-hit" x={cx - 20} y={y - 2} width={40} height={40} fill="transparent" />
      <Sld name="meter" x={cx - 18} y={y} size={36} />
      {off && (
        <rect
          className="dg-hatch"
          x={cx - 18}
          y={y}
          width={36}
          height={36}
          rx={5}
          fill={`url(#${hatch})`}
        />
      )}
      <rect className="dg-ring" x={cx - 23} y={y - 5} width={46} height={46} rx={6} fill="none" />
      {badge && (
        <g className={`dg-badge p-${badge.letter}`} data-testid={`dg-badge-${deviceId}`}>
          <title>{`${badge.count} alarm${badge.count === 1 ? '' : 's'}, highest priority ${badge.priority}`}</title>
          <circle cx={cx - 18} cy={y} r={7.5} />
          <text className="dg-bt" x={cx - 18} y={y + 3.4} textAnchor="middle">
            {badge.letter}
          </text>
        </g>
      )}
    </g>
  );
});

interface DiagramProps {
  model: OneLineModel;
  live: LiveMap;
  badges: ReadonlyMap<string, MeterBadge>;
  /** Utility temperature; null hides it. */
  tempC: number | null;
  /** Highest voltage reading direction memory lives here, not in the page. */
  highlightDeviceId: string | null;
  scale: number;
}

type Trend = 'up' | 'down';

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
  tempC,
  highlightDeviceId,
  scale,
}: DiagramProps) {
  const patId = `dg-hatch-${useId().replace(/:/g, '')}`;
  const trend = useTrend(model.branches, live);
  const nodes: JSX.Element[] = [];
  const off = (id: string | null) => !(id && live.get(id)?.online);
  const kwOf = (ids: readonly string[]) => fmtKwText(sumKw(ids, live));

  // supplies: one utility column per supply, wired to every branch it feeds
  const bySupply = new Map<string, OlBranch[]>();
  for (const b of model.branches)
    if (b.supply) bySupply.set(b.supply.id, [...(bySupply.get(b.supply.id) ?? []), b]);
  let firstUtility = true;

  model.branches.forEach((b) => {
    const { cxI } = b;
    const k = b.key;
    const fed = b.supply ? (bySupply.get(b.supply.id) ?? [b]) : [b];
    if (b.supply && b.drawsUtility && b.cxU !== null) {
      const cu = b.cxU;
      const lastCx = Math.max(...fed.map((x) => x.cxI));
      const supplyKw = kwOf(fed.flatMap((x) => x.totalDeviceIds));
      nodes.push(
        <g key={`${k}-u`} data-testid={`dg-supply-${b.supply.id}`}>
          <path className="dg-w" d={`M${cu} 40V16H${lastCx}`} />
          <Sld name="utility" x={cu - 18} y={40} size={36} />
          <SideName x={cu - 26} y={62} max={fitChars(4, cu - 26)} name={b.supply.name} />
          <path className="dg-w" d={`M${cu} 76V152`} />
          <Breaker cx={cu} y={84} />
          <g className="dg-meter dg-static">
            <Sld name="meter" x={cu - 18} y={116} size={36} />
          </g>
          <T x={cu} y={176} cls="dg-kw" anchor="middle">
            {supplyKw}
          </T>
          {firstUtility && tempC !== null && (
            <g data-testid="dg-temp">
              <g fill="none" stroke="#111" strokeWidth={1.6}>
                <rect x={cu + 31} y={88} width={6} height={18} rx={3} />
                <circle cx={cu + 34} cy={110} r={5} fill="#e0262d" />
              </g>
              <path d={`M${cu + 34} 96v10`} stroke="#e0262d" strokeWidth={2.6} />
              <T x={cu + 46} y={106} cls="dg-kw">{`${fmtNumber(tempC, 0)} °C`}</T>
            </g>
          )}
        </g>,
      );
      firstUtility = false;
    }
    // feeder wire from the supply line (or the top) down to the transformer or the bus
    // the wire down from the supply line; a branch with no supply starts at its transformer or bus (no dangling stub)
    if (b.supply) nodes.push(<path key={`${k}-t0`} className="dg-w" d={`M${cxI} 16V52`} />);
    if (b.transformer) {
      const t = b.transformer;
      nodes.push(
        <g key={`${k}-x`} data-testid={`dg-transformer-${t.id}`}>
          <circle cx={cxI} cy={65} r={12} fill="#fff" stroke="#111" strokeWidth={1.6} />
          <circle cx={cxI} cy={79} r={12} fill="#fff" stroke="#111" strokeWidth={1.6} />
          <T x={cxI + 22} y={76} anchor="start">
            {t.name}
          </T>
          {t.ratingKva ? (
            <T x={cxI + 22} y={92} cls="dg-sub" anchor="start">
              {`${fmtNumber(t.ratingKva, 0)} kVA`}
            </T>
          ) : null}
          <path className="dg-w" d={`M${cxI} 92V${M.busY}`} />
        </g>,
      );
    } else nodes.push(<path key={`${k}-w`} className="dg-w" d={`M${cxI} 52V${M.busY}`} />);

    // incomer
    nodes.push(<Breaker key={`${k}-ib`} cx={cxI} y={104} />);
    if (b.incomerDeviceId) {
      const id = b.incomerDeviceId;
      const l = live.get(id);
      const t = trend.get(id) ?? 'up';
      // the voltage arrow stands to the right of the incomer's plate
      const trendX = cxI + M.plateW / 2 + 8;
      const trendY = M.incomerTop + M.plateH / 2 - 13;
      nodes.push(
        <g key={`${k}-i`}>
          <MeterG
            hatch={patId}
            hl={highlightDeviceId}
            deviceId={id}
            name={b.incomerName}
            cx={cxI}
            plateY={M.incomerTop}
            off={off(id)}
            badge={badges.get(id)}
          />
          <SideName
            x={cxI - M.plateW / 2 - 8}
            y={M.incomerTop + M.plateH / 2}
            max={fitChars(b.cxU !== null ? b.cxU - 20 : b.x0 + 4, cxI - M.plateW / 2 - 8)}
            name={b.incomerName}
          />
          <g className={`dg-trend ${t}`} data-testid={`dg-trend-${id}`}>
            <title>{t === 'up' ? 'Voltage rising' : 'Voltage falling'}</title>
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
          </g>
          <T
            x={cxI + 24}
            y={M.incomerTop + SYMBOL_DY + 22}
            cls={`dg-kw${l?.online ? '' : ' off'}`}
            anchor="start"
            testId={`dg-kw-${id}`}
          >
            {l?.online ? fmtKwText(l.kw) : '—'}
          </T>
        </g>,
      );
    }
    // main bus
    const bv = busVoltage(
      b.incomerDeviceId ? [b.incomerDeviceId] : b.roots.flatMap((r) => r.busDeviceIds),
      live,
    );
    nodes.push(
      <g key={`${k}-b`}>
        <path className="dg-bus" d={`M${b.busX1} ${M.busY}H${b.busX2}`} />
        <title>{busTitle(bv)}</title>
        <text
          className="dg-t dg-kw dg-pre"
          x={cxI + 16}
          y={M.busY - 8}
          textAnchor="start"
          data-testid={`dg-bus-${b.key}`}
        >
          {bv.value === null && sumKw(b.totalDeviceIds, live) === null
            ? '—'
            : `${fmtVoltText(bv.value)}   ${kwOf(b.totalDeviceIds)}`}
        </text>
      </g>,
    );
  });

  // drops
  const drop = (it: OlItem) => {
    const n = it.node;
    const { cx, y0 } = it;
    const els: JSX.Element[] = [];
    const id = n.deviceId;
    const l = id ? live.get(id) : undefined;
    if (it.kind === 'leaf') {
      els.push(<path key="w" className="dg-w" d={`M${cx} ${y0}V${y0 + M.leafLoad}`} />);
      els.push(<Breaker key="br" cx={cx} y={y0 + M.breaker} />);
      if (id)
        els.push(
          <g key="m">
            <MeterG
              hatch={patId}
              hl={highlightDeviceId}
              deviceId={id}
              name={n.name}
              cx={cx}
              plateY={y0 + M.plateTop}
              off={off(id)}
              badge={badges.get(id)}
            />
            <T
              x={cx + 24}
              y={y0 + M.plateTop + SYMBOL_DY + 22}
              cls={`dg-kw${l?.online ? '' : ' off'}`}
              anchor="start"
              testId={`dg-kw-${id}`}
            >
              {l?.online ? fmtKwText(l.kw) : '—'}
            </T>
          </g>,
        );
      const ic = (LOAD_ICONS.has(n.icon) ? n.icon : 'generic') as SldName;
      els.push(
        <g key="l" className={`dg-load${off(id) ? ' off' : ''}`} data-load={n.id}>
          <Sld name={ic} x={cx - 16} y={y0 + M.leafLoad} size={32} />
        </g>,
      );
      it.nameLines.forEach((line, i) =>
        els.push(
          <T key={`n${i}`} x={cx} y={y0 + M.leafName + i * 18} anchor="middle">
            {line}
          </T>,
        ),
      );
    } else {
      els.push(<path key="w" className="dg-w" d={`M${cx} ${y0}V${it.busY}`} />);
      els.push(<Breaker key="br" cx={cx} y={y0 + M.breaker} />);
      if (id)
        els.push(
          <g key="m">
            <MeterG
              hatch={patId}
              hl={highlightDeviceId}
              deviceId={id}
              name={n.name}
              cx={cx}
              plateY={y0 + M.plateTop}
              off={off(id)}
              badge={badges.get(id)}
            />
            <T
              x={cx + 24}
              y={y0 + M.plateTop + SYMBOL_DY + 22}
              cls={`dg-kw${l?.online ? '' : ' off'}`}
              anchor="start"
              testId={`dg-kw-${id}`}
            >
              {l?.online ? fmtKwText(l.kw) : '—'}
            </T>
          </g>,
        );
      else
        els.push(
          <T
            key="gk"
            x={cx + 12}
            y={y0 + M.kwY}
            cls="dg-kw"
            anchor="start"
            testId={`dg-gkw-${it.id}`}
          >
            {kwOf(it.sumDeviceIds)}
          </T>,
        );
      const bv = busVoltage(it.busDeviceIds, live);
      els.push(<path key="bus" className="dg-bus" d={`M${it.busX1} ${it.busY}H${it.busX2}`} />);
      els.push(
        <T
          key="gv"
          x={cx - 8}
          y={it.busY - 8}
          cls="dg-kw"
          anchor="end"
          title={busTitle(bv)}
          testId={`dg-gv-${it.id}`}
        >
          {fmtVoltText(bv.value)}
        </T>,
      );
      els.push(
        <T key="gn" x={cx} y={it.nameY} cls="dg-gn" anchor="middle">
          {n.name}
        </T>,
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
      data-plate={plateSizeFor(M.plateW * scale)}
      data-highlight={highlightDeviceId ?? undefined}
    >
      <defs>
        <pattern
          id={patId}
          width={5}
          height={5}
          patternUnits="userSpaceOnUse"
          patternTransform="rotate(45)"
        >
          <line x1={0} y1={0} x2={0} y2={5} stroke="#6b7480" strokeWidth={1.4} />
        </pattern>
      </defs>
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
}

interface Tip {
  id: string;
  x: number;
  y: number;
}

/** The one-line diagram card body: SVG fitted to the card, hover tooltip, click-through, voltage alarm navigator. */
export function OneLine({
  model,
  live,
  badges,
  tempC,
  names,
  voltageAlarms,
  now,
  onOpen,
}: OneLineProps) {
  const body = useRef<HTMLDivElement>(null);
  const area = useRef<HTMLDivElement>(null);
  const nav = useRef<HTMLDivElement>(null);
  const tipEl = useRef<HTMLDivElement>(null);
  // null = "Fit": the scale follows the card. A chosen zoom is kept while the page is open.
  const [zoom, setZoom] = useState<number | null>(null);
  const [fitScale, setFitScale] = useState(1);
  const scale = zoom ?? fitScale;
  const [flow, setFlow] = useState(false);
  const [tip, setTip] = useState<Tip | null>(null);
  const [idx, setIdx] = useState(0);

  const fit = useCallback(() => {
    const a = area.current;
    if (!a) return;
    const cw = a.clientWidth - 4;
    const ch = a.clientHeight - 4;
    if (cw <= 0 || ch <= 0) return;
    setFitScale(Math.max(Math.min(cw / model.width, ch / model.height, 1.25), MIN_SCALE));
  }, [model.width, model.height]);

  useLayoutEffect(() => {
    fit();
    const a = area.current;
    if (!a || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(fit);
    ro.observe(a);
    return () => ro.disconnect();
  }, [fit]);

  const list = voltageAlarms;
  const safeIdx = list.length ? Math.max(0, Math.min(list.length - 1, idx)) : 0;
  const current = list[safeIdx];
  const hlId = current?.deviceId ?? null;
  const onDiagram = hlId !== null && model.meterDeviceIds.includes(hlId);

  // the navigator must never cover diagram labels: if it would, it takes its own row for good
  useLayoutEffect(() => {
    if (flow) return;
    const n = nav.current;
    if (!n) return;
    const nr = n.getBoundingClientRect();
    let hit = false;
    body.current?.querySelectorAll('.dg-zoom button,.dg-svg text,.dg-svg svg svg').forEach((e) => {
      const r = e.getBoundingClientRect();
      if (
        r.width &&
        r.left < nr.right + 6 &&
        r.right > nr.left - 6 &&
        r.top < nr.bottom + 6 &&
        r.bottom > nr.top - 6
      )
        hit = true;
    });
    if (hit) setFlow(true);
  }, [scale, flow, model, list.length]);

  const deviceOf = (t: EventTarget | null): string | null => {
    const g = (t as Element | null)?.closest?.('.dg-meter[data-device]');
    return g ? g.getAttribute('data-device') : null;
  };
  const move = (e: MouseEvent) => {
    const id = deviceOf(e.target);
    const b = body.current;
    if (!id || !b) {
      setTip(null);
      return;
    }
    const r = b.getBoundingClientRect();
    const tw = tipEl.current?.offsetWidth ?? 190;
    const th = tipEl.current?.offsetHeight ?? 110;
    const x = Math.max(4, Math.min(e.clientX - r.left + 14, r.width - tw - 6));
    const y = Math.max(4, Math.min(e.clientY - r.top + 14, r.height - th - 6));
    setTip({ id, x, y });
  };
  const canZoomIn = scale < MAX_SCALE - 0.001;
  const canZoomOut = scale > MIN_SCALE + 0.001;
  /** The next step above or below the scale on screen (which may be a "Fit" scale between two steps). */
  const step = (dir: 1 | -1) => {
    const next =
      dir > 0
        ? ZOOMS.find((z) => z > scale + 0.001)
        : [...ZOOMS].reverse().find((z) => z < scale - 0.001);
    if (next !== undefined) setZoom(next);
  };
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
    else if (e.key === '0') setZoom(1);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Enter') return;
    const id = deviceOf(e.target);
    if (id) onOpen(id);
  };

  const tipLive = tip ? live.get(tip.id) : undefined;
  const tipName = tip ? (names.get(tip.id) ?? tip.id) : '';
  const rows = useMemo(
    () =>
      tipLive?.online
        ? ([
            ['Power', fmtKwText(tipLive.kw)],
            ['Voltage L-L', fmtVoltText(tipLive.vll)],
            ['Current', tipLive.iAvg === null ? '—' : `${fmtNumber(tipLive.iAvg, 1)} A`],
            ['Power factor', tipLive.pf === null ? '—' : fmtNumber(tipLive.pf, 2)],
          ] as const)
        : null,
    [tipLive],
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
          onClick={() => setZoom(1)}
        >
          100%
        </button>
      </div>
      <div
        className="dg-area"
        ref={area}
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
          role="presentation"
        >
          <Diagram
            model={model}
            live={live}
            badges={badges}
            tempC={tempC}
            highlightDeviceId={hlId}
            scale={scale}
          />
        </div>
      </div>
      <div className="dg-foot">Values are live (5 s).</div>
      <div
        className="dg-tip"
        role="tooltip"
        ref={tipEl}
        style={tip ? { display: 'block', left: tip.x, top: tip.y } : undefined}
      >
        {tip && (
          <>
            <b>{tipName}</b>
            {rows ? (
              rows.map(([k, v]) => (
                <div key={k}>
                  {k} <span>{v}</span>
                </div>
              ))
            ) : (
              <div className="bad">
                {tipLive?.lastSeen
                  ? `Offline - last seen ${fmtSiteDateTime(Date.parse(tipLive.lastSeen))}`
                  : 'Offline - never connected'}
              </div>
            )}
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
