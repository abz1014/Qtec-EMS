import { useMemo } from 'react';
import { startOfSiteDay, toSiteIso, type Energy } from '@qtech-ems/contracts';
import { NO_SOURCES, useGadgetEnergy } from '@/features/dashboards/gadgets/data';
import { alignEnergy, sumBuckets, totalOf } from '@/features/dashboards/gadgets/model';
import { useSiteSettings } from '@/shared/api/queries';
import { fmtNumber } from '@/shared/lib/format';
import { useLiveOverview } from '@/shared/live/useMeterState';
import { useActiveSite } from '@/shared/site';
import type { V2GadgetProps } from '../registry';
import { DAY, dayHours, mdiGauge, peakDemand, pfOfEnergy, proratedTotal } from './model';
import {
  OpsState,
  foldState,
  useResolvedPeriod,
  usePublishCsv,
  useSiteHierarchy,
  useTrendBatch,
} from './shared';
import './operations.css';

const clock = (ms: number) =>
  new Date(ms).toLocaleTimeString('en-GB', {
    timeZone: 'Asia/Karachi',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });

/** Live site numbers: demand, energy so far today, peak against the contract MDI, power factor (mockup "Site Now"). */
export function SiteNowBody({ doc, period: preset, sources }: V2GadgetProps) {
  const period = useResolvedPeriod(doc, preset, 'today');
  const now = period.now;
  const hier = useSiteHierarchy();
  const { siteId } = useActiveSite();
  const settings = useSiteSettings(siteId);
  const ids = useMemo(() => sources.deviceIds ?? [], [sources.deviceIds]);
  const live = useLiveOverview(5_000);

  const day = startOfSiteDay(now);
  const iso = (from: number) => ({ from: toSiteIso(from), to: toSiteIso(from + DAY) });
  const today = useGadgetEnergy(ids, 'e_act_del', iso(day), 'hour');
  const yesterday = useGadgetEnergy(ids, 'e_act_del', iso(day - DAY), 'hour');
  const react = useGadgetEnergy(ids, 'e_react_del', iso(day), 'hour');
  const demand = useTrendBatch(
    ids.map((deviceId) => ({ deviceId, tagKey: 'p_total' })),
    ids.length ? { from: day, to: Math.min(now, day + DAY) } : null,
    { maxPoints: 1500, refetchMs: 60_000 },
  );

  const model = useMemo(() => {
    const hours = dayHours(day);
    const sumOf = (e: Energy | undefined, start: number) =>
      sumBuckets(
        ids.map((id) => alignEnergy(e, id, dayHours(start))),
        24,
      );
    const kwh = totalOf(sumOf(today.data, day));
    const kvarh = totalOf(sumOf(react.data, day));
    const ey = proratedTotal(sumOf(yesterday.data, day - DAY), day - DAY, now - DAY);
    const kw = ids.reduce<number | null>((a, id) => {
      const d = live.data?.devices.find((x) => x.id === id);
      const v = d?.online ? d.values['p_total']?.value : null;
      return typeof v === 'number' && a !== null ? a + v : null;
    }, 0);
    const kvar = ids.reduce<number | null>((a, id) => {
      const d = live.data?.devices.find((x) => x.id === id);
      const v = d?.online ? d.values['q_total']?.value : null;
      return typeof v === 'number' && a !== null ? a + v : null;
    }, 0);
    const pfOne =
      ids.length === 1
        ? (live.data?.devices.find((x) => x.id === ids[0])?.values['pf_total']?.value ?? null)
        : null;
    const pf =
      pfOne ?? (kw !== null && kvar !== null && (kw || kvar) ? kw / Math.hypot(kw, kvar) : null);
    const peak = peakDemand(
      (demand.data?.series ?? []).filter((s) => !s.error).map((s) => s.points),
      day,
    );
    return { hours, kwh, ey, kw, pf, peak, pfAvg: pfOfEnergy(kwh, kvarh) };
  }, [today.data, yesterday.data, react.data, demand.data, live.data, ids, day, now]);

  const mdi = settings.data?.contractMdiKw ?? null;
  const peakPct = model.peak && mdi ? (100 * model.peak.v) / mdi : null;
  const delta = model.kwh !== null && model.ey ? (100 * (model.kwh - model.ey)) / model.ey : null;

  usePublishCsv(
    doc.id,
    preset,
    ids.length
      ? {
          headers: ['Measure', 'Value', 'Unit'],
          rows: [
            ['Live demand', model.kw === null ? '' : +model.kw.toFixed(1), 'kW'],
            ['Energy today', model.kwh === null ? '' : Math.round(model.kwh), 'kWh'],
            ['Peak today', model.peak ? Math.round(model.peak.v) : '', 'kW'],
            ['Peak time', model.peak ? clock(model.peak.at) : '', ''],
            ['Contract MDI', mdi ?? '', 'kW'],
            ['Power factor (live)', model.pf === null ? '' : +model.pf.toFixed(2), ''],
          ],
          filename: 'site-now',
        }
      : null,
  );

  const state = foldState([settings, today]);
  if (hier.query.isError)
    return (
      <OpsState
        kind="error"
        message="The site hierarchy could not be loaded."
        onRetry={() => void hier.query.refetch()}
      />
    );
  if (hier.query.isPending) return <OpsState kind="loading" />;
  if (ids.length === 0) return <OpsState kind="empty" message={NO_SOURCES} />;
  if (state?.kind === 'loading') return <OpsState kind="loading" />;
  if (state?.kind === 'error')
    return <OpsState kind="error" message={state.message} onRetry={state.retry} />;

  return (
    <div className="op-tiles">
      <div className="op-tile">
        <div className="op-tl">Live demand</div>
        <div className="op-tv">
          {fmtNumber(model.kw, 0)} <small>kW</small>
        </div>
        <div className="op-ts">
          {mdi && model.kw !== null
            ? `${fmtNumber((100 * model.kw) / mdi, 0)} % of contract MDI (${fmtNumber(mdi, 0)} kW)`
            : 'Contract MDI not set'}
        </div>
      </div>
      <div className="op-tile">
        <div className="op-tl">Energy today</div>
        <div className="op-tv">
          {fmtNumber(model.kwh, 0)} <small>kWh</small>
        </div>
        <div className="op-ts">
          {delta === null
            ? 'No yesterday figure to compare'
            : `${delta >= 0 ? '+' : ''}${fmtNumber(delta, 1)} % vs yesterday at the same time`}
        </div>
      </div>
      <div className="op-tile">
        <div className="op-tl">Peak today vs contract MDI</div>
        <div className="op-tv">
          {fmtNumber(model.peak?.v ?? null, 0)} <small>kW</small>
        </div>
        <div className="op-ts">
          {model.peak
            ? `${peakPct === null ? 'Contract MDI not set' : `${fmtNumber(peakPct, 1)} % of contract MDI ${fmtNumber(mdi, 0)} kW`} · at ${clock(model.peak.at)}`
            : 'No readings yet today'}
          {peakPct !== null && (
            <div
              className={`op-gauge ${mdiGauge(peakPct)}`}
              role="img"
              aria-label={`${fmtNumber(peakPct, 0)} percent of contract MDI`}
            >
              <i style={{ width: `${Math.min(100, peakPct)}%` }} />
              <b style={{ left: '90%' }} />
            </div>
          )}
        </div>
      </div>
      <div className="op-tile">
        <div className="op-tl">Power factor</div>
        <div className="op-tv">{fmtNumber(model.pf, 2)}</div>
        <div className="op-ts">
          {model.pfAvg === null
            ? 'Today average not available'
            : `Today average ${fmtNumber(model.pfAvg, 2)} (energy-weighted)`}
        </div>
      </div>
    </div>
  );
}
