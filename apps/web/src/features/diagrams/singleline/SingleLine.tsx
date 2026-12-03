import { useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import type { HierarchyResponse } from '@qtech-ems/contracts';
import { activeAlarmsHref, PRIORITY_META, type MeterAlarmBadge } from '@/features/alarms/model';
import { fmtKw, fmtKwh } from '@/shared/lib/format';
import type { MeterRow } from '@/shared/live/meterRows';
import { layoutSingleLine, type SlNode } from './layout';
import './singleline.css';

const ZOOMS = [0.5, 0.65, 0.8, 1, 1.25, 1.5, 2];

type Tone = 'ok' | 'bad' | 'idle';
const TONE: Record<Tone, { stroke: string; fill: string; text: string }> = {
  ok: { stroke: 'var(--ok)', fill: 'var(--ok-bg)', text: 'var(--ok-text)' },
  bad: { stroke: 'var(--bad)', fill: 'var(--bad-bg)', text: 'var(--bad-text)' },
  idle: { stroke: 'var(--muted)', fill: 'var(--head)', text: 'var(--muted)' },
};

interface MeterView {
  tone: Tone;
  kw: string;
  kwh: string;
  stateLabel: string;
}

function viewOf(row: MeterRow | undefined, retired: boolean): MeterView {
  if (retired) return { tone: 'idle', kw: '—', kwh: '—', stateLabel: 'Retired' };
  if (!row) return { tone: 'idle', kw: '—', kwh: '—', stateLabel: 'No live data' };
  const kwh =
    row.todayKwh === null ? '—' : `${fmtKwh(row.todayKwh).text} ${fmtKwh(row.todayKwh).unit}`;
  if (!row.state.online) return { tone: 'bad', kw: '—', kwh, stateLabel: row.state.label };
  const kw =
    row.kw.value === null ? '—' : `${fmtKw(row.kw.value).text} ${fmtKw(row.kw.value).unit}`;
  return { tone: 'ok', kw, kwh, stateLabel: 'Online' };
}

export interface SingleLineProps {
  hierarchy: HierarchyResponse;
  rows: ReadonlyMap<string, MeterRow>;
  showRetired: boolean;
  selected: string | null;
  onSelect: (nodeId: string | null) => void;
  /** Active, unacknowledged alarms per device id; a meter with none has no badge. */
  alarms?: ReadonlyMap<string, MeterAlarmBadge>;
}

/** Auto-drawn single-line diagram of the hierarchy with live values. Pan by scrolling, zoom by buttons. */
export function SingleLine({
  hierarchy,
  rows,
  showRetired,
  selected,
  onSelect,
  alarms,
}: SingleLineProps) {
  const navigate = useNavigate();
  const layout = useMemo(() => layoutSingleLine(hierarchy, showRetired), [hierarchy, showRetired]);
  const [zoom, setZoom] = useState(1);
  const scroller = useRef<HTMLDivElement>(null);
  const lit = useMemo(() => {
    if (!selected) return null;
    const set = new Set(layout.nodes.find((n) => n.id === selected)?.subtree ?? []);
    // keep the path back to the site bar visible too
    for (let p = layout.nodes.find((n) => n.id === selected)?.parentId; p;) {
      set.add(p);
      p = layout.nodes.find((n) => n.id === p)?.parentId;
    }
    return set;
  }, [layout, selected]);

  const step = (dir: 1 | -1) =>
    setZoom((z) => {
      const i = ZOOMS.indexOf(z);
      return ZOOMS[Math.min(ZOOMS.length - 1, Math.max(0, i + dir))]!;
    });
  const fit = () => {
    const w = scroller.current?.clientWidth ?? layout.width;
    const f = Math.min(1, (w - 2) / layout.width);
    setZoom(ZOOMS.reduce((best, z) => (z <= f && z > best ? z : best), ZOOMS[0]!));
    scroller.current?.scrollTo({ left: 0, top: 0 });
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === '+' || e.key === '=') step(1);
    else if (e.key === '-') step(-1);
    else if (e.key === '0') setZoom(1);
  };

  /** Corner badge: count of unacknowledged alarms, coloured by the highest priority; opens that meter's alarms. */
  const alarmBadge = (n: SlNode, deviceId: string, b: MeterAlarmBadge) => {
    const meta = PRIORITY_META[b.priority];
    const text = `${b.count} active ${b.count === 1 ? 'alarm' : 'alarms'}, highest priority ${meta.label}`;
    const cx = n.x + n.w - 4;
    const cy = n.y + 2;
    const tone = meta.tone;
    return (
      <a
        href={activeAlarmsHref(deviceId)}
        aria-label={text}
        data-testid={`sl-alarm-${deviceId}`}
        data-priority={b.priority}
        className="sl-alarm"
        onClick={(e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
          e.preventDefault();
          navigate(activeAlarmsHref(deviceId));
        }}
      >
        <title>{text}</title>
        <circle
          cx={cx}
          cy={cy}
          r={11}
          strokeWidth={2}
          style={{ fill: `var(--${tone}-bg)`, stroke: meta.color }}
        />
        <text
          x={cx}
          y={cy + 4}
          fontSize={11}
          fontWeight={700}
          textAnchor="middle"
          style={{ fill: tone === 'info' ? 'var(--ink)' : `var(--${tone}-text)` }}
        >
          {b.count > 9 ? '9+' : b.count}
        </text>
      </a>
    );
  };

  const dim = (id: string) => (lit && !lit.has(id) ? 0.5 : 1);
  const meterNode = (n: SlNode) => {
    const row = n.deviceId ? rows.get(n.deviceId) : undefined;
    const v = viewOf(row, n.retired);
    const t = TONE[v.tone];
    const href = `/diagrams/devices/${encodeURIComponent(n.deviceId ?? '')}`;
    // the name comes from the visible text (an aria-label that differs from it fails axe); state goes in the description
    const label = v.stateLabel;
    const go = () => navigate(href);
    const badge = n.deviceId ? alarms?.get(n.deviceId) : undefined;
    return (
      <g key={n.id}>
        <a
          href={href}
          aria-description={label}
          data-testid={`sl-meter-${n.deviceId}`}
          data-tone={v.tone}
          className="sl-node"
          style={{ opacity: dim(n.id) }}
          onClick={(e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
            e.preventDefault();
            go();
          }}
        >
          <rect
            className="sl-box"
            x={n.x}
            y={n.y}
            width={n.w}
            height={n.h}
            rx={8}
            style={{ fill: 'var(--surface)', stroke: 'var(--line-solid)' }}
          />
          <rect x={n.x} y={n.y} width={6} height={n.h} rx={3} style={{ fill: t.stroke }} />
          {/* meter symbol: circle with a diagonal, the usual single-line mark */}
          <circle
            cx={n.x + 28}
            cy={n.y + n.h / 2}
            r={11}
            style={{ fill: t.fill, stroke: t.stroke }}
            strokeWidth={1.5}
          />
          <path
            d={`M ${n.x + 22} ${n.y + n.h / 2 + 5} L ${n.x + 34} ${n.y + n.h / 2 - 5}`}
            style={{ stroke: t.stroke }}
            strokeWidth={1.5}
            fill="none"
          />
          <clipPath id={`sl-c-${n.id}`}>
            <rect x={n.x + 48} y={n.y} width={n.w - 56} height={n.h} />
          </clipPath>
          <text
            clipPath={`url(#sl-c-${n.id})`}
            x={n.x + 48}
            y={n.y + 20}
            fontSize={13}
            fontWeight={600}
            style={{ fill: 'var(--ink)' }}
          >
            {n.name}
          </text>
          <text
            x={n.x + 48}
            y={n.y + 38}
            fontSize={12}
            style={{ fill: v.tone === 'bad' ? t.text : 'var(--muted)' }}
          >
            <tspan fontWeight={600} style={{ fill: v.tone === 'ok' ? 'var(--ink)' : t.text }}>
              {v.kw}
            </tspan>
            {` · ${v.kwh}`}
          </text>
          {n.isTotal && (
            <text
              x={n.x + n.w - 8}
              y={n.y + 15}
              fontSize={10}
              textAnchor="end"
              style={{ fill: 'var(--muted)' }}
            >
              INCOMER
            </text>
          )}
        </a>
        {badge && n.deviceId && alarmBadge(n, n.deviceId, badge)}
      </g>
    );
  };

  const groupNode = (n: SlNode) => {
    const on = selected === n.id;
    const act = () => onSelect(on ? null : n.id);
    const count = n.subtree.filter(
      (id) => layout.nodes.find((m) => m.id === id)?.kind === 'meter',
    ).length;
    const caption = `${n.kind === 'site' ? 'SITE BUS' : n.kind.toUpperCase()} · ${count} ${count === 1 ? 'meter' : 'meters'}`;
    const label = on ? 'Selected, press to clear' : 'Press to show its meters';
    return (
      <g
        key={n.id}
        role="button"
        tabIndex={0}
        aria-pressed={on}
        aria-description={label}
        data-testid={`sl-group-${n.id}`}
        className="sl-node"
        opacity={dim(n.id)}
        onClick={act}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            act();
          }
        }}
      >
        <rect
          x={n.x}
          y={n.y}
          width={n.w}
          height={n.h}
          rx={6}
          style={{
            fill: on ? 'var(--brand-bg)' : 'var(--head)',
            stroke: on ? 'var(--brand)' : 'var(--line-solid)',
          }}
          strokeWidth={on ? 2 : 1}
        />
        <clipPath id={`sl-c-${n.id}`}>
          <rect x={n.x + 12} y={n.y} width={n.w - 20} height={n.h} />
        </clipPath>
        <text
          clipPath={`url(#sl-c-${n.id})`}
          x={n.x + 12}
          y={n.y + 17}
          fontSize={13}
          fontWeight={600}
          style={{ fill: 'var(--ink)' }}
        >
          {n.name}
        </text>
        <text x={n.x + 12} y={n.y + 32} fontSize={10.5} style={{ fill: 'var(--muted)' }}>
          {caption}
        </text>
      </g>
    );
  };

  return (
    <div className="min-w-0">
      <div className="mb-2 flex flex-wrap items-center gap-2" role="group" aria-label="Zoom">
        <button
          type="button"
          className="q-btn"
          aria-label="Zoom out"
          onClick={() => step(-1)}
          disabled={zoom === ZOOMS[0]}
        >
          −
        </button>
        <span className="min-w-12 text-center text-sm tabular-nums" aria-live="polite">
          {Math.round(zoom * 100)}%
        </span>
        <button
          type="button"
          className="q-btn"
          aria-label="Zoom in"
          onClick={() => step(1)}
          disabled={zoom === ZOOMS[ZOOMS.length - 1]}
        >
          +
        </button>
        <button type="button" className="q-btn" onClick={fit}>
          Fit width
        </button>
        <button type="button" className="q-btn" onClick={() => setZoom(1)}>
          100%
        </button>
      </div>
      <div className="rounded-lg border border-[var(--line-solid)] bg-[var(--surface)]">
        <div
          ref={scroller}
          tabIndex={0}
          role="region"
          aria-label="Single-line diagram. Scroll to pan; plus and minus keys zoom."
          onKeyDown={onKey}
          className="max-h-[70vh] overflow-auto rounded-lg focus-visible:outline focus-visible:outline-2"
          data-testid="sl-scroller"
        >
          <svg
            role="group"
            aria-label="Single-line diagram"
            width={layout.width * zoom}
            height={layout.height * zoom}
            viewBox={`0 0 ${layout.width} ${layout.height}`}
            style={{ display: 'block' }}
            data-testid="sl-svg"
          >
            <g aria-hidden="true" fill="none" style={{ stroke: 'var(--muted)' }} strokeWidth={1.5}>
              {layout.buses.map((b) => {
                const parent = layout.nodes.find((n) => n.id === b.parentId)!;
                const dimmed = lit && !lit.has(b.parentId);
                const single = b.childIds.length === 1 && b.y1 === b.fromY;
                return (
                  <g key={b.parentId} opacity={dimmed ? 0.5 : 1}>
                    <path d={`M ${b.fromX} ${b.fromY} H ${b.x}`} />
                    {/* the busbar (a lone aligned child needs none) */}
                    {!single && (
                      <path
                        d={`M ${b.x} ${Math.min(b.y1, b.fromY)} V ${Math.max(b.y2, b.fromY)}`}
                        strokeWidth={parent.kind === 'site' ? 6 : 4}
                        strokeLinecap="round"
                        style={{ stroke: 'var(--ink)' }}
                      />
                    )}
                    {b.childIds.map((cid) => {
                      const c = layout.nodes.find((n) => n.id === cid)!;
                      const cy = c.y + c.h / 2;
                      const mid = (b.x + c.x) / 2;
                      return (
                        <g key={cid}>
                          <path d={`M ${b.x} ${cy} H ${c.x}`} />
                          {/* breaker symbol */}
                          <rect
                            x={mid - 5}
                            y={cy - 5}
                            width={10}
                            height={10}
                            rx={1}
                            style={{ fill: 'var(--surface)', stroke: 'var(--muted)' }}
                          />
                        </g>
                      );
                    })}
                  </g>
                );
              })}
            </g>
            {layout.nodes.map((n) => (n.kind === 'meter' ? meterNode(n) : groupNode(n)))}
          </svg>
        </div>
      </div>
    </div>
  );
}
