import { useMemo } from 'react';
import { EChart, readPresetColors } from '@/design/charts';
import { useHierarchy } from '@/shared/hierarchy/useHierarchy';
import { alignBatch, useTrendBatch } from '@/features/trends/v2/batch';
import { axisLabel, lastIdx } from '@/features/trends/v2/model';
import { seriesName, seriesParam, systemTrend } from '@/features/trends/v2/systemTrends';
import { trendLineOption } from '@/features/trends/v2/trendOption';
import type { AlarmV2Dto } from './contract';
import { trendIdFor } from './model';
import { miniTrendMark, miniTrendSummary, miniTrendWindow } from './miniTrend';
import './alarmMiniTrend.css';

type MiniAlarm = Pick<
  AlarmV2Dto,
  'ruleType' | 'kind' | 'tagKey' | 'startedAt' | 'clearedAt' | 'threshold' | 'state'
>;

/**
 * Drawer mini trend: the system trend of the alarm (the one "Open trend" links to) over 30 min before the
 * raise to 30 min after the clear, with the setpoint line and the shaded active band. Reuses the T1 option.
 */
export function AlarmMiniTrend({ alarm, now }: { alarm: MiniAlarm; now: number }) {
  const def = systemTrend(trendIdFor(alarm));
  const win = useMemo(
    () => miniTrendWindow(alarm, now),
    // `now` ticks every 30 s; the window is minute-aligned, so only the minute matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [alarm.startedAt, alarm.clearedAt, Math.floor(now / 60_000)],
  );
  const hier = useHierarchy();
  const siteId = hier.data?.nodes.find((n) => n.kind === 'site')?.id;
  const q = useTrendBatch(
    def && siteId ? seriesParam(def, siteId) : '',
    win?.from ?? 0,
    win?.to ?? 0,
    {
      live: false,
      enabled: Boolean(def && siteId && win),
    },
  );
  const tagged = useMemo(() => (def ? def.series.filter((s) => s.tag) : []), [def]);
  const aligned = useMemo(
    () =>
      alignBatch(
        q.data,
        tagged.map((s) => s.field),
      ),
    [q.data, tagged],
  );
  const mark = miniTrendMark(alarm);

  const built = useMemo(() => {
    if (!def || !win || aligned.times.length === 0) return null;
    const C = readPresetColors();
    let k = 0;
    const rows = def.series
      .filter((s) => s.tag || typeof s.constant === 'number')
      .map((s, i) => ({
        s,
        name: seriesName(s, null),
        color: s.color ?? C.series[i % C.series.length]!,
        data: s.tag
          ? (aligned.values[k++] ?? aligned.times.map(() => null))
          : aligned.times.map(() => s.constant as number),
      }));
    const dataRows = rows.filter((r) => r.s.tag);
    if (!dataRows.some((r) => lastIdx(r.data) >= 0)) return null;
    const range = { id: 'window' as const, from: win.from, to: win.to };
    const option = trendLineOption(
      {
        categories: aligned.times.map((t) => axisLabel(t, range)),
        times: aligned.times,
        yName: def.yName,
        unit: def.unit,
        yAxis: def.yAxis,
        withZoom: false,
        series: rows.map((r) => ({
          name: r.name,
          data: r.data,
          color: r.color,
          dashed: r.s.dashed,
          area: r.s.area,
          axis: 0,
          dp: r.s.dp,
        })),
        mark:
          mark === null
            ? null
            : { value: mark, label: `Setpoint ${mark}${def.unit ? ` ${def.unit}` : ''}` },
        band: win.band,
      },
      C,
    );
    const first = dataRows[0]!;
    const inBand = first.data.filter(
      (_, i) => aligned.times[i]! >= win.band.from && aligned.times[i]! <= win.band.to,
    );
    return {
      option,
      label: miniTrendSummary({
        title: def.title,
        unit: def.unit,
        window: win,
        mark,
        active: alarm.state === 'active',
        inBand,
      }),
    };
  }, [def, win, aligned, mark, alarm.state]);

  let body;
  if (!def || !win) body = <p className="amt-note">No trend is available for this alarm.</p>;
  else if (hier.isError || q.isError)
    body = (
      <p className="amt-note" role="alert">
        Could not load the trend.
      </p>
    );
  else if (hier.isPending || q.isPending || (q.isFetching && !q.data))
    body = (
      <p className="amt-note" role="status" aria-busy="true">
        Loading trend...
      </p>
    );
  else if (!siteId) body = <p className="amt-note">No site is configured.</p>;
  else if (!built)
    body = (
      <p className="amt-note" role="status">
        No readings around this alarm.
      </p>
    );
  else
    body = (
      <div className="amt-chart" role="img" aria-label={built.label}>
        <EChart option={built.option} height={170} />
      </div>
    );

  return (
    <section className="amt" aria-label="Trend around the alarm">
      <h3>Trend, 30 min around the alarm</h3>
      {body}
    </section>
  );
}
