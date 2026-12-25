import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button, EmptyState, Panel, Pill, Segmented, Skeleton } from '@/design';
import { EChart, buildLineOption, useChartPalette, useReducedMotion } from '@/design/charts';
import { RotateCw } from 'lucide-react';
import { useSingleConnection } from '@/features/setup/v2/bill/useBilling';
import { api } from '@/shared/api/client';
import { queryKeys, usePeriodCut, useSiteSettings, useTodayLabel } from '@/shared/api/queries';
import { useHierarchy } from '@/shared/hierarchy';
import { fmtNumber } from '@/shared/lib/format';
import { presetRange, toSiteIso } from '@/features/energy/model';
import { dayLabel, hhmm, toKw } from '@/features/dashboards/gadgets/model';
import { Kpi, Val } from './Kpi';
import { deviceDemand } from './demand';
import { usable, type Readings } from './readings';

type Period = 'today' | 'yesterday';
const PERIODS: { value: Period; label: string }[] = [
  { value: 'today', label: 'Today' },
  { value: 'yesterday', label: 'Yesterday' },
];

const REGISTERS = [
  ['p_dmd_present', 'Demand now (meter register)'],
  ['p_dmd_peak', 'Peak demand (meter register)'],
] as const;

export function DemandPanel({
  id,
  readings: r,
  offline,
}: {
  id: string;
  readings: Readings;
  offline: boolean;
}) {
  const palette = useChartPalette();
  const reduced = useReducedMotion();
  const [period, setPeriod] = useState<Period>('today');
  const hierarchy = useHierarchy();
  const settings = useSiteSettings(hierarchy.data?.siteId);
  const mdiKw = settings.data?.contractMdiKw ?? null;
  // with one utility connection the figure is typed on the bill page
  const single = useSingleConnection();
  const cut = usePeriodCut();
  const todayText = useTodayLabel();
  const range = useMemo(() => presetRange(period, Date.now(), cut), [period, cut]);
  const q = useQuery({
    queryKey: queryKeys.trend(id, 'p_total', `demand-${period}-${range.from}`),
    queryFn: ({ signal }) =>
      api.trend(
        id,
        'p_total',
        {
          from: toSiteIso(range.from),
          to: toSiteIso(Math.min(Date.now(), range.to)),
          maxPoints: 1500,
        },
        signal,
      ),
    refetchInterval: period === 'today' ? 60_000 : false,
  });

  const live = r['p_total'];
  const liveKw = offline ? null : toKw(usable(live) ?? NaN, live?.unit ?? null);
  const model = useMemo(
    () =>
      q.data
        ? deviceDemand(
            q.data,
            mdiKw,
            period === 'today' && liveKw !== null && Number.isFinite(liveKw)
              ? { kw: liveKw, at: Date.now() }
              : null,
          )
        : null,
    // the live value only matters when it exceeds every stored point, so a 1 kW step is enough precision
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [q.data, mdiKw, period, liveKw === null ? null : Math.round(liveKw)],
  );

  const option = useMemo(() => {
    if (!model) return {};
    const base = buildLineOption({
      series: [{ name: 'Highest load', points: model.profile, area: true }],
      palette,
      reducedMotion: reduced,
      unit: 'kW',
      limits: mdiKw === null ? [] : [{ value: mdiKw, label: 'Contract MDI' }],
      xRange: {
        from: range.from,
        // today ends at the current 15-minute interval, so the line fills the plot
        to:
          period === 'today'
            ? Math.min(range.to, (Math.floor(Date.now() / 900_000) + 1) * 900_000)
            : range.to,
      },
    }) as { series: Array<Record<string, unknown>> };
    const s0 = base.series[0]!;
    s0['smooth'] = false;
    s0['step'] = 'end';
    if (model.peakKw !== null && model.peakBucketAt !== null) {
      s0['markPoint'] = {
        silent: true,
        symbol: 'circle',
        symbolSize: 10,
        itemStyle: { color: palette.bad, borderColor: '#fff', borderWidth: 2 },
        label: {
          show: true,
          position: 'top',
          distance: 8,
          formatter: `Peak ${fmtNumber(model.peakKw, 0)} kW`,
          color: palette.ink,
          fontSize: 11,
        },
        data: [{ coord: [model.peakBucketAt + 7.5 * 60_000, model.peakKw] }],
      };
    }
    return base;
  }, [model, palette, reduced, mdiKw, range, period]);

  const periods = PERIODS.map((p) => (p.value === 'today' ? { ...p, label: todayText } : p));
  const label = periods.find((p) => p.value === period)!.label;
  const overMdi = model?.exceeded ?? false;

  return (
    <Panel
      title="Demand profile"
      aria-label="Demand profile"
      actions={
        <Segmented
          aria-label="Demand period"
          value={period}
          onChange={setPeriod}
          options={periods}
        />
      }
    >
      <p className="mb-3 text-xs text-[var(--muted)]">
        Highest load in each 15 minutes, {label.toLowerCase()} · Asia/Karachi
      </p>
      {q.isPending ? (
        <Skeleton height={260} />
      ) : q.isError ? (
        <div role="alert" className="flex flex-col items-center gap-3 py-8">
          <p className="text-sm">Can&apos;t load demand. {q.error.message}.</p>
          <Button onClick={() => void q.refetch()}>
            <RotateCw className="h-4 w-4" aria-hidden="true" /> Try again
          </Button>
        </div>
      ) : !model || model.peakKw === null ? (
        <EmptyState
          title="No power readings in this period"
          description="The meter reported no usable active power values."
        />
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_3fr]">
          <div className="space-y-3">
            <Kpi
              label={`Peak load ${label.toLowerCase()}`}
              value={model.peakKw}
              quality={0}
              digits={0}
              unit="kW"
              offline={false}
              reference={`${model.basisLabel} · ${
                model.peakIsLive ? 'now, ' : ''
              }${dayLabel(model.peakAt!)} ${hhmm(model.peakAt!)}`}
            />
            {mdiKw === null ? (
              <div className="rounded-xl border border-[var(--hairline)] p-3">
                <div className="text-xs text-[var(--muted)]">Contract MDI</div>
                <div className="mt-1">
                  <Pill tone="nd" shape>
                    MDI not configured
                  </Pill>
                </div>
                <p className="mt-2 text-xs text-[var(--muted)]">
                  {single
                    ? 'Set the sanctioned load in Setup › Utility connection (bill)'
                    : 'Set it in Setup › Limits and targets'}{' '}
                  to see the peak as a share of the contract.
                </p>
              </div>
            ) : (
              <Kpi
                label="Peak vs contract MDI"
                value={model.pctOfMdi}
                quality={model.pctOfMdi === null ? 2 : 0}
                digits={0}
                unit="%"
                offline={false}
                status={overMdi ? 'bad' : 'ok'}
                reference={`Contract MDI ${fmtNumber(mdiKw, 0)} kW`}
              />
            )}
          </div>
          <div
            role="img"
            aria-label={`Highest load per 15 minutes, ${label.toLowerCase()}, peak ${fmtNumber(model.peakKw, 0)} kilowatts`}
          >
            <EChart option={option} height={280} />
          </div>
        </div>
      )}
      <dl className="mt-4 grid gap-x-10 gap-y-3 border-t border-[var(--hairline-soft)] pt-3 sm:grid-cols-2">
        {REGISTERS.map(([key, text]) => {
          const reading = r[key];
          const measured = reading !== undefined && reading.quality !== 4;
          return (
            <div key={key} className="flex items-baseline justify-between gap-3 text-sm">
              <dt className="text-[var(--muted)]">{text}</dt>
              <dd className="font-semibold tabular-nums">
                {measured ? (
                  <Val
                    value={usable(reading)}
                    quality={reading.quality}
                    digits={1}
                    unit="kW"
                    offline={offline}
                  />
                ) : (
                  <Val value={null} quality={4} />
                )}
              </dd>
            </div>
          );
        })}
      </dl>
    </Panel>
  );
}
