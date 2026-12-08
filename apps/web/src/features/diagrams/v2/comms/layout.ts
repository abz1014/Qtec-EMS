import type { CommsModel } from './model';

/** Geometry of the mockup's communications diagram (js/views/diagrams.js renderComms), unchanged. */
export const GEO = {
  W: 1060,
  X: { srv: 16, col: 236, gw: 470, mt: 730 },
  WD: { srv: 160, col: 170, gw: 190, mt: 300 },
  rowH: 56,
  boxH: 44,
  meterH: 42,
  top: 46,
  headY: 24,
  minBlock: 84,
  pad: 12,
  jogCol: 32,
  jogGw: 24,
} as const;

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface MeterBox extends Rect {
  /** Link from the connection's right edge to this meter. */
  path: string;
}
export interface BlockBox extends Rect {
  /** The connection box, centred in the block. */
  box: Rect;
  /** Link from the collector to the connection. */
  path: string;
  meters: MeterBox[];
}
export interface CommsLayout {
  width: number;
  height: number;
  server: Rect;
  collector: Rect;
  /** Link from the server to the collector. */
  serverPath: string;
  blocks: BlockBox[];
}

/** Layout from the number of meters per connection only, so it is cheap and testable at any scale. */
export function layoutComms(counts: readonly number[]): CommsLayout {
  const { X, WD, rowH, boxH, meterH, top, minBlock, pad } = GEO;
  let y: number = top;
  const spans = counts.map((n) => {
    const h = Math.max(n * rowH, minBlock) + pad;
    const s = { y, h, n };
    y += h;
    return s;
  });
  const height = y + 10;
  const midY = (top + y - pad) / 2;
  const blocks: BlockBox[] = spans.map((b) => {
    const gy = b.y + b.h / 2;
    const meters: MeterBox[] = Array.from({ length: b.n }, (_, i) => {
      const my = b.y + (b.h - b.n * rowH) / 2 + i * rowH + rowH / 2;
      return {
        x: X.mt,
        y: my - meterH / 2,
        w: WD.mt,
        h: meterH,
        path: `M${X.gw + WD.gw} ${gy}H${X.gw + WD.gw + GEO.jogGw}V${my}H${X.mt}`,
      };
    });
    return {
      x: X.gw,
      y: b.y,
      w: WD.gw,
      h: b.h,
      box: { x: X.gw, y: gy - boxH / 2, w: WD.gw, h: boxH },
      path: `M${X.col + WD.col} ${midY}H${X.col + WD.col + GEO.jogCol}V${gy}H${X.gw}`,
      meters,
    };
  });
  return {
    width: GEO.W,
    height,
    server: { x: X.srv, y: midY - boxH / 2, w: WD.srv, h: boxH },
    collector: { x: X.col, y: midY - boxH / 2, w: WD.col, h: boxH },
    serverPath: `M${X.srv + WD.srv} ${midY}H${X.col}`,
    blocks,
  };
}

export const layoutOf = (m: CommsModel): CommsLayout =>
  layoutComms(m.connections.map((c) => c.devices.length));

/** Width left for a node's name beside its right-hand tag (the name is clipped to this). */
export const titleRoom = (boxW: number, tag: string | undefined): number =>
  Math.max(20, boxW - 26 - (tag ? tag.length * 6.4 + 18 : 8));
