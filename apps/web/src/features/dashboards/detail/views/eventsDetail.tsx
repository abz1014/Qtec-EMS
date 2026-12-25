import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { buildBarOption, useChartPalette, useReducedMotion } from '@/design/charts';
import { Button, Select, Shape } from '@/design';
import {
  KNOWN_KINDS,
  SEVERITY_STYLE,
  describeEvent,
  flattenPages,
  isHousekeeping,
  kindMeta,
  type Severity,
} from '@/features/events/model';
import { useDevices, useEvents } from '@/shared/api/queries';
import { NO_SOURCES, lifecycle } from '../../gadgets/data';
import { dayLabel, hhmm } from '../../gadgets/model';
import { fmtSiteDateTime } from '../model';
import type { DetailCtx, DetailResult } from '../types';
import { DetailChart } from '../ui';

const SEVERITIES: Severity[] = ['bad', 'warn', 'good', 'info', 'idle'];
/** At most this many pages (of 200) are read to cover the period. */
const MAX_PAGES = 10;

/** Pure: events inside [from, to), of the gadget's devices (all when null), newest first. */
export function eventsInPeriod<T extends { time: string; deviceId: string | null }>(
  items: T[],
  from: number,
  to: number,
  deviceIds: string[] | null,
): T[] {
  return items.filter((e) => {
    const t = Date.parse(e.time);
    return (
      t >= from &&
      t < to &&
      (deviceIds === null || e.deviceId === null || deviceIds.includes(e.deviceId))
    );
  });
}

/** The full event list for the period, filterable, with a count chart, linked to Alarms. */
export function useEventsDetail(d: DetailCtx): DetailResult {
  const { ctx, period } = d;
  const palette = useChartPalette();
  const reduced = useReducedMotion();
  const devices = useDevices();
  const single = ctx.deviceIds?.length === 1 ? ctx.deviceIds[0] : undefined;
  const q = useEvents({ deviceId: single }, { pageSize: 200, refetchMs: 30_000 });
  const [sev, setSev] = useState<Severity | 'all'>('all');
  const [kind, setKind] = useState('all');
  const [dev, setDev] = useState('all');

  const all = useMemo(() => flattenPages(q.data?.pages), [q.data]);
  const oldest = all.length ? Date.parse(all[all.length - 1]!.time) : Infinity;
  const pages = q.data?.pages.length ?? 0;
  const periodFrom = period.current.from;
  const { hasNextPage, isFetching, fetchNextPage } = q;
  // read further back until the period start is covered
  useEffect(() => {
    if (hasNextPage && !isFetching && oldest > periodFrom && pages < MAX_PAGES)
      void fetchNextPage();
  }, [hasNextPage, isFetching, oldest, periodFrom, pages, fetchNextPage]);

  if (ctx.deviceIds !== null && ctx.deviceIds.length === 0)
    return { state: 'empty', reason: NO_SOURCES };
  const state = lifecycle([devices, q]);
  if (state) return state;

  const names = new Map((devices.data ?? []).map((x) => [x.id, x.name]));
  const to = Math.min(period.current.to, period.now + 1);
  const real = all.filter((e) => !isHousekeeping(e));
  const inPeriod = eventsInPeriod(real, period.current.from, to, ctx.deviceIds);
  const rows = inPeriod.map((e) => {
    const m = kindMeta(e.kind, e.detail);
    return {
      e,
      t: Date.parse(e.time),
      label: m.label,
      sev: m.severity,
      device: e.deviceId ? (names.get(e.deviceId) ?? e.deviceId) : null,
      text: describeEvent(e.kind, e.detail),
    };
  });
  if (rows.length === 0)
    return {
      state: 'empty',
      reason: `No events were recorded in ${period.current.label.toLowerCase()}.`,
    };

  const shown = rows.filter(
    (r) =>
      (sev === 'all' || r.sev === sev) &&
      (kind === 'all' || r.e.kind === kind) &&
      (dev === 'all' || (dev === 'site' ? r.e.deviceId === null : r.e.deviceId === dev)),
  );
  const count = (s: Severity) => shown.filter((r) => r.sev === s).length;
  const kinds = [...new Set([...KNOWN_KINDS, ...rows.map((r) => r.e.kind)])].filter((k) =>
    rows.some((r) => r.e.kind === k),
  );
  const devIds = [...new Set(rows.flatMap((r) => (r.e.deviceId ? [r.e.deviceId] : [])))];
  const affected = new Set(shown.flatMap((r) => (r.e.deviceId ? [r.e.deviceId] : []))).size;

  // "Last 24 h" starts inside an hour and its hour bars start at the first whole one: the events of the part
  // hour before it get a bar of their own
  const first = period.buckets[0];
  const partHour = period.grain === 'hour' && first !== undefined && first > period.current.from;
  const bars = partHour ? [first - 3_600_000, ...period.buckets] : period.buckets;
  const step = period.grain === 'hour' ? 3_600_000 : 86_400_000;
  const idx = (t: number) =>
    Math.min(
      bars.length - 1,
      Math.max(0, Math.floor((t - (bars[0] ?? period.current.from)) / step)),
    );
  const counts = SEVERITIES.map((s) => {
    const arr = Array<number>(bars.length).fill(0);
    for (const r of shown) if (r.sev === s) arr[idx(r.t)]! += 1;
    return arr;
  });
  const colour: Record<Severity, string> = {
    bad: palette.bad,
    warn: palette.warn,
    good: palette.ok,
    info: palette.info,
    idle: palette.nd,
  };
  const cats = bars.map((t) => (period.grain === 'hour' ? hhmm(t) : dayLabel(t).slice(4)));
  const option = buildBarOption({
    categories: cats,
    series: SEVERITIES.flatMap((s, i) =>
      counts[i]!.some((n) => n > 0)
        ? [{ name: SEVERITY_STYLE[s].word, values: counts[i]!, color: colour[s], stack: 'events' }]
        : [],
    ),
    palette,
    reducedMotion: reduced,
    unit: period.grain === 'hour' ? 'events per hour' : 'events per day',
  }) as { legend: Record<string, unknown> };
  option.legend.show = true;

  const incomplete = hasNextPage && oldest > period.current.from;
  const extra = (
    <section className="gd-sec" aria-label="Filter events">
      <div className="gd-filters">
        <label>
          <span>Severity</span>
          <Select value={sev} onChange={(e) => setSev(e.target.value as Severity | 'all')}>
            <option value="all">All severities</option>
            {SEVERITIES.map((s) => (
              <option key={s} value={s}>
                {SEVERITY_STYLE[s].word}
              </option>
            ))}
          </Select>
        </label>
        <label>
          <span>Event</span>
          <Select value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="all">All events</option>
            {kinds.map((k) => (
              <option key={k} value={k}>
                {kindMeta(k).label}
              </option>
            ))}
          </Select>
        </label>
        <label>
          <span>Device</span>
          <Select value={dev} onChange={(e) => setDev(e.target.value)}>
            <option value="all">All devices</option>
            <option value="site">Site-wide</option>
            {devIds.map((id) => (
              <option key={id} value={id}>
                {names.get(id) ?? id}
              </option>
            ))}
          </Select>
        </label>
        <Link className="q-btn sm" to="/alarms/events">
          Open in Alarms
        </Link>
      </div>
      <ul className="gd-evlist" aria-label="Events">
        {shown.slice(0, 40).map((r) => (
          <li key={r.e.id}>
            <Shape kind={SEVERITY_STYLE[r.sev].tone} />
            <span className="gd-ev-main">
              <strong>{r.label}</strong>
              {r.device && <span> · {r.device}</span>}
              {r.text.cause && <small>{r.text.cause}</small>}
            </span>
            <time dateTime={r.e.time}>{fmtSiteDateTime(r.t)}</time>
          </li>
        ))}
      </ul>
      {shown.length > 40 && (
        <p className="gd-note">
          Showing the newest 40 of {shown.length}. The table below lists all of them.
        </p>
      )}
      {incomplete && (
        <Button size="sm" onClick={() => void fetchNextPage()} disabled={isFetching}>
          {isFetching ? 'Loading…' : 'Load older events'}
        </Button>
      )}
    </section>
  );

  return {
    state: 'ready',
    data: {
      unit: null,
      chartLabel: 'Events over time',
      chart: (
        <DetailChart
          option={option}
          label={`Events per ${period.grain}, ${period.current.label}: ${shown.length} in total`}
        />
      ),
      summary: [
        { label: 'Events', value: String(shown.length), note: period.current.label },
        { label: 'Faults', value: String(count('bad')) },
        { label: 'Warnings', value: String(count('warn')) },
        { label: 'Recovered', value: String(count('good')) },
        { label: 'Meters affected', value: String(affected) },
        {
          label: 'Latest',
          value: shown[0] ? hhmm(shown[0].t) : '—',
          note: shown[0]
            ? `${fmtSiteDateTime(shown[0].t).slice(0, 10)} · ${shown[0].label}`
            : undefined,
        },
      ],
      notes: incomplete
        ? ['Older events in this period have not been loaded yet; use Load older events.']
        : [],
      extra,
      table: {
        caption: `Events, ${period.current.label}`,
        columns: [
          { label: 'Time (Asia/Karachi)' },
          { label: 'Event' },
          { label: 'Device' },
          { label: 'Severity' },
          { label: 'What happened' },
        ],
        rows: shown.map((r) => [
          fmtSiteDateTime(r.t),
          r.label,
          r.device ?? 'Site-wide',
          SEVERITY_STYLE[r.sev].word,
          r.text.cause,
        ]),
      },
    },
  };
}
