/**
 * The symbols of the one-line in the owner's design: the breaker, the two-winding transformer and the
 * illustrated sources (utility tower, solar panel, generator). Nothing moves, glows or has a gradient. Replace a
 * drawing here; the layout only needs the boxes to stay the size they are.
 */
import type { ReactElement } from 'react';

export type BreakerState = 'closed' | 'open' | 'notMonitored' | 'commLost';
export type RunState = 'running' | 'off' | 'unknown';
export type Winding = 'delta' | 'star';
export type EquipmentKind = 'utility' | 'solar' | 'generator';

const LINE = '#1d252b';
const GREEN = '#0b8a3c';
const PAPER = '#ffffff';

/** The colours of the lines and the look of a breaker in each state: its disc, its ring and the mark on it. */
export const SLD_COLOURS = {
  line: LINE,
  dead: '#9aa4ab',
  paper: PAPER,
  breaker: {
    closed: { fill: '#c8281e', ring: LINE, width: 2, mark: '' },
    open: { fill: PAPER, ring: GREEN, width: 2.4, mark: '' },
    // Owner 2026-12-29: "for now show them green". Filled, so that it never reads as the hollow "open".
    notMonitored: { fill: GREEN, ring: LINE, width: 2, mark: '' },
    commLost: { fill: '#f2b705', ring: LINE, width: 2, mark: '!' },
  },
};

/** Each drawing's box at scale 1. The wire joins it at the horizontal centre. */
export const EQUIPMENT_SIZE: Record<EquipmentKind, { w: number; h: number }> = {
  utility: { w: 120, h: 140 },
  solar: { w: 160, h: 130 },
  generator: { w: 160, h: 120 },
};
/**
 * How far right of its centre line each drawing really reaches at half its height, where a wire leaves it: the
 * tower's right leg, the solar panel's slanted edge, the generator's cabinet.
 */
export const EQUIPMENT_EDGE: Record<EquipmentKind, number> = {
  utility: 11,
  solar: 55,
  generator: 64,
};
/** The breaker's box at scale 1: connected at the middle of its short sides. */
export const BREAKER = { w: 24, h: 44 };
/** The transformer's box at scale 1, connected the same way. */
export const TRANSFORMER = { w: 32, h: 50 };
/** Diesel level in percent below which the screen turns amber, then red. */
export const DIESEL_LIMITS = { amber: 30, red: 15 };

const BREAKER_WORDS: Record<BreakerState, string> = {
  closed: 'closed',
  open: 'open',
  notMonitored: 'position not monitored',
  commLost: 'communication lost',
};
/** The double chevrons of a withdrawable breaker and the stubs to its disc, from the top end at (0, 0). */
const BREAKER_ARMS =
  'M0 0V2M-6 7L0 1.5L6 7M-6 12L0 6.5L6 12M0 6.5V15' +
  'M0 44V42M-6 37L0 42.5L6 37M-6 32L0 37.5L6 32M0 37.5V29';

/** Turn a drawing on its side around (cx, cy), at scale k. */
const placed = (cx: number, cy: number, k: number, lying: boolean) =>
  `translate(${cx} ${cy}) rotate(${lying ? -90 : 0}) scale(${k})`;

export function Breaker({
  cx,
  cy,
  k,
  lying = false,
  label,
  state,
}: {
  cx: number;
  cy: number;
  k: number;
  lying?: boolean;
  label: string;
  state: BreakerState;
}) {
  const look = SLD_COLOURS.breaker[state];
  const said = `${label}: ${BREAKER_WORDS[state]}`;
  return (
    <g
      className="dg-breaker"
      data-state={state}
      role="img"
      aria-label={said}
      transform={placed(cx, cy, k, lying)}
    >
      <title>{said}</title>
      <g transform={`translate(0 ${-BREAKER.h / 2})`}>
        <path
          d={BREAKER_ARMS}
          fill="none"
          stroke={SLD_COLOURS.line}
          strokeWidth={2}
          strokeLinejoin="round"
        />
        <circle cy={22} r={6.5} fill={look.fill} stroke={look.ring} strokeWidth={look.width} />
        {look.mark && (
          // Upright also when the breaker lies.
          <text
            y={25.6}
            transform={lying ? 'rotate(90 0 22)' : undefined}
            textAnchor="middle"
            fill={SLD_COLOURS.line}
            style={{ font: "700 10px 'Segoe UI', system-ui, sans-serif" }}
          >
            {look.mark}
          </text>
        )}
      </g>
    </g>
  );
}

/** A winding's sign, around (0, 0). */
const WINDING: Record<Winding, string> = {
  delta: 'M0 -5L6 5H-6Z',
  star: 'M0 -0.75V5.25M0 -0.75L-5.5 -5.25M0 -0.75L5.5 -5.25',
};
/** From the transformer's centre: to each circle's centre, and to each winding sign. */
const CIRCLE_AT = 9;
const SIGN_AT = 14;

/** Two crossing circles with their winding signs; the primary is on top, or on the left when lying. */
export function Transformer({
  cx,
  cy,
  k,
  lying = false,
  primary,
  secondary,
}: {
  cx: number;
  cy: number;
  k: number;
  lying?: boolean;
  primary: Winding;
  secondary: Winding;
}) {
  return (
    <g
      className="dg-transformer"
      transform={placed(cx, cy, k, false)}
      fill="none"
      stroke={SLD_COLOURS.line}
      strokeWidth={2}
      strokeLinejoin="round"
      strokeLinecap="round"
    >
      {[primary, secondary].map((winding, i) => {
        const side = i === 0 ? -1 : 1;
        const at = (d: number) => (lying ? [side * d, 0] : [0, side * d]);
        const [x, y] = at(CIRCLE_AT);
        return (
          <g key={side}>
            <circle cx={x} cy={y} r={15} />
            <path
              d={WINDING[winding]}
              transform={`translate(${at(SIGN_AT).join(' ')})`}
              strokeWidth={1.8}
            />
          </g>
        );
      })}
    </g>
  );
}

const P = {
  steel: '#6c828d',
  dark: '#465a66',
  light: '#c9d3d8',
  pale: '#e9eef0',
  mid: '#93a5ae',
  slab: '#7f939d',
  ink: '#29323a',
  copper: '#d98b45',
  blue: '#2b5fa6',
  sky: '#3f7bc6',
  sun: '#f7bd45',
};

/** The concrete base under a source, from x1 to x2, its bottom at y. */
const slab = (x1: number, x2: number, y: number) => (
  <>
    <path d={`M${x1 + 6} ${y - 14}H${x2 - 6}L${x2 - 2} ${y - 9}H${x1 + 2}Z`} fill={P.light} />
    <path d={`M${x1 + 2} ${y - 9}H${x2 - 2}L${x2} ${y}H${x1}Z`} fill={P.slab} />
  </>
);

/** The left leg of the tower, foot to top; the lattice is strung between it and its mirror image. */
const LEG: [number, number][] = [
  [36, 120],
  [43.2, 99.4],
  [48.2, 79.5],
  [51.5, 60.4],
  [53, 42],
  [53, 27],
  [53, 13],
];
const LATTICE = LEG.slice(1)
  .map(([x, y], i) => {
    const [a, b] = LEG[i]!;
    return `M${a} ${b}L${120 - x} ${y}M${120 - a} ${b}L${x} ${y}M${x} ${y}H${120 - x}`;
  })
  .join('');
/** A cross arm with its bottom at y, reaching r to each side. */
const arm = (y: number, r: number) =>
  `M54 ${y - 10}L${60 - r} ${y}V${y + 3.5}H${60 + r}V${y}L66 ${y - 10}Z`;
const INSULATORS: [number, number][] = [
  [30, 27.5],
  [86, 27.5],
  [20, 49.5],
  [96, 49.5],
];

const UTILITY_ART = (
  <>
    {slab(16, 104, 140)}
    <path d={LATTICE} fill="none" stroke={P.mid} strokeWidth={2} />
    <path
      d="M36 127C47 92 52 66 53 42V13L60 2L67 13V42C68 66 73 92 84 127"
      fill="none"
      stroke={P.steel}
      strokeWidth={4}
      strokeLinejoin="round"
    />
    <path d={arm(24, 32)} fill={P.dark} />
    <path d={arm(46, 42)} fill={P.dark} />
    {INSULATORS.map(([x, y]) => (
      <g key={`${x} ${y}`} fill={P.copper}>
        <rect x={x + 1} y={y} width={2} height={10} />
        <rect x={x - 1} y={y + 1.5} width={6} height={2.4} rx={1} />
        <rect x={x - 1} y={y + 5.2} width={6} height={2.4} rx={1} />
      </g>
    ))}
  </>
);

const SUN_RAYS = Array.from({ length: 24 }, (_, i) => {
  const a = (i * Math.PI) / 12;
  const r = i % 2 ? 20 : 27;
  return `${(116 + r * Math.cos(a)).toFixed(1)} ${(32 + r * Math.sin(a)).toFixed(1)}`;
}).join('L');
const PANEL_GRID =
  [1, 2, 3, 4, 5].map((i) => `M${40 + (80 * i) / 6} 42L${16 + (128 * i) / 6} 92`).join('') +
  'M34 54.5H126M27.5 68H132.5';

const SOLAR_ART = (
  <>
    <path d={`M${SUN_RAYS}Z`} fill={P.sun} />
    <circle cx={116} cy={32} r={15.5} fill="#fbd983" />
    {slab(40, 120, 130)}
    <path d="M72 90H88V117H72Z" fill={P.steel} />
    <path d="M80 90H88V117H80Z" fill={P.dark} />
    <path d="M37 39H123L149 95H11Z" fill={P.pale} stroke={P.mid} strokeWidth={1} />
    <path d="M40 42H120L144 92H16Z" fill={P.blue} />
    <path d="M40 42H80L48 92H16Z" fill={P.sky} />
    <path d={PANEL_GRID} stroke="#b9d2ee" strokeWidth={1.6} />
  </>
);

/** The cabinet, without its screen and lamp. It is yellow whatever the generator does. */
const GENERATOR_BODY = (
  <>
    {slab(8, 152, 120)}
    <path d="M116 9H124V24H116Z" fill={P.dark} />
    <path d="M113 6H127V11H113Z" fill={P.steel} />
    <path d="M14 94H146V107H14Z" fill={P.ink} />
    <path d="M14 94H146V97H14Z" fill={P.dark} />
    <path d="M16 29H144V94H16Z" fill="#f2a72e" />
    <path d="M16 84H144V94H16Z" fill="#d98f1d" />
    <path d="M13 21H147a3 3 0 0 1 3 3V30H10V24a3 3 0 0 1 3-3Z" fill="#d98f1d" />
    <path
      d="M23 41H42M23 48H42M23 55H42M23 62H42M23 69H42M23 76H42"
      stroke={P.ink}
      strokeWidth={3.6}
      strokeLinecap="round"
    />
    <g fill="none" stroke="#b97812" strokeWidth={1.4}>
      <rect x={49} y={34} width={52} height={47} rx={1.5} />
      <rect x={105} y={34} width={33} height={47} rx={1.5} />
    </g>
    <path d="M96 71V77M110 54V62" stroke={P.ink} strokeWidth={3} strokeLinecap="round" />
    <rect x={52} y={37} width={46} height={28} rx={3} fill={P.ink} />
    <rect x={55} y={40} width={32} height={22} rx={1.5} fill="#0e1517" />
    <rect x={58} y={55} width={26} height={4} rx={1} fill="#2c383f" />
  </>
);

const LAMP: Record<RunState, string> = { running: '#22c55e', off: '#e0322a', unknown: '#9aa4ab' };

/** The generator's screen and lamp. A missing or impossible diesel level is dashes and an empty bar. */
function generatorReadings(running: RunState, diesel: number | null): ReactElement {
  const level =
    diesel !== null && Number.isFinite(diesel) && diesel >= 0 && diesel <= 100 ? diesel : null;
  const colour =
    level === null
      ? '#9aa4ab'
      : level < DIESEL_LIMITS.red
        ? '#ff5a4f'
        : level < DIESEL_LIMITS.amber
          ? '#ffb020'
          : '#5bf07a';
  return (
    <>
      <text
        x={71}
        y={51.5}
        textAnchor="middle"
        fill={colour}
        style={{
          fontFamily: "Saira, 'Inter Variable', sans-serif",
          fontSize: 11.5,
          fontWeight: 700,
        }}
      >
        {level === null ? '--' : `${Math.round(level)}%`}
      </text>
      {level !== null && (
        <rect x={58} y={55} width={(26 * level) / 100} height={4} rx={1} fill={colour} />
      )}
      <circle cx={92.5} cy={46} r={3.4} fill={LAMP[running]} stroke="#0e1517" strokeWidth={0.8} />
    </>
  );
}

/** A source's picture: `cx` is its centre line, `y` its top. `running` and `diesel` are the generator's. */
export function Equipment({
  kind,
  cx,
  y,
  k,
  running = 'unknown',
  diesel = null,
}: {
  kind: EquipmentKind;
  cx: number;
  y: number;
  k: number;
  running?: RunState;
  diesel?: number | null;
}) {
  return (
    <g
      className="dg-equipment"
      data-kind={kind}
      aria-hidden="true"
      transform={`translate(${cx - (EQUIPMENT_SIZE[kind].w * k) / 2} ${y}) scale(${k})`}
    >
      {kind === 'utility' && UTILITY_ART}
      {kind === 'solar' && SOLAR_ART}
      {kind === 'generator' && (
        <>
          {GENERATOR_BODY}
          {generatorReadings(running, diesel)}
        </>
      )}
    </g>
  );
}
