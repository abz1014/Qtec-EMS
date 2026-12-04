import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { EChart } from '@/design/charts';
import { GadgetCard, GadgetGrid } from '@/design/gadget';
import { api } from '@/shared/api/client';
import { bucketKwh } from '@/features/energy/model';
import { LIVE_MS, useNow } from './batch';
import {
  axisLabel,
  fmtDateShort,
  fmtDateTime,
  fmtTime,
  PAL12,
  rangeSubtitle,
  TREND_PERIODS,
  trendRange,
  type TrendPeriodId,
} from './model';
import { csvNum, Legend, saveCsv, Toolbar, type CsvData } from './parts';
import { useMeters } from './TrendBuilder';
import { trendStackedOption } from './trendOption';

type Grain = 'hour' | 'day';

/** Energy by Meter: stacked kWh per meter, per hour or per site day. Retired meters are not in the hierarchy, so never counted. */
export function EnergyByMeter() {
  const meters = useMeters().filter((m) => !m.isTotal);
  const [period, setPeriod] = useState<Exclude<TrendPeriodId, 'window'>>('last_7d');
  const [grain, setGrain] = useState<Grain>('day');
  const now = useNow(period === 'today' || period === 'last_24h' ? LIVE_MS * 12 : null);
  const range = useMemo(
    () => trendRange(period, now),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [period, Math.floor(now / 3_600_000)],
  );
  const ids = meters.map((m) => m.deviceId);
  const q = useQuery({
    queryKey: ['trends-v2-energy', ids.join(','), range.from, range.to, grain] as const,
    enabled: ids.length > 0,
    refetchInterval: range.live ? 60_000 : false,
    queryFn: ({ signal }) =>
      api.nodeEnergy(
        {
          deviceId: ids,
          tagKey: 'e_act_del',
          from: new Date(range.from).toISOString(),
          to: new Date(range.to).toISOString(),
          grain,
        },
        signal,
      ),
  });

  const view = useMemo(() => {
    const devs = q.data?.devices ?? [];
    const times = [...new Set(devs.flatMap((d) => d.series.map((b) => Date.parse(b.ts))))].sort(
      (a, b) => a - b,
    );
    const at = new Map(times.map((t, i) => [t, i]));
    const rows = meters.map((m, i) => {
      const dev = devs.find((d) => d.deviceId === m.deviceId);
      const data: Array<number | null> = times.map(() => null);
      for (const b of dev?.series ?? []) {
        const v = bucketKwh(b, dev?.unit ?? null);
        data[at.get(Date.parse(b.ts))!] = v === null ? null : Math.round(v);
      }
      return { id: m.deviceId, name: m.name, color: PAL12[i % PAL12.length]!, data };
    });
    return { times, rows };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q.data, ids.join(',')]);

  const cats = view.times.map((t) =>
    grain === 'hour'
      ? range.to - range.from > 48 * 3_600_000
        ? axisLabel(t, range)
        : fmtTime(t)
      : fmtDateShort(t),
  );
  const hasData = view.rows.some((r) => r.data.some((v) => v !== null));
  const option = useMemo(
    () =>
      trendStackedOption({
        categories: cats,
        yName: 'kWh',
        unit: 'kWh',
        colors: PAL12,
        series: view.rows.map((r) => ({ name: r.name, data: r.data })),
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [view, grain, range],
  );
  const csv = (): CsvData => ({
    filename: `energy-by-meter-${range.id}-${grain}`,
    headers: ['Time', ...view.rows.map((r) => `${r.name} (kWh)`)],
    rows: view.times.map((t, k) => [fmtDateTime(t), ...view.rows.map((r) => csvNum(r.data[k]))]),
  });

  const body = () => (
    <div className="trends-wrap">
      <Toolbar
        period={period}
        onPeriod={(id) => setPeriod(id as Exclude<TrendPeriodId, 'window'>)}
        options={TREND_PERIODS}
        live={range.live}
        csvDisabled={!hasData}
        onCsv={() => saveCsv(csv())}
        extra={
          <span className="trends-seg" role="group" aria-label="Grain">
            {(['hour', 'day'] as const).map((g) => (
              <button
                key={g}
                type="button"
                className={grain === g ? 'on' : ''}
                aria-pressed={grain === g}
                onClick={() => setGrain(g)}
              >
                {g === 'hour' ? 'Hour' : 'Day'}
              </button>
            ))}
          </span>
        }
      />
      {q.isError ? (
        <div className="g-error" role="alert">
          Energy data could not be loaded.
        </div>
      ) : q.isLoading || (ids.length === 0 && meters.length === 0) ? (
        <div className="trends-empty" role="status">
          Loading energy...
        </div>
      ) : !hasData ? (
        <div className="trends-empty" role="status">
          No data in this period.
        </div>
      ) : (
        <>
          <Legend
            items={view.rows.map((r) => ({
              name: r.name,
              color: r.color,
              val: r.data.reduce<number>((a, v) => a + (v ?? 0), 0),
              unit: 'kWh',
              dp: 0,
            }))}
          />
          <div className="trends-chart">
            <EChart option={option} height="100%" />
          </div>
        </>
      )}
    </div>
  );

  return (
    <GadgetGrid cols={1} rows={1} cells={[{}]}>
      <GadgetCard
        title="Energy by Meter"
        subtitle={`${rangeSubtitle({ ...range, shownTo: range.live ? now : range.shownTo })} - kWh per ${grain}`}
        subtitleTz={false}
        trendId="energy-meter"
        toCsv={() => (hasData ? csv() : null)}
      >
        {body}
      </GadgetCard>
    </GadgetGrid>
  );
}
