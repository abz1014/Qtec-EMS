import type { IncidentDto } from '@qtech-ems/contracts';
import { siteAxisLabel, type EChartProps } from '@/design/charts';

type EChartsCoreOption = EChartProps['option'];
import type { AlarmPriorityV2, AlarmV2Dto } from '../contract';
import { alarmMessage, areaOf, fmtDateTime, kindLabel } from '../model';

/** "5 min ago", "3.2 h ago", "2 d ago" (a future start reads "just now"). */
export function relStart(iso: string, now: number): string {
  const s = Math.round((now - Date.parse(iso)) / 1000);
  if (!Number.isFinite(s)) return '-';
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86_400) return `${(s / 3600).toFixed(1)} h ago`;
  return `${Math.round(s / 86_400)} d ago`;
}

/** "ongoing 7.7 h" while open, else "12 min" (same wording as the alarm table). */
export function incidentDuration(
  i: Pick<IncidentDto, 'startedAt' | 'endedAt'>,
  now: number,
): string {
  const start = Date.parse(i.startedAt);
  const end = i.endedAt ? Date.parse(i.endedAt) : now;
  const s = Math.max(0, Math.round((end - start) / 1000));
  const pre = i.endedAt ? '' : 'ongoing ';
  if (s < 60) return `${pre}${s} s`;
  if (s < 3600) return `${pre}${Math.round(s / 60)} min`;
  return `${pre}${(s / 3600).toFixed(1)} h`;
}

export const meterCount = (n: number): string => `${n} meter${n === 1 ? '' : 's'}`;

/** One timeline row: the alarms of one device (or of the system) on one line. */
export interface TimelineRow {
  key: string;
  label: string;
  /** Hierarchy area of the device ('Unplaced' when it has none). */
  group: string;
  alarms: AlarmV2Dto[];
}

/**
 * One row per device. Ungrouped rows run in order of first pick-up; grouped rows are sorted by source
 * (the area above the device), then by first pick-up, and the label carries the area.
 */
export function buildRows(alarms: readonly AlarmV2Dto[], groupBySource: boolean): TimelineRow[] {
  const byKey = new Map<string, TimelineRow>();
  for (const a of [...alarms].sort((x, y) => Date.parse(x.startedAt) - Date.parse(y.startedAt))) {
    const key = a.deviceId ?? '__system';
    let row = byKey.get(key);
    if (!row) {
      const area = areaOf(a);
      row = {
        key,
        label: a.deviceName ?? 'System',
        group: area === '-' ? 'Unplaced' : area,
        alarms: [],
      };
      byKey.set(key, row);
    }
    row.alarms.push(a);
  }
  const rows = [...byKey.values()];
  if (groupBySource) rows.sort((x, y) => x.group.localeCompare(y.group));
  return rows;
}

/** Bar colours: the same hues as the priority badge. */
export const PRIORITY_COLOR: Record<AlarmPriorityV2, string> = {
  high: '#b83a3a',
  medium: '#8c5e00',
  low: '#2f67bd',
  info: '#5c6670',
};

export const TIMELINE_ROW_H = 30;
export const TIMELINE_GRID = { left: 150, right: 24, top: 10, bottom: 34 } as const;
export const timelineHeight = (rows: number): number =>
  TIMELINE_GRID.top + TIMELINE_GRID.bottom + Math.max(1, rows) * TIMELINE_ROW_H;

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * ECharts custom series: one bar per alarm on a shared time axis, one row per device. A datum is
 * `[row, start, end, alarmIndex]`; open alarms run to `now`.
 */
export function buildTimelineOption(
  rows: readonly TimelineRow[],
  groupBySource: boolean,
  now: number,
  ariaLabel: string,
): EChartsCoreOption {
  const flat = rows.flatMap((r, i) => r.alarms.map((a) => ({ a, i })));
  const starts = flat.map(({ a }) => Date.parse(a.startedAt));
  const ends = flat.map(({ a }) => (a.clearedAt ? Date.parse(a.clearedAt) : now));
  const min = Math.min(...starts);
  const max = Math.max(...ends, min + 60_000);
  const pad = Math.max((max - min) * 0.03, 15_000);
  const long = max - min > 36 * 3_600_000;
  const data = flat.map(({ a, i }, k) => ({
    value: [i, starts[k]!, ends[k]!, k],
    itemStyle: { color: PRIORITY_COLOR[a.priority] },
  }));
  return {
    animation: false,
    aria: { enabled: true, label: { description: ariaLabel } },
    grid: { ...TIMELINE_GRID },
    tooltip: {
      trigger: 'item',
      confine: true,
      formatter: (p: { dataIndex: number }) => {
        const item = flat[p.dataIndex]!;
        const a = item.a;
        return `<b>${esc(alarmMessage(a))}</b><br/>${esc(a.deviceName ?? 'System')}${
          groupBySource ? ` (${esc(rows[item.i]!.group)})` : ''
        }<br/>${esc(kindLabel(a))}<br/>${fmtDateTime(starts[p.dataIndex]!)} to ${
          a.clearedAt ? fmtDateTime(ends[p.dataIndex]!) : 'ongoing'
        }`;
      },
    },
    xAxis: {
      type: 'time',
      min: min - pad,
      max: max + pad,
      axisLabel: { formatter: (v: number) => siteAxisLabel(v, long), hideOverlap: true },
    },
    yAxis: {
      type: 'category',
      inverse: true,
      data: rows.map((r) => (groupBySource ? `${r.group} / ${r.label}` : r.label)),
      axisLabel: { width: TIMELINE_GRID.left - 14, overflow: 'truncate' },
      axisTick: { show: false },
    },
    series: [
      {
        type: 'custom',
        data,
        encode: { x: [1, 2], y: 0 },
        renderItem: (
          _p: unknown,
          api: {
            value: (i: number) => number;
            coord: (v: [number, number]) => [number, number];
            size: (v: [number, number]) => [number, number];
            style: () => Record<string, unknown>;
          },
        ) => {
          const row = api.value(0);
          const from = api.coord([api.value(1), row]);
          const to = api.coord([api.value(2), row]);
          const h = api.size([0, 1])[1] * 0.56;
          return {
            type: 'rect',
            shape: {
              x: from[0],
              y: from[1] - h / 2,
              width: Math.max(to[0] - from[0], 4),
              height: h,
              r: 3,
            },
            style: api.style(),
          };
        },
      },
    ],
  };
}
