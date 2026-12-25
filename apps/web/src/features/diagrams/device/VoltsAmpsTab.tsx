import { useEffect, useMemo, useState } from 'react';
import { useQueries } from '@tanstack/react-query';
import { RotateCw } from 'lucide-react';
import { Button, EmptyState, HScroll, Panel, Segmented, isDisplayable } from '@/design';
import { EChart, useChartPalette, useReducedMotion, type Limit } from '@/design/charts';
import { api } from '@/shared/api/client';
import { useSearchParams } from 'react-router-dom';
import { queryKeys, useTrend } from '@/shared/api/queries';
import { fmtNumber } from '@/shared/lib/format';
import { useLiveValue } from '@/shared/live/useLive';
import { startOfSiteDay } from '@/features/energy/model';
import { fmtSiteDateTime } from '@/shared/lib/time';
import { buildBulletOption, buildDeviceTrendOption } from './charts';
import { Kpi, Val } from './Kpi';
import {
  average,
  band,
  currentStatus,
  dayExtremes,
  deviationText,
  pfStatus,
  refSourceText,
  type RefSource,
  phaseRows,
  rangeStatus,
  type Limits,
} from './limits';
import { DEFAULT_NOT_SET_TEXT } from '@qtech-ems/contracts';
import {
  TREND_RANGES,
  TREND_TAGS,
  buildTrendSeries,
  rangeWindow,
  usable,
  type Readings,
  type TrendRangeKey,
} from './readings';

export interface TabProps {
  id: string;
  readings: Readings;
  limits: Limits;
  offline: boolean;
}

const DAY_KEYS = ['v_an', 'v_bn', 'v_cn', 'i_a', 'i_b', 'i_c'] as const;

/** Today's min and max per phase from the trend endpoint (buckets carry min/max). */
function useDayExtremes(id: string, readings: Readings) {
  const qs = useQueries({
    queries: DAY_KEYS.map((key) => ({
      queryKey: queryKeys.trend(id, key, 'today-extremes'),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        api.trend(
          id,
          key,
          {
            from: new Date(startOfSiteDay(Date.now())).toISOString(),
            to: new Date().toISOString(),
            maxPoints: 300,
          },
          signal,
        ),
      refetchInterval: 60_000,
    })),
  });
  // the live reading is merged in: max today is never below the value on screen
  return Object.fromEntries(
    DAY_KEYS.map((k, i) => [k, dayExtremes(qs[i]?.data?.points, usable(readings[k]))]),
  );
}

const ref = (text: string, source: RefSource) => `${text}${refSourceText(source)}`;

export function VoltsAmpsTab({ id, readings: r, limits: lim, offline }: TabProps) {
  const palette = useChartPalette();
  const reduced = useReducedMotion();
  const extremes = useDayExtremes(id, r);
  const rows = phaseRows(r);
  const [lnLo, lnHi] = band(lim.vln.value, lim.vTolPct.value);
  const [llLo, llHi] = band(lim.vll.value, lim.vTolPct.value);
  const lnAvg = average(rows.map((x) => x.vln));
  const llAvg = average(rows.map((x) => x.vll));
  const iAvg = average(rows.map((x) => x.amps));
  const tolText = `±${fmtNumber(lim.vTolPct.value, 0)} %`;
  const lead = r['pf_total_lead'];
  const leadFlag = lead && isDisplayable(lead.quality, lead.value) ? lead.value !== 0 : null;

  const bullet = useMemo(
    () =>
      buildBulletOption({
        rows: rows.map((x) => ({ label: x.label, value: offline ? null : x.vln })),
        lo: lnLo,
        hi: lnHi,
        nominal: lim.vln.value,
        unit: 'V',
        palette,
        reducedMotion: reduced,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [r, offline, lnLo, lnHi, lim.vln.value, palette, reduced],
  );

  const cell = (v: number | null, q: number, digits = 1) => (
    <td className="px-3 py-2 text-right tabular-nums">
      <Val value={v} quality={q} digits={digits} offline={offline} />
    </td>
  );
  const ext = (key: (typeof DAY_KEYS)[number], which: 'min' | 'max') => (
    <td className="px-3 py-2 text-right tabular-nums text-[var(--muted)]">
      {extremes[key] ? fmtNumber(extremes[key]![which], 1) : '—'}
    </td>
  );

  return (
    <div className="mt-3 space-y-4">
      <div className="grid gap-4 lg:grid-cols-[2fr_1fr] [&>*]:min-w-0">
        <Panel
          title="Phase values"
          aria-label="Phase values"
          actions={<span className="text-xs text-[var(--muted)]">Live</span>}
        >
          <HScroll wrapClassName="-mx-4" role="region" aria-label="Phase values table" tabIndex={0}>
            <table className="w-full min-w-[720px] text-sm">
              <thead className="text-left text-xs text-[var(--muted)]">
                <tr>
                  <th className="px-3 py-2">Phase</th>
                  <th className="whitespace-nowrap px-3 py-2 text-right">Voltage L-N (V)</th>
                  <th className="whitespace-nowrap px-3 py-2 text-right">Voltage L-L (V)</th>
                  <th className="whitespace-nowrap px-3 py-2 text-right">Current (A)</th>
                  <th className="whitespace-nowrap px-3 py-2 text-right">Min V today</th>
                  <th className="whitespace-nowrap px-3 py-2 text-right">Max V today</th>
                  <th className="whitespace-nowrap px-3 py-2 text-right">Min A today</th>
                  <th className="whitespace-nowrap px-3 py-2 text-right">Max A today</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((x) => (
                  <tr key={x.label} className="border-t border-[var(--hairline-soft)]">
                    <th className="px-3 py-2 text-left font-semibold" scope="row">
                      {x.label}
                    </th>
                    {cell(x.vln, x.vlnQ)}
                    <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">
                      <div className="flex items-baseline justify-end gap-1">
                        <Val value={x.vll} quality={x.vllQ} offline={offline} />
                        <span className="text-xs text-[var(--muted)]">({x.vllPair})</span>
                      </div>
                    </td>
                    {cell(x.amps, x.ampsQ)}
                    {ext(x.vlnKey as (typeof DAY_KEYS)[number], 'min')}
                    {ext(x.vlnKey as (typeof DAY_KEYS)[number], 'max')}
                    {ext(x.ampsKey as (typeof DAY_KEYS)[number], 'min')}
                    {ext(x.ampsKey as (typeof DAY_KEYS)[number], 'max')}
                  </tr>
                ))}
                <tr className="border-t border-[var(--hairline)] bg-[var(--head)] font-semibold">
                  <th className="px-3 py-2 text-left" scope="row">
                    Average
                  </th>
                  {cell(lnAvg, 0)}
                  {cell(llAvg, 0)}
                  {cell(iAvg, 0)}
                  <td colSpan={4} />
                </tr>
                <tr className="border-t border-[var(--hairline-soft)] text-[var(--muted)]">
                  <th className="px-3 py-2 text-left font-normal" scope="row">
                    Nominal
                  </th>
                  <td className="px-3 py-2 text-right tabular-nums">
                    {fmtNumber(lim.vln.value, 1)}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">
                    {fmtNumber(lim.vll.value, 1)}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">
                    {lim.rated ? `rated ${fmtNumber(lim.rated.value, 1)}` : '—'}
                  </td>
                  <td colSpan={4} className="px-3 py-2 text-xs">
                    Limits: L-N {fmtNumber(lnLo, 1)}–{fmtNumber(lnHi, 1)} V · L-L{' '}
                    {fmtNumber(llLo, 1)}–{fmtNumber(llHi, 1)} V ({tolText}
                    {lim.vTolPct.source === 'default' || lim.vln.source === 'default'
                      ? `, ${DEFAULT_NOT_SET_TEXT}`
                      : lim.vTolPct.source === 'site' || lim.vln.source === 'site'
                        ? ', set for this site'
                        : ', from device'}
                    )
                  </td>
                </tr>
              </tbody>
            </table>
          </HScroll>
        </Panel>

        <Panel title="Phase voltage vs limits" aria-label="Phase voltage vs limits">
          {offline ? (
            <EmptyState title="Meter offline" description="No phase voltages to compare." />
          ) : (
            <div
              role="img"
              aria-label={`Line-to-neutral voltage per phase against the ${fmtNumber(lnLo, 1)} to ${fmtNumber(lnHi, 1)} volt band`}
            >
              <EChart option={bullet} height={190} />
            </div>
          )}
        </Panel>
      </div>

      <section
        aria-label="Key values"
        className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5"
      >
        <Kpi
          label="Active power"
          value={usable(r['p_total'])}
          quality={r['p_total']?.quality ?? 2}
          digits={1}
          unit="kW"
          offline={offline}
          reference="Total, all phases"
        />
        <Kpi
          label="Voltage L-N average"
          value={usable(r['v_ln_avg']) ?? lnAvg}
          quality={r['v_ln_avg']?.quality ?? (lnAvg === null ? 2 : 0)}
          digits={1}
          unit="V"
          offline={offline}
          reference={ref(`nominal ${fmtNumber(lim.vln.value, 1)} V ${tolText}`, lim.vln.source)}
          status={rangeStatus(usable(r['v_ln_avg']) ?? lnAvg, lnLo, lnHi)}
          note={deviationText(usable(r['v_ln_avg']) ?? lnAvg, lim.vln.value)}
        />
        <Kpi
          label="Current average"
          value={usable(r['i_avg']) ?? iAvg}
          quality={r['i_avg']?.quality ?? (iAvg === null ? 2 : 0)}
          digits={1}
          unit="A"
          offline={offline}
          reference={
            lim.rated ? `rated ${fmtNumber(lim.rated.value, 1)} A` : 'rated current not set'
          }
          status={currentStatus(usable(r['i_avg']) ?? iAvg, lim.rated?.value ?? null)}
        />
        <Kpi
          label="Frequency"
          value={usable(r['freq'])}
          quality={r['freq']?.quality ?? 2}
          digits={2}
          unit="Hz"
          offline={offline}
          reference={ref(
            `${fmtNumber(lim.freqNominal.value, 0)} ± ${fmtNumber(lim.freqTol.value, 1)} Hz`,
            lim.freqNominal.source,
          )}
          status={rangeStatus(
            usable(r['freq']),
            lim.freqNominal.value - lim.freqTol.value,
            lim.freqNominal.value + lim.freqTol.value,
          )}
        />
        <Kpi
          label="Power factor"
          value={usable(r['pf_total'])}
          quality={r['pf_total']?.quality ?? 2}
          digits={2}
          unit=""
          offline={offline}
          reference={ref(`minimum ${fmtNumber(lim.pfMin.value, 2)}`, lim.pfMin.source)}
          status={pfStatus(usable(r['pf_total']), lim.pfMin.value)}
          suffix={leadFlag === null ? undefined : leadFlag ? 'lead' : 'lag'}
        />
      </section>

      <TrendPanel id={id} limits={lim} lnLo={lnLo} lnHi={lnHi} />
    </div>
  );
}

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

/** x of the newest point that has a value. */
function lastGoodX(avg: [number, number | null][]): number {
  for (let k = avg.length - 1; k >= 0; k--) if (avg[k]![1] !== null) return avg[k]![0];
  return avg[avg.length - 1]![0];
}

function TrendPanel({
  id,
  limits: lim,
  lnLo,
  lnHi,
}: {
  id: string;
  limits: Limits;
  lnLo: number;
  lnHi: number;
}) {
  const palette = useChartPalette();
  const reduced = useReducedMotion();
  // Alarm links open the trend of the measured quantity, wide enough to include the alarm time.
  const [params] = useSearchParams();
  const [tagKey, setTagKey] = useState<string>(() => {
    const t = params.get('trend');
    return TREND_TAGS.some((x) => x.key === t) ? (t as string) : 'p_total';
  });
  const [range, setRange] = useState<TrendRangeKey>(() => {
    const at = Date.parse(params.get('at') ?? '');
    if (!Number.isFinite(at)) return '24h';
    const age = Date.now() - at;
    return age < 50 * 60_000
      ? '1h'
      : age < 22 * 3_600_000
        ? '24h'
        : age < 6.5 * 86_400_000
          ? '7d'
          : '30d';
  });
  const tag = TREND_TAGS.find((t) => t.key === tagKey) ?? TREND_TAGS[0];
  const q = useTrend(id, tagKey, range, () => rangeWindow(range), {
    refetchMs: range === '1h' ? 30_000 : 60_000,
  });
  const tail = useLiveTail(id, tagKey, range === '1h');
  const series = useMemo(
    () => (q.data ? buildTrendSeries(q.data.points, q.data.resolution, tail) : null),
    [q.data, tail],
  );
  const unit = q.data?.unit ?? (tag.key === 'pf_total' ? '' : tag.short);
  // The axis spans the requested window and ends at "now" (the request time, or the newest live sample).
  const xRange = useMemo(() => {
    if (!q.data) return undefined;
    const to = Math.max(Date.parse(q.data.to), tail.length ? tail[tail.length - 1]!.t : 0);
    const span = TREND_RANGES.find((x) => x.key === range)?.ms ?? 86_400_000;
    return Number.isFinite(to) ? { from: to - span, to } : undefined;
  }, [q.data, tail, range]);

  const limitLines: Limit[] = useMemo(() => {
    switch (tagKey) {
      case 'v_ln_avg':
        return [
          { value: lnLo, label: 'Min' },
          { value: lnHi, label: 'Max' },
        ];
      case 'i_avg':
        return lim.rated ? [{ value: lim.rated.value, label: 'Rated' }] : [];
      case 'freq':
        return [
          { value: lim.freqNominal.value - lim.freqTol.value, label: 'Min', digits: 2 },
          { value: lim.freqNominal.value + lim.freqTol.value, label: 'Max', digits: 2 },
        ];
      case 'pf_total':
        return [{ value: lim.pfMin.value, label: 'Min', digits: 2 }];
      default:
        return [];
    }
  }, [tagKey, lnLo, lnHi, lim]);

  const option = useMemo(
    () =>
      series
        ? buildDeviceTrendOption({
            name: tag.label,
            points: series.avg,
            unit,
            limits: limitLines,
            palette,
            reducedMotion: reduced,
            maxCap: tagKey === 'pf_total' ? 1 : undefined,
            xRange,
            minFloor: tagKey === 'p_total' ? 0 : undefined,
          })
        : {},
    [series, tag.label, unit, limitLines, palette, reduced, tagKey, xRange],
  );

  return (
    <Panel
      title={`${tag.label} trend`}
      aria-label={`${tag.label} trend`}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <Segmented
            aria-label="Measurement"
            value={tagKey}
            onChange={setTagKey}
            options={TREND_TAGS.map((t) => ({ value: t.key, label: t.short }))}
          />
          <Segmented
            aria-label="Time range"
            value={range}
            onChange={(v) => setRange(v as TrendRangeKey)}
            options={TREND_RANGES.map((x) => ({ value: x.key, label: x.label }))}
          />
        </div>
      }
    >
      <p className="mb-2 text-xs text-[var(--muted)]">
        Site time (Asia/Karachi). Gaps are periods with no good readings; they are never drawn as
        zero.
        {range === '1h' ? ' Live readings are added as they arrive.' : ''}
        {series && series.hasData ? ` Latest point ${fmtSiteDateTime(lastGoodX(series.avg))}.` : ''}
      </p>
      {q.isPending ? (
        <div role="status" className="flex h-[300px] items-center justify-center text-sm">
          Loading trend…
        </div>
      ) : q.isError ? (
        <div role="alert" className="flex h-[300px] flex-col items-center justify-center gap-3">
          <p className="text-sm">Can't load the trend. {q.error.message}.</p>
          <Button onClick={() => void q.refetch()}>
            <RotateCw className="h-4 w-4" aria-hidden="true" /> Try again
          </Button>
        </div>
      ) : series && !series.hasData ? (
        <EmptyState
          title="No good readings in this range"
          description={`No good ${tag.label.toLowerCase()} readings. Pick a longer range.`}
        />
      ) : (
        <div
          role="img"
          aria-label={`${tag.label} trend over the last ${TREND_RANGES.find((x) => x.key === range)?.label}`}
        >
          <EChart option={option} height={300} />
        </div>
      )}
    </Panel>
  );
}
