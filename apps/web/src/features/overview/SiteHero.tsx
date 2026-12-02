import { useMemo } from 'react';
import { AnimatedNumber, Card, EChart, cssColor } from '@/shared/ui';
import { fmtHz, fmtKw, fmtKwh } from '@/shared/lib/format';
import type { HistoryPoint } from '@/shared/live/store';
import type { SiteTotals } from './model';

function Stat({
  label,
  children,
  note,
}: {
  label: string;
  children: React.ReactNode;
  note?: string;
}) {
  return (
    <div className="min-w-0">
      <div className="label">{label}</div>
      <div className="mt-0.5 flex items-baseline gap-1 whitespace-nowrap">{children}</div>
      {note && <div className="mt-0.5 text-[11px] text-faint">{note}</div>}
    </div>
  );
}

export function SiteHero({
  totals,
  history,
  theme,
}: {
  totals: SiteTotals;
  history: HistoryPoint[];
  theme: string;
}) {
  const option = useMemo(() => {
    const power = cssColor('power');
    return {
      animation: false,
      grid: { left: 0, right: 0, top: 8, bottom: 0 },
      tooltip: {
        trigger: 'axis',
        backgroundColor: cssColor('raised', 0.95),
        borderColor: cssColor('line', 0.6),
        textStyle: { color: cssColor('ink') },
        valueFormatter: (v: number) => `${v.toFixed(1)} kW`,
      },
      xAxis: { type: 'time', show: false },
      yAxis: {
        type: 'value',
        show: false,
        scale: true,
        min: (v: { min: number; max: number }) =>
          // floor the padding at 10 % of the peak so near-flat real data is not blown up into a cliff
          Math.max(0, v.min - Math.max((v.max - v.min) * 0.8, v.max * 0.1)),
      },
      series: [
        {
          type: 'line',
          data: history.map((p) => [p.t, p.v]),
          showSymbol: false,
          smooth: 0.3,
          lineStyle: { width: 2.5, color: power },
          areaStyle: {
            color: {
              type: 'linear',
              x: 0,
              y: 0,
              x2: 0,
              y2: 1,
              colorStops: [
                { offset: 0, color: cssColor('power', 0.45) },
                { offset: 1, color: cssColor('power', 0) },
              ],
            },
          },
        },
      ],
    };
    // theme is a dependency so colours re-resolve after toggling
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [history, theme]);

  return (
    <Card className="relative overflow-hidden p-6 xl:p-8" aria-label="Site totals">
      <div className="relative grid gap-8 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)] lg:items-start">
        <div>
          <div className="label">Site load now</div>
          <div className="mt-1 flex items-baseline gap-2 whitespace-nowrap">
            {totals.totalKw === null ? (
              <span
                className="num text-7xl font-semibold text-faint xl:text-8xl"
                aria-label="no value"
              >
                —
              </span>
            ) : (
              <AnimatedNumber
                value={totals.totalKw}
                format={fmtKw}
                className="num text-7xl font-semibold text-power xl:text-8xl"
                unitClassName="num text-2xl font-medium text-dim"
              />
            )}
          </div>
          <p className="mt-2 text-sm text-dim">
            {totals.totalKw === null
              ? 'No meter is reporting a valid reading.'
              : `Sum of ${totals.online} online ${totals.online === 1 ? 'meter' : 'meters'}, last 5 minutes below`}
          </p>
        </div>
        <dl className="grid grid-cols-3 gap-6 lg:pt-3">
          <Stat
            label="Energy today"
            note={totals.todayPartial ? 'Some meters incomplete' : undefined}
          >
            <AnimatedNumber
              value={totals.todayKwh}
              format={fmtKwh}
              className="num text-3xl font-semibold"
              unitClassName="text-xs font-medium text-dim"
            />
          </Stat>
          <Stat label="Meters online">
            <span className="num text-3xl font-semibold">{totals.online}</span>
            <span className="num text-lg text-dim">/ {totals.total}</span>
          </Stat>
          <Stat label="Avg frequency">
            <AnimatedNumber
              value={totals.avgHz}
              format={fmtHz}
              className="num text-3xl font-semibold"
              unitClassName="text-xs font-medium text-dim"
            />
          </Stat>
        </dl>
      </div>
      <div className="relative -mx-6 -mb-6 mt-6 h-28 xl:-mx-8 xl:-mb-8 xl:h-36">
        <EChart option={option} height="100%" />
      </div>
    </Card>
  );
}
