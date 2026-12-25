import { useCallback, useMemo } from 'react';
import { useQueries, type UseQueryResult } from '@tanstack/react-query';
import { Panel, Pill } from '@/design';
import { EChart, useChartPalette, useReducedMotion, type Limit, type Point } from '@/design/charts';
import { api } from '@/shared/api/client';
import { queryKeys } from '@/shared/api/queries';
import type { Trend } from '@/shared/api/types';
import { fmtNumber } from '@/shared/lib/format';
import { Val } from './Kpi';
import { buildDeviceTrendOption } from './charts';
import {
  STATUS_TEXT,
  pfStatus,
  rangeStatus,
  refSourceText,
  type Limits,
  type RefSource,
  type Status,
} from './limits';
import { hasValues, trendPoints, unbalanceSeries } from './pqSeries';
import { TAG_LABELS, phaseBalance, usable, type Readings } from './readings';

const DAY_MS = 86_400_000;
const SHAPE: Record<Status, 'ok' | 'warn' | 'bad'> = { ok: 'ok', warn: 'warn', bad: 'bad' };

const THD_KEYS = [
  'thd_v_an',
  'thd_v_bn',
  'thd_v_cn',
  'thd_v_avg',
  'thd_i_a',
  'thd_i_b',
  'thd_i_c',
  'thd_i_avg',
];
const PF_EXTRA = ['pf_a', 'pf_b', 'pf_c', 'pf_disp', 'dpf_total'];

const LABELS: Record<string, string> = {
  ...TAG_LABELS,
  thd_v_an: 'Voltage THD L1',
  thd_v_bn: 'Voltage THD L2',
  thd_v_cn: 'Voltage THD L3',
  thd_v_avg: 'Voltage THD average',
  thd_i_a: 'Current THD L1',
  thd_i_b: 'Current THD L2',
  thd_i_c: 'Current THD L3',
  thd_i_avg: 'Current THD average',
  pf_a: 'Power factor L1',
  pf_b: 'Power factor L2',
  pf_c: 'Power factor L3',
  pf_disp: 'Displacement power factor',
  dpf_total: 'Displacement power factor',
};

interface ChartSpec {
  id: 'unbalance-v' | 'unbalance-i' | 'pf' | 'freq';
  testId: string;
  title: string;
  /** The tag that carries the value when the template has it. */
  tag: string;
  /** Phase tags the value is calculated from when there is no such tag. */
  phases?: string[];
  unit: string;
  digits: number;
  noteCalc?: string;
}

const SPECS: ChartSpec[] = [
  {
    id: 'unbalance-v',
    testId: 'pq-unbalance',
    title: 'Voltage unbalance',
    tag: 'v_unbalance',
    phases: ['v_an', 'v_bn', 'v_cn'],
    unit: '%',
    digits: 1,
    noteCalc: 'Voltage unbalance (calculated from phase voltages)',
  },
  {
    id: 'unbalance-i',
    testId: 'pq-unbalance-i',
    title: 'Current unbalance',
    tag: 'i_unbalance',
    phases: ['i_a', 'i_b', 'i_c'],
    unit: '%',
    digits: 1,
    noteCalc: 'Current unbalance (calculated from phase currents)',
  },
  { id: 'pf', testId: 'pq-pf', title: 'Power factor', tag: 'pf_total', unit: '', digits: 3 },
  { id: 'freq', testId: 'pq-freq', title: 'Frequency', tag: 'freq', unit: 'Hz', digits: 2 },
];

/** Which tags must be fetched for a spec: the tag itself, else the phase tags when all three exist. */
function sourceKeys(s: ChartSpec, readings: Readings): { keys: string[]; calculated: boolean } {
  if (s.tag in readings) return { keys: [s.tag], calculated: false };
  if (s.phases && s.phases.every((k) => k in readings)) return { keys: s.phases, calculated: true };
  return { keys: [], calculated: false };
}

function limitsFor(s: ChartSpec, lim: Limits): { lines: Limit[]; text: string } {
  const src = (r: { source: RefSource }) => refSourceText(r.source);
  switch (s.id) {
    case 'unbalance-v':
      return {
        lines: [{ value: lim.vUnbalanceMax.value, label: 'Max', digits: 1 }],
        text: `Limit ${fmtNumber(lim.vUnbalanceMax.value, 0)} %${src(lim.vUnbalanceMax)}`,
      };
    case 'unbalance-i':
      return {
        lines: [{ value: lim.iUnbalanceMax.value, label: 'Max', digits: 1 }],
        text: `Limit ${fmtNumber(lim.iUnbalanceMax.value, 0)} %${src(lim.iUnbalanceMax)}`,
      };
    case 'pf': {
      return {
        lines: [{ value: lim.pfMin.value, label: 'Min', digits: 2 }],
        text: `Minimum ${fmtNumber(lim.pfMin.value, 2)}${src(lim.pfMin)}`,
      };
    }
    default: {
      const lo = lim.freqNominal.value - lim.freqTol.value;
      const hi = lim.freqNominal.value + lim.freqTol.value;
      return {
        lines: [
          { value: lo, label: 'Min', digits: 2 },
          { value: hi, label: 'Max', digits: 2 },
        ],
        text: `Warning band ${fmtNumber(lo, 2)} to ${fmtNumber(hi, 2)} Hz${src(lim.freqNominal)}`,
      };
    }
  }
}

function statusFor(s: ChartSpec, v: number | null, lim: Limits): Status | null {
  switch (s.id) {
    case 'unbalance-v':
      return rangeStatus(v, 0, lim.vUnbalanceMax.value);
    case 'unbalance-i':
      return rangeStatus(v, 0, lim.iUnbalanceMax.value);
    case 'pf':
      return pfStatus(v, lim.pfMin.value);
    default:
      return rangeStatus(
        v,
        lim.freqNominal.value - lim.freqTol.value,
        lim.freqNominal.value + lim.freqTol.value,
      );
  }
}

/** The last 24 hours (to now) of every tag the charts need, fetched once per tag. */
function usePqTrends(id: string, keys: string[]) {
  const keyList = keys.join(',');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const combine = useCallback(combineTrends(keys), [keyList]);
  return useQueries({
    queries: keys.map((key) => ({
      queryKey: queryKeys.trend(id, key, 'pq-24h'),
      queryFn: ({ signal }: { signal: AbortSignal }) => {
        const to = Date.now();
        return api.trend(
          id,
          key,
          {
            from: new Date(to - DAY_MS).toISOString(),
            to: new Date(to).toISOString(),
            maxPoints: 1500,
          },
          signal,
        );
      },
      refetchInterval: 60_000,
    })),
    // a stable combine keeps `byKey` unchanged between live updates, so the series are not rebuilt each second
    combine,
  });
}

const combineTrends = (keys: string[]) => (qs: UseQueryResult<Trend>[]) => {
  const byKey: Record<string, Trend | undefined> = {};
  keys.forEach((k, i) => (byKey[k] = qs[i]?.data));
  return {
    byKey,
    pending: qs.some((q) => q.isPending),
    failed: qs.length > 0 && qs.every((q) => q.isError),
    to: Math.max(0, ...qs.map((q) => (q.data ? Date.parse(q.data.to) : 0))) || null,
  };
};

type PqTrends = ReturnType<typeof usePqTrends>;

function TrendChart({
  title,
  points,
  unit,
  limits,
  xRange,
  yMax,
  fitData,
}: {
  title: string;
  points: Point[];
  unit: string;
  limits: Limit[];
  xRange: { from: number; to: number };
  yMax?: number;
  fitData: boolean;
}) {
  const palette = useChartPalette();
  const reduced = useReducedMotion();
  const option = useMemo(
    () => ({
      ...buildDeviceTrendOption({
        name: title,
        points,
        unit,
        limits,
        palette,
        reducedMotion: reduced,
        xRange,
        minFloor: fitData ? undefined : 0,
        maxCap: yMax,
      }),
    }),
    [title, points, unit, limits, palette, reduced, xRange, fitData, yMax],
  );
  return (
    <div role="img" aria-label={`${title}, last 24 hours`}>
      <EChart option={option} height={230} />
    </div>
  );
}

function PqChartPanel({
  spec,
  readings,
  limits,
  offline,
  trends,
}: {
  spec: ChartSpec;
  readings: Readings;
  limits: Limits;
  offline: boolean;
  trends: PqTrends;
}) {
  const { keys, calculated } = sourceKeys(spec, readings);
  const reading = readings[spec.tag];
  const calc =
    calculated && spec.phases
      ? phaseBalance(
          spec.phases.map((key, i) => ({ key, label: `L${i + 1}`, reading: readings[key] })),
        ).unbalancePct
      : null;
  const liveValue = calculated ? (offline ? null : calc) : usable(reading);
  const { lines, text } = limitsFor(spec, limits);
  const status = offline ? null : statusFor(spec, liveValue, limits);

  const points = useMemo(
    () =>
      calculated
        ? unbalanceSeries(spec.phases!.map((k) => trends.byKey[k]))
        : trendPoints(trends.byKey[spec.tag]),
    [calculated, spec, trends.byKey],
  );
  const to = trends.to ?? Date.now();
  const xRange = useMemo(() => ({ from: to - DAY_MS, to }), [to]);

  return (
    <Panel
      title={spec.title}
      data-testid={spec.testId}
      actions={
        status && (
          <Pill tone={SHAPE[status]} shape>
            {STATUS_TEXT[status]}
          </Pill>
        )
      }
    >
      {keys.length === 0 ? (
        <p className="text-sm text-[var(--muted)]">Not measured by this meter&apos;s template.</p>
      ) : (
        <>
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            <div className="text-2xl font-semibold tabular-nums">
              <Val
                value={liveValue}
                quality={calculated ? 0 : (reading?.quality ?? 2)}
                digits={spec.digits}
                unit={spec.unit || reading?.unit || ''}
                offline={offline}
              />
            </div>
            <div className="text-xs text-[var(--muted)]">{text}</div>
          </div>
          {calculated && spec.noteCalc && (
            <p className="text-xs text-[var(--muted)]">{spec.noteCalc}</p>
          )}
          <div className="mt-2">
            {trends.pending ? (
              <div role="status" className="flex h-[230px] items-center justify-center text-sm">
                Loading trend…
              </div>
            ) : trends.failed || !hasValues(points) ? (
              <div className="flex h-[230px] items-center justify-center text-sm text-[var(--muted)]">
                No good readings in the last 24 hours.
              </div>
            ) : (
              <TrendChart
                title={spec.title}
                points={points}
                unit={spec.unit}
                limits={lines}
                xRange={xRange}
                yMax={spec.id === 'pf' ? 1 : undefined}
                fitData={spec.id === 'pf' || spec.id === 'freq'}
              />
            )}
          </div>
          {spec.id === 'pf' && <PfExtras readings={readings} offline={offline} />}
          <p className="mt-1 text-xs text-[var(--muted)]">Last 24 hours, Asia/Karachi</p>
        </>
      )}
    </Panel>
  );
}

function PfExtras({ readings, offline }: { readings: Readings; offline: boolean }) {
  const present = PF_EXTRA.filter((k) => k in readings);
  if (!present.length) return null;
  return (
    <dl className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-sm">
      {present.map((k) => (
        <div key={k} className="flex gap-1.5">
          <dt className="text-[var(--muted)]">{LABELS[k] ?? k}</dt>
          <dd className="font-semibold">
            <Val
              value={usable(readings[k])}
              quality={readings[k]!.quality}
              digits={3}
              offline={offline}
            />
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** THD is shown only when the template has it; otherwise one muted line, not a card. */
function ThdSection({ readings, offline }: { readings: Readings; offline: boolean }) {
  const present = THD_KEYS.filter((k) => k in readings);
  if (present.length === 0) {
    return (
      <p
        data-testid="pq-thd"
        className="rounded-xl border border-[var(--hairline)] px-4 py-2 text-sm text-[var(--muted)]"
      >
        Harmonic distortion (THD): Not measured by this meter&apos;s template.
      </p>
    );
  }
  return (
    <Panel title="Harmonic distortion (THD)" data-testid="pq-thd">
      <dl className="grid gap-x-8 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-4">
        {present.map((k) => {
          const r = readings[k]!;
          return (
            <div key={k} className="flex items-baseline justify-between gap-3">
              <dt className="text-[var(--muted)]">{LABELS[k] ?? k}</dt>
              <dd className="font-semibold">
                <Val value={usable(r)} quality={r.quality} digits={1} unit="%" offline={offline} />
              </dd>
            </div>
          );
        })}
      </dl>
    </Panel>
  );
}

export function PqTab({
  id,
  readings,
  limits,
  offline,
}: {
  id: string;
  readings: Readings;
  limits: Limits;
  offline: boolean;
}) {
  const keys = useMemo(
    () => [...new Set(SPECS.flatMap((s) => sourceKeys(s, readings).keys))],
    [readings],
  );
  const trends = usePqTrends(id, keys);
  return (
    <div className="mt-3 space-y-4">
      <div className="grid gap-4 md:grid-cols-2 [&>*]:min-w-0">
        {SPECS.map((s) => (
          <PqChartPanel
            key={s.id}
            spec={s}
            readings={readings}
            limits={limits}
            offline={offline}
            trends={trends}
          />
        ))}
      </div>
      <ThdSection readings={readings} offline={offline} />
    </div>
  );
}
