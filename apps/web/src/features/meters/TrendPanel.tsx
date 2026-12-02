import { useEffect, useMemo, useState } from 'react';
import { RotateCw } from 'lucide-react';
import { useTrend } from '@/shared/api/queries';
import { Card, EChart, cssColor } from '@/shared/ui';
import { fmtNumber } from '@/shared/lib/format';
import { isDisplayable } from '@/shared/lib/quality';
import { useLiveValue } from '@/shared/live/useLive';
import { useTheme } from '@/app/theme';
import {
  TREND_RANGES,
  TREND_TAGS,
  buildTrendSeries,
  fmtShifted,
  rangeWindow,
  type SeriesPoint,
  type TrendRangeKey,
} from './model';

const DIGITS: Record<string, number> = { freq: 3, pf_total: 3 };

/** Collects live samples of one tag while enabled. Resets when the tag, meter or range changes. */
function useLiveTail(id: string, key: string, enabled: boolean) {
  const live = useLiveValue(id, key);
  const scope = `${id}|${key}|${enabled}`;
  const [state, setState] = useState<{ scope: string; pts: { t: number; v: number }[] }>({
    scope,
    pts: [],
  });
  useEffect(() => {
    if (!enabled || !live || !isDisplayable(live.q, live.v)) return;
    const t = Date.parse(live.t);
    if (!Number.isFinite(t)) return;
    setState((s) => {
      const pts = s.scope === scope ? s.pts : [];
      if (pts.length && t <= pts[pts.length - 1]!.t) return s.scope === scope ? s : { scope, pts };
      return {
        scope,
        pts: [...pts.filter((p) => p.t >= t - 3_600_000), { t, v: live.v as number }].slice(-1500),
      };
    });
  }, [live, enabled, scope]);
  return state.scope === scope ? state.pts : [];
}

export function TrendPanel({ deviceId }: { deviceId: string }) {
  const [tagKey, setTagKey] = useState<string>('p_total');
  const [range, setRange] = useState<TrendRangeKey>('24h');
  const { theme } = useTheme();
  const tag = TREND_TAGS.find((t) => t.key === tagKey) ?? TREND_TAGS[0];

  const q = useTrend(deviceId, tagKey, range, () => rangeWindow(range), {
    refetchMs: range === '1h' ? 30_000 : 60_000,
  });
  const tail = useLiveTail(deviceId, tagKey, range === '1h');

  const series = useMemo(
    () => (q.data ? buildTrendSeries(q.data.points, q.data.resolution, tail) : null),
    [q.data, tail],
  );
  const unit = q.data?.unit ?? (tag.key === 'pf_total' ? '' : tag.short);
  const digits = DIGITS[tagKey] ?? 1;

  const option = useMemo(() => {
    if (!series) return {};
    const ink = cssColor('ink');
    const dim = cssColor('dim');
    const line = cssColor('line', 0.35);
    const color = cssColor(tagKey === 'p_total' ? 'power' : 'live');
    const bandColor = cssColor(tagKey === 'p_total' ? 'power' : 'live', 0.16);
    const lowAt = (i: number) => series.bandLow[i]?.[1] ?? null;
    const spanAt = (i: number) => series.bandSpan[i]?.[1] ?? null;
    const base = { type: 'line', showSymbol: false, silent: false, connectNulls: false } as const;
    return {
      animation: false,
      useUTC: true,
      grid: { left: 4, right: 14, top: 16, bottom: 62, containLabel: true },
      tooltip: {
        trigger: 'axis',
        confine: true,
        backgroundColor: cssColor('raised', 0.96),
        borderColor: cssColor('line', 0.6),
        textStyle: { color: ink, fontSize: 12 },
        axisPointer: { type: 'line', lineStyle: { color: dim, type: 'dashed' } },
        formatter: (params: unknown) => {
          const ps = params as { seriesName: string; dataIndex: number; value: SeriesPoint }[];
          const p = ps.find((x) => x.seriesName === 'avg');
          if (!p) return '';
          const head = `<div style="color:${dim};margin-bottom:4px">${fmtShifted(p.value[0], true)} PKT</div>`;
          const v = p.value[1];
          if (v === null) return `${head}No good readings`;
          const u = unit ? ` ${unit}` : '';
          const lo = lowAt(p.dataIndex);
          const span = spanAt(p.dataIndex);
          const band =
            lo !== null && span !== null
              ? `<div style="color:${dim}">min ${fmtNumber(lo, digits)} to max ${fmtNumber(lo + span, digits)}${u}</div>`
              : '';
          return `${head}<b style="font-size:14px">${fmtNumber(v, digits)}${u}</b>${band}`;
        },
      },
      xAxis: {
        type: 'time',
        axisLine: { lineStyle: { color: line } },
        axisLabel: { color: dim, hideOverlap: true },
        splitLine: { show: false },
      },
      yAxis: {
        type: 'value',
        scale: tagKey !== 'p_total',
        min: tagKey === 'p_total' ? 0 : undefined,
        max: tagKey === 'pf_total' ? 1 : undefined,
        axisLabel: {
          color: dim,
          formatter: (v: number) =>
            fmtNumber(v, tagKey === 'freq' ? 2 : tagKey === 'pf_total' ? 2 : 0),
        },
        splitLine: { lineStyle: { color: line } },
      },
      dataZoom: [
        { type: 'inside', filterMode: 'none' },
        {
          type: 'slider',
          height: 22,
          bottom: 10,
          filterMode: 'none',
          borderColor: line,
          textStyle: { color: dim },
          fillerColor: cssColor('live', 0.12),
          handleStyle: { color: cssColor('live'), borderColor: cssColor('live') },
          dataBackground: { lineStyle: { color: line }, areaStyle: { color: line } },
        },
      ],
      series: [
        {
          ...base,
          name: 'band-low',
          data: series.bandLow,
          stack: 'band',
          lineStyle: { opacity: 0 },
          tooltip: { show: false },
          z: 1,
        },
        {
          ...base,
          name: 'band',
          data: series.bandSpan,
          stack: 'band',
          lineStyle: { opacity: 0 },
          areaStyle: { color: bandColor },
          z: 1,
        },
        {
          ...base,
          name: 'avg',
          data: series.avg,
          lineStyle: { color, width: 2 },
          itemStyle: { color },
          emphasis: { disabled: true },
          z: 3,
        },
      ],
    };
    // theme is a dependency so colours re-resolve when the theme switches
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [series, tagKey, unit, digits, theme]);

  return (
    <Card className="p-5" aria-labelledby="trend-h">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <div>
          <h2 id="trend-h" className="font-display text-base font-semibold">
            {tag.label} trend
          </h2>
          <p className="mt-0.5 text-xs text-dim">
            Site time (Asia/Karachi).{' '}
            {series?.hasBand ? 'Shaded band is min to max within each interval.' : ''}
            {range === '1h' ? ' Live readings are added as they arrive.' : ''}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Segmented
            label="Measurement"
            value={tagKey}
            onChange={setTagKey}
            options={TREND_TAGS.map((t) => ({ value: t.key, label: t.short }))}
          />
          <Segmented
            label="Time range"
            value={range}
            onChange={(v) => setRange(v as TrendRangeKey)}
            options={TREND_RANGES.map((r) => ({ value: r.key, label: r.label }))}
          />
        </div>
      </div>

      <div className="relative min-h-[320px]">
        {q.isPending ? (
          <div
            role="status"
            className="flex h-[320px] animate-pulse items-center justify-center rounded-xl bg-raised/40 text-sm text-dim"
          >
            Loading trend…
          </div>
        ) : q.isError ? (
          <div
            role="alert"
            className="flex h-[320px] flex-col items-center justify-center gap-3 rounded-xl bg-raised/30 px-6 text-center"
          >
            <p className="text-sm">Can't load the trend. {q.error.message}.</p>
            <button
              type="button"
              onClick={() => void q.refetch()}
              className="inline-flex items-center gap-2 rounded-full border border-line/50 px-3 py-1.5 text-sm hover:bg-raised/60"
            >
              <RotateCw className="h-4 w-4" aria-hidden="true" /> Try again
            </button>
          </div>
        ) : series && !series.hasData ? (
          <div className="flex h-[320px] items-center justify-center rounded-xl bg-raised/30 px-6 text-center text-sm text-dim">
            No good readings for {tag.label.toLowerCase()} in this range. Pick a longer range or
            check the data quality table below.
          </div>
        ) : (
          <div
            role="img"
            aria-label={`${tag.label} trend over the last ${TREND_RANGES.find((r) => r.key === range)?.label}. Use the slider below the chart to zoom.`}
          >
            <EChart option={option} height={320} />
          </div>
        )}
      </div>
    </Card>
  );
}

function Segmented({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="inline-flex rounded-full border border-line/40 bg-surface/50 p-0.5"
    >
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
          className={`rounded-full px-3 py-1 text-sm font-medium transition-colors ${
            value === o.value ? 'bg-raised text-ink shadow-sm' : 'text-dim hover:text-ink'
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
