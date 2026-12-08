import { memo, useId } from 'react';
import { useHref } from 'react-router-dom';
import type { MouseEvent } from 'react';
import { GEO, layoutOf, titleRoom, type Rect } from './layout';
import {
  LEVEL_WORD,
  TYPE_DASH,
  connectionLabel,
  deviceLabel,
  endpointText,
  type CommsConnection,
  type CommsDevice,
  type CommsLevel,
  type CommsModel,
  type CommsStatus,
} from './model';
import './comms.css';

/** Status icon centred at (cx, cy): a check, or "!" (amber = attention, red = offline). Drawn as paths, not text. */
export type IconKind = 'ok' | 'warn' | 'bad' | 'idle';

export function StatusIcon({ cx, cy, kind }: { cx: number; cy: number; kind: IconKind }) {
  return (
    <g className={`cm-ico ${kind}`} aria-hidden="true">
      <circle cx={cx} cy={cy} r={7} />
      {kind === 'ok' ? (
        <path d={`M${cx - 3.4} ${cy + 0.2}l2.4 2.5 4.4-5`} />
      ) : kind === 'idle' ? (
        <path d={`M${cx - 3.2} ${cy}H${cx + 3.2}`} />
      ) : (
        <>
          <path d={`M${cx} ${cy - 3.8}V${cy + 0.9}`} />
          <circle className="cm-dot" cx={cx} cy={cy + 3.4} r={1.1} />
        </>
      )}
    </g>
  );
}

const iconKind = (s: CommsStatus): IconKind =>
  s === 'ok' ? 'ok' : s === 'attention' ? 'warn' : 'bad';

interface NodeProps {
  r: Rect;
  title: string;
  fullTitle?: string;
  sub: string;
  /** Frame state (the mockup's ok / warn / bad). */
  level: CommsLevel;
  icon: IconKind;
  tag?: string;
  tagKind?: 'ok' | 'warn' | 'bad' | 'type';
  hatch?: string;
  /** The node's accessible name comes from its own aria-label, so the drawn text is hidden from AT (axe label-content-name-mismatch). */
  hideText?: boolean;
}

function NodeBody({
  r,
  title,
  fullTitle,
  sub,
  level,
  icon,
  tag,
  tagKind,
  hatch,
  hideText,
}: NodeProps) {
  return (
    <>
      {fullTitle && <title>{`${fullTitle}. ${sub}`}</title>}
      <rect className="cm-frame" x={r.x} y={r.y} width={r.w} height={r.h} rx={6} />
      {hatch && (
        <rect
          className="dg-hatch"
          x={r.x}
          y={r.y}
          width={r.w}
          height={r.h}
          rx={6}
          fill={`url(#${hatch})`}
        />
      )}
      <StatusIcon cx={r.x + 14} cy={r.y + 16} kind={icon} />
      {/* a nested svg clips a long name to the room left of the tag, and the full text stays readable */}
      <svg x={r.x + 26} y={r.y} width={titleRoom(r.w, tag)} height={26}>
        <text className="dg-t dg-nt" x={0} y={20} aria-hidden={hideText || undefined}>
          {title}
        </text>
      </svg>
      {tag && (
        <text
          className={`dg-t cm-tag ${tagKind ?? level}`}
          x={r.x + r.w - 10}
          y={r.y + 20}
          textAnchor="end"
          aria-hidden={hideText || undefined}
        >
          {tag}
        </text>
      )}
      <text className="dg-t dg-ns" x={r.x + 14} y={r.y + 37} aria-hidden={hideText || undefined}>
        {sub}
      </text>
    </>
  );
}

const Meter = memo(function Meter({
  d,
  r,
  hatch,
  onOpen,
}: {
  d: CommsDevice;
  r: Rect;
  hatch: string;
  onOpen: (id: string) => void;
}) {
  const level: CommsLevel = d.status === 'offline' ? 'bad' : 'ok';
  const href = useHref(`/diagrams/device/${encodeURIComponent(d.id)}`);
  // a plain left click navigates in-app; a modified click or middle click is left to the browser (new tab)
  const click = (e: MouseEvent) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    onOpen(d.id);
  };
  return (
    <g
      className={`dg-node cm-meter ${level}${d.status === 'offline' ? ' off' : ''}`}
      data-device={d.id}
      data-status={d.status}
    >
      <NodeBody
        hideText
        r={r}
        title={d.name}
        fullTitle={d.name}
        sub={d.sub}
        level={level}
        icon={iconKind(d.status)}
        tag={d.tag}
        tagKind={d.status === 'offline' ? 'bad' : 'warn'}
        hatch={d.status === 'offline' ? hatch : undefined}
      />
      {/* a real link over the node: a transparent rect, no text, so its aria-label never mismatches. Enter
          follows it; Space does not (links are not buttons). */}
      <a
        className="cm-link"
        href={href}
        data-testid={`comms-link-${d.id}`}
        aria-label={deviceLabel(d)}
        onClick={click}
      >
        <rect className="cm-hit" x={r.x} y={r.y} width={r.w} height={r.h} rx={6} />
      </a>
    </g>
  );
});

function connTitle(c: CommsConnection): string {
  const ep = endpointText(c.endpoint);
  return `${c.id} (${c.typeLabel}${ep ? `, ${ep}` : ''})`;
}

export interface CommsDiagramProps {
  model: CommsModel;
  onOpen: (deviceId: string) => void;
}

/** The layered SVG: diagram server, collector, connections, meters (mockup shot 12). */
export const CommsDiagram = memo(function CommsDiagram({ model, onOpen }: CommsDiagramProps) {
  const L = layoutOf(model);
  const patId = `dg-hatch-${useId().replace(/:/g, '')}`;
  const { X, headY } = GEO;
  const heads: [number, string][] = [
    [X.srv, 'Diagram server'],
    [X.col, 'Collector'],
    [X.gw, 'Connections'],
    [X.mt, 'Meters'],
  ];
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={`0 0 ${L.width} ${L.height}`}
      width={L.width}
      height={L.height}
      role="group"
      aria-label="Communications diagram"
      data-testid="comms-svg"
    >
      <defs>
        {/* DEV-022 hatch: #6b7480, 1.4 px every 5 px at 45 degrees */}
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
      {heads.map(([x, s]) => (
        <text key={s} className="dg-t dg-ch" x={x} y={headY}>
          {s}
        </text>
      ))}
      {/* links first, under the boxes */}
      <path className="dg-link ok" d={L.serverPath} />
      {model.connections.map((c, i) => {
        const b = L.blocks[i]!;
        const dash = TYPE_DASH[c.type];
        return (
          <g key={c.id}>
            <path
              className={`dg-link ${c.level}`}
              d={b.path}
              data-type={c.type}
              style={{ strokeDasharray: dash || 'none' }}
            />
            {c.devices.map((d, j) => (
              <path
                key={d.id}
                className={`dg-link ${d.status === 'offline' ? 'bad' : 'ok'}`}
                d={b.meters[j]!.path}
              />
            ))}
          </g>
        );
      })}
      <g
        className="dg-node ok"
        role="group"
        aria-label={`Diagram server, running, version ${model.server.version}`}
      >
        <NodeBody r={L.server} title="Diagram server" sub="Running" level="ok" icon="ok" />
      </g>
      <g
        className={`dg-node ${model.collector.level}`}
        role="group"
        aria-label={`Collector, ${LEVEL_WORD[model.collector.level]}, ${model.collector.sub}. ${model.collector.applied}`}
        data-testid="comms-collector"
        data-level={model.collector.level}
      >
        <NodeBody
          r={L.collector}
          title="Collector"
          fullTitle={`Collector (${model.collector.applied})`}
          sub={model.collector.sub}
          level={model.collector.level}
          icon={
            model.collector.level === 'ok'
              ? 'ok'
              : model.collector.level === 'warn'
                ? 'warn'
                : 'bad'
          }
          tag={model.collector.level === 'bad' ? 'Offline' : ''}
          hatch={model.collector.level === 'bad' ? patId : undefined}
        />
      </g>
      {model.connections.map((c, i) => {
        const b = L.blocks[i]!;
        return (
          <g key={c.id}>
            <g
              className={`dg-node ${c.level}`}
              role="group"
              aria-label={connectionLabel(c)}
              data-testid={`comms-conn-${c.id}`}
              data-level={c.level}
              data-type={c.type}
            >
              <NodeBody
                r={b.box}
                title={c.id}
                fullTitle={connTitle(c)}
                sub={c.sub}
                level={c.level}
                icon={c.level}
                tag={c.typeTag}
                tagKind="type"
                hatch={c.level === 'bad' ? patId : undefined}
              />
            </g>
            {c.devices.map((d, j) => (
              <Meter key={d.id} d={d} r={b.meters[j]!} hatch={patId} onOpen={onOpen} />
            ))}
          </g>
        );
      })}
    </svg>
  );
});
