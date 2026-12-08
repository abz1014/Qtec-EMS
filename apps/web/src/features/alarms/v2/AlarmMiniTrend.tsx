import { useMemo } from 'react';
import { EChart, readPresetColors } from '@/design/charts';
import { useSiteSettings } from '@/shared/api/queries';
import { useSiteNodeId } from '@/features/trends/v2/TrendViewer';
import { alignBatch, useTrendBatch } from '@/features/trends/v2/batch';
import { axisLabel, fmtNum, lastIdx } from '@/features/trends/v2/model';
import { seriesName, seriesParam, systemTrend } from '@/features/trends/v2/systemTrends';
import { trendLineOption } from '@/features/trends/v2/trendOption';
import type { AlarmV2Dto } from './contract';
import { alarmMessage, trendIdFor } from './model';
import {
  hasOwnSeries,
  miniTrendMark,
  miniTrendSummary,
  miniTrendWindow,
  setpointRule,
} from './miniTrend';
import './alarmMiniTrend.css';

/**
 * Drawer mini trend over 30 min before the raise to 30 min after the clear, with the shaded active band.
 * Level rules plot the alarm's own meter and tag with the setpoint line; other rules of a meter plot its power; the rest plot the site system
 * trend (the one "Open trend" links to), with a setpoint only where it is a real level there (demand, in kW).
 */
export function AlarmMiniTrend({ alarm, now }: { alarm: AlarmV2Dto; now: number }) {
  const own = hasOwnSeries(alarm);
  // An alarm with a meter always plots that meter: its own tag for a level rule, its power otherwise
  // (comm_loss, demand, stale ...). Only a site-level alarm plots the site incomer's system trend (X3Q-P2R-03).
  // A demand alarm stays on the site trend: over several incomers its value is their sum, and its deviceId only the first.
  const meterTag = own
    ? alarm.tagKey
    : alarm.deviceId && setpointRule(alarm) !== 'mdi'
      ? 'p_total'
      : null;
  const onMeter = meterTag !== null;
  const siteNodeId = useSiteNodeId();
  const def = onMeter ? undefined : systemTrend(trendIdFor(alarm));
  const win = useMemo(
    () => miniTrendWindow(alarm, now),
    // `now` ticks every 30 s; the window is minute-aligned, so only the minute matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [alarm.startedAt, alarm.clearedAt, Math.floor(now / 60_000)],
  );
  const settings = useSiteSettings(setpointRule(alarm) === 'mdi' ? alarm.siteId : undefined);
  const mdiKw = settings.data?.contractMdiKw ?? null;
  const series = onMeter
    ? `dev:${alarm.deviceId}:${meterTag}`
    : def && siteNodeId
      ? seriesParam(def, siteNodeId)
      : '';
  const enabled = series.length > 0 && win !== null;
  const q = useTrendBatch(series, win?.from ?? 0, win?.to ?? 0, { live: false, enabled });
  const tagged = useMemo(() => (def ? def.series.filter((s) => s.tag) : []), [def]);
  const aligned = useMemo(
    () =>
      alignBatch(
        q.data,
        tagged.map((s) => s.field),
      ),
    [q.data, tagged],
  );
  const plottedUnit = onMeter ? (q.data?.series[0]?.unit ?? null) : (def?.unit ?? null);
  const mark = miniTrendMark(alarm, { own, unit: plottedUnit }, mdiKw);

  const built = useMemo(() => {
    if (!win || aligned.times.length === 0) return null;
    if (onMeter && q.data?.series[0]?.error) return null;
    const C = readPresetColors();
    let k = 0;
    const rows = onMeter
      ? [
          {
            name: `${alarm.deviceName ?? 'Meter'} ${meterTag}`,
            color: C.brand,
            data: aligned.values[0] ?? aligned.times.map(() => null),
            isData: true,
            dashed: undefined as boolean | undefined,
            area: undefined as boolean | undefined,
            axis: 0 as 0 | 1,
            dp: 1,
          },
        ]
      : def!.series
          .filter((s) => s.tag || typeof s.constant === 'number')
          .map((s, i) => ({
            name: seriesName(s, null),
            color: s.color ?? C.series[i % C.series.length]!,
            data: s.tag
              ? (aligned.values[k++] ?? aligned.times.map(() => null))
              : aligned.times.map(() => s.constant as number),
            isData: Boolean(s.tag),
            dashed: s.dashed,
            area: s.area,
            axis: (s.axis ?? 0) as 0 | 1,
            dp: s.dp,
          }));
    const dataRows = rows.filter((r) => r.isData);
    if (!dataRows.some((r) => lastIdx(r.data) >= 0)) return null;
    const unit = onMeter ? (plottedUnit ?? '') : def!.unit;
    const range = { id: 'window' as const, from: win.from, to: win.to };
    const option = trendLineOption(
      {
        categories: aligned.times.map((t) => axisLabel(t, range)),
        times: aligned.times,
        yName: onMeter ? unit : def!.yName,
        ...(def?.y2Name ? { y2Name: def.y2Name } : {}),
        unit,
        ...(def?.yAxis ? { yAxis: def.yAxis } : {}),
        withZoom: false,
        series: rows.map((r) => ({
          name: r.name,
          data: r.data,
          color: r.color,
          dashed: r.dashed,
          area: r.area,
          axis: r.axis,
          dp: r.dp,
        })),
        mark:
          mark === null
            ? null
            : { value: mark, label: `Setpoint ${fmtNum(mark, 1)}${unit ? ` ${unit}` : ''}` },
        band: win.band,
      },
      C,
    );
    const inBand = dataRows.flatMap((r) =>
      r.data.filter(
        (_, i) => aligned.times[i]! >= win.band.from && aligned.times[i]! <= win.band.to,
      ),
    );
    return {
      option,
      label: miniTrendSummary({
        title: onMeter ? alarmMessage(alarm) : def!.title,
        unit,
        window: win,
        mark,
        active: alarm.state === 'active',
        inBand,
      }),
    };
  }, [def, onMeter, meterTag, win, aligned, mark, alarm, plottedUnit, q.data]);

  let body;
  if (!enabled) body = <p className="amt-note">No trend is available for this alarm.</p>;
  else if (q.isError)
    body = (
      <p className="amt-note" role="alert">
        Could not load the trend.
      </p>
    );
  else if (q.isLoading || !q.data)
    body = (
      <p className="amt-note" role="status" aria-busy="true">
        Loading trend...
      </p>
    );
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
