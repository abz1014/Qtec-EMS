import { useMemo } from 'react';
import { QuantityTrendOptionsSchema } from '@qtech-ems/contracts';
import { NO_SOURCES } from '@/features/dashboards/gadgets/data';
import { readPresetColors, type PresetColors } from '@/design/charts/presets';
import { useSiteSettings } from '@/shared/api/queries';
import { useHierarchy } from '@/shared/hierarchy';
import { fmtNumber } from '@/shared/lib/format';
import { useLiveOverview } from '@/shared/live/useMeterState';
import { NOT_MEASURED } from '@/shared/metrics/thd';
import type { V2GadgetProps } from '../registry';
import { Fill } from './chart';
import {
  QUANTITY_TAGS,
  THD_TAGS,
  buildQuantity,
  buildThdMeters,
  liveUnbalance,
  type QuantityModel,
} from './model';
import {
  OpsState,
  foldState,
  useDeviceNames,
  useBodyCsv,
  useResolvedPeriod,
  useSiteHierarchy,
  useTrendBatch,
} from './shared';
import './operations.css';

const V_KEYS = ['v_an', 'v_bn', 'v_cn'] as const;
const I_KEYS = ['i_a', 'i_b', 'i_c'] as const;
const MAX_METERS = 4;

/** Line colours of the mockup: voltage unbalance series 5, current unbalance 3, frequency 2, the rest brand. */
function lineColour(q: string, i: number, C: PresetColors): string {
  if (q === 'v_unbalance') return C.series[4]!;
  if (q === 'i_unbalance') return C.series[2]!;
  if (q === 'freq') return C.series[1]!;
  return i === 0 ? C.brand : C.series[(i + 1) % C.series.length]!;
}

/** "Not measured" panel (owner rule, DEV-018): the meter reports no THD. Same look as the mockup card. */
export function ThdNotMeasured() {
  return (
    <div className="op-thd">
      <div className="op-thd-ico" aria-hidden="true">
        THD
      </div>
      <p>
        <b>Total harmonic distortion is {NOT_MEASURED.toLowerCase()}.</b>
      </p>
      <p>
        The meter template assigned to these meters does not expose harmonic registers. Assign a
        template that does (a power-quality capable meter) and this card will trend voltage and
        current THD against the limit.
      </p>
    </div>
  );
}

/**
 * Short tick labels (0.95, 49.8) leave less room than the axis title (`Power factor`, `Frequency (Hz)`) needs, so the
 * title was cut at the card's left edge. A wider left margin keeps the whole title inside the card (B-5, G24).
 */
export const AXIS_NAME_ROOM = { grid: { left: 42 } } as const;

/**
 * One quantity over time (voltage or current unbalance, power factor, frequency, THD) of the meters the
 * sources resolve to: one line per meter (never summed), against its limit.
 */
export function QuantityTrendBody({ doc, period: preset, sources }: V2GadgetProps) {
  const opts = useMemo(() => QuantityTrendOptionsSchema.safeParse(doc.options).data, [doc.options]);
  const quantity = opts?.quantity ?? 'v_unbalance';
  const period = useResolvedPeriod(doc, preset, 'last_7d');
  const hier = useSiteHierarchy();
  const siteLimits = useSiteSettings(useHierarchy().data?.siteId).data;
  const { names, query: devicesQ } = useDeviceNames();
  const live = useLiveOverview(5_000);
  const isThd = quantity === 'thd';
  // Every quantity here, THD included, is intensive (never summed): one line per meter.
  const total = sources.deviceIds?.length ?? 0;
  const ids = useMemo(() => (sources.deviceIds ?? []).slice(0, MAX_METERS), [sources.deviceIds]);
  const reqs = useMemo(
    () =>
      ids.flatMap((deviceId) =>
        (isThd ? THD_TAGS : [QUANTITY_TAGS[quantity as keyof typeof QUANTITY_TAGS]]).map(
          (tagKey) => ({
            deviceId,
            tagKey,
          }),
        ),
      ),
    [ids, isThd, quantity],
  );
  const range = { from: period.current.from, to: Math.min(period.current.to, period.now) };
  const q = useTrendBatch(reqs, ids.length ? range : null, { maxPoints: 800, refetchMs: 60_000 });

  const model = useMemo<{ q: QuantityModel | null; notMeasured: string[] } | null>(() => {
    if (!q.data) return null;
    if (isThd) {
      const t = buildThdMeters(q.data, ids, names, opts?.limit);
      return { q: t.quantity, notMeasured: t.notMeasured };
    }
    const label = ids.map((id) => names.get(id) ?? id);
    const single = ids.length === 1;
    const title =
      quantity === 'pf'
        ? 'Power factor'
        : quantity === 'freq'
          ? 'Frequency'
          : quantity === 'i_unbalance'
            ? 'Current unbalance'
            : 'Voltage unbalance';
    return {
      q: buildQuantity(
        quantity as Exclude<typeof quantity, 'thd'>,
        q.data,
        label.map((n) => (single ? title : `${title} ${n}`)),
        opts?.limit,
        siteLimits,
      ),
      notMeasured: [],
    };
  }, [q.data, isThd, quantity, opts?.limit, siteLimits, ids, names]);

  useBodyCsv(
    model?.q
      ? {
          headers: ['Time', ...model.q.lines.map((l) => l.name)],
          rows: model.q.categories.map((c, i) => [
            c,
            ...model.q!.lines.map((l) => l.data[i] ?? null),
          ]),
          filename: quantity.replace('_', '-'),
        }
      : null,
  );

  const first = ids[0];
  const dev = live.data?.devices.find((d) => d.id === first);
  const nowText = (() => {
    if (!dev) return null;
    const v = dev.values;
    switch (quantity) {
      case 'v_unbalance': {
        const x = liveUnbalance(v, V_KEYS);
        return x === null ? null : `${fmtNumber(x, 2)} %`;
      }
      case 'i_unbalance': {
        const x = liveUnbalance(v, I_KEYS);
        return x === null ? null : `${fmtNumber(x, 2)} %`;
      }
      case 'pf':
        return typeof v['pf_total']?.value === 'number' ? fmtNumber(v['pf_total'].value, 2) : null;
      case 'freq':
        return typeof v['freq']?.value === 'number' ? `${fmtNumber(v['freq'].value, 3)} Hz` : null;
      default:
        return null;
    }
  })();

  if (hier.query.isError)
    return (
      <OpsState
        kind="error"
        message="The site hierarchy could not be loaded."
        onRetry={() => void hier.query.refetch()}
      />
    );
  if (hier.query.isPending || devicesQ.isPending) return <OpsState kind="loading" />;
  if (ids.length === 0) return <OpsState kind="empty" message={NO_SOURCES} />;
  const state = foldState([q]);
  if (state?.kind === 'error')
    return <OpsState kind="error" message={state.message} onRetry={state.retry} />;
  if (state?.kind === 'loading' || !model) return <OpsState kind="loading" />;
  if (isThd && !model.q) return <ThdNotMeasured />;
  if (!model.q || model.q.categories.length === 0)
    return <OpsState kind="empty" message="No good readings for this period." />;

  const m = model.q;
  const C = readPresetColors();
  return (
    <div className="op-pq">
      {!isThd && (
        <div className="op-now" {...(m.note ? { title: m.note } : {})}>
          Now: <b>{nowText ?? '—'}</b> <span>{names.get(first!) ?? first}, live</span>
        </div>
      )}
      {model.notMeasured.length > 0 && (
        <ul className="op-thd-missing" aria-label="Meters without THD">
          {model.notMeasured.map((id) => (
            <li key={id}>
              <b>{names.get(id) ?? id}</b>: {NOT_MEASURED}
            </li>
          ))}
        </ul>
      )}
      {total > MAX_METERS && (
        <div className="op-now" role="note">
          Showing {MAX_METERS} of {total} meters
        </div>
      )}
      <div className="op-pq-chart">
        <Fill
          preset="line"
          ariaLabel={`${doc.title} trend`}
          option={AXIS_NAME_ROOM}
          data={{
            categories: m.categories,
            unit: m.unit,
            yName: m.yName,
            yAxis: m.yAxis,
            series: m.lines.map((l, i) => ({
              name: l.name,
              data: l.data,
              color: l.dashed ? C.hi : lineColour(quantity, i, C),
              ...(l.dashed ? { dashed: true } : {}),
            })),
          }}
        />
      </div>
    </div>
  );
}
