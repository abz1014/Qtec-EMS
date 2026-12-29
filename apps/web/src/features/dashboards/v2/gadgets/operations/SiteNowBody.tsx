import { useMemo } from 'react';
import {
  addLabelDays,
  buildCoverage,
  isIncomplete,
  periodNeedsSubHourData,
  productionDayAt,
  productionDayByLabel,
  todayLabel,
  toSiteIso,
  unallocatedNote,
  unallocatedOfEnergy,
  type Energy,
  type MeterCoverage,
} from '@qtech-ems/contracts';
import { CoverageNote } from '@/shared/ui';
import { NO_SOURCES, useGadgetEnergy } from '@/features/dashboards/gadgets/data';
import { maxDemandScope } from '@/features/dashboards/gadgets/DemandMdi';
import { alignEnergy, sumBuckets, totalOf } from '@/features/dashboards/gadgets/model';
import { leftOutNotes, pfSums } from '@/features/dashboards/gadgets/pfPlaces';
import { useCalendarCut, useSiteSettings } from '@/shared/api/queries';
import { FROM_FEEDERS } from '@/shared/hierarchy/resolveSources';
import { fmtNumber } from '@/shared/lib/format';
import { useLiveOverview } from '@/shared/live/useMeterState';
import { useActiveSite } from '@/shared/site';
import type { V2GadgetProps } from '../registry';
import { dayHours, mdiGauge, peakDemand, pfOfEnergy, proratedTotal } from './model';
import {
  OpsState,
  foldState,
  useResolvedPeriod,
  useBodyCsv,
  useDeviceNames,
  useSiteHierarchy,
  useTrendBatch,
} from './shared';
import './operations.css';

const HOUR = 3_600_000;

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
  const { names } = useDeviceNames();

  // F-1b: "today" is the production day of the site (06:00 to 06:00 by default); yesterday is the previous
  // production day, compared up to the same time since its start (owner answers 1, 78)
  const { rules, timeZone, settled } = useCalendarCut();
  const cut = useMemo(() => ({ rules, timeZone }), [rules, timeZone]);
  const today0 = productionDayAt(cut.rules, cut.timeZone, now);
  const prev0 = productionDayByLabel(cut.rules, cut.timeZone, addLabelDays(today0.label, -1));
  const day = today0.start;
  const prevStart = prev0.start;
  const dayLen = Math.round((today0.end - today0.start) / HOUR);
  const prevLen = Math.round((prev0.end - prev0.start) / HOUR);
  // a day that does not start on a whole hour cannot be built from the hourly rollups: no figure (F-1a rule)
  // (and nothing is asked until the calendar is known, so a site with another day start never sees 06:00 figures)
  const noFigure = !settled || periodNeedsSubHourData(cut, prev0.start, today0.end);
  const since = todayLabel(today0.dayStart).replace('Today ', '');
  const iso = (from: number, to: number) => ({ from: toSiteIso(from), to: toSiteIso(to) });
  const today = useGadgetEnergy(ids, 'e_act_del', noFigure ? null : iso(day, today0.end), 'hour');
  const yesterday = useGadgetEnergy(
    ids,
    'e_act_del',
    noFigure ? null : iso(prevStart, prev0.end),
    'hour',
  );
  const react = useGadgetEnergy(ids, 'e_react_del', noFigure ? null : iso(day, today0.end), 'hour');
  // the peak is a maximum demand: never the feeders' while an incomer is missing
  const max = maxDemandScope(sources.groups, ids, day, Math.min(now, today0.end));
  const fromFeeders = sources.groups?.some((g) => g.incomerMissing) ?? false;
  const demand = useTrendBatch(
    max.ids.map((deviceId) => ({ deviceId, tagKey: 'p_total' })),
    max.ids.length ? { from: day, to: max.to } : null,
    { maxPoints: 1500, refetchMs: 60_000 },
  );

  const model = useMemo(() => {
    const hours = dayHours(day, dayLen);
    const sumOf = (e: Energy | undefined, start: number, n: number) =>
      sumBuckets(
        ids.map((id) => alignEnergy(e, id, dayHours(start, n))),
        n,
      );
    // OD-11: only the meters that have energy today are added up (the same method as yesterday and kvarh);
    // the ones without are named in a note
    const mine = ids.filter((id) => alignEnergy(today.data, id, hours).measured);
    const has = (id: string) => {
      const m = alignEnergy(today.data, id, hours);
      return m.measured && m.values.some((v) => v !== null);
    };
    const withEnergy = mine.filter(has);
    const kwh = totalOf(
      sumBuckets(
        withEnergy.map((id) => alignEnergy(today.data, id, hours)),
        dayLen,
      ),
    );
    // the share of today each meter has data for (owner answers 18, 19) and the reason, both from the API: it
    // measures a meter from its data-health start (enabled / first reading), so a meter enabled mid-day is not flagged
    const tagOf = (id: string) => today.data?.tags.find((t) => t.deviceId === id);
    const cov = buildCoverage(
      mine.map((id) => ({
        id,
        name: names.get(id) ?? id,
        hasData: has(id),
        pct: tagOf(id)?.coverage ?? null,
        reason: tagOf(id)?.reason ?? null,
      })),
    );
    const coverage: MeterCoverage | null = isIncomplete(cov) ? cov : null;
    const unalloc = unallocatedOfEnergy(today.data, mine);
    const kvarh = totalOf(sumOf(react.data, day, dayLen));
    // a place whose meter had no kvarh counter is left out of the hours it was there, as in the report; only hours
    // that have begun are counted, and the average then takes the hours with both energies
    const begun = hours.filter((t) => t < now).length;
    const used = pfSums(withEnergy, today.data, react.data, hours, begun);
    const both = used.kwh.flatMap((v, i) => {
      const w = used.kvarh[i] ?? null;
      return v === null || w === null ? [] : [[v, w] as const];
    });
    const left = used.leftOut.length > 0;
    const pfHours = left ? both.length : null;
    const pfAvg = left
      ? pfOfEnergy(totalOf(both.map((h) => h[0])), totalOf(both.map((h) => h[1])))
      : pfOfEnergy(kwh, kvarh);
    const pfNotes = leftOutNotes(
      used.leftOut,
      begun,
      (id) => names.get(id) ?? id,
      pfAvg !== null && withEnergy.length > 1,
      { unit: 'hours', tail: 'The power factor covers only the used part.' },
    );
    // yesterday up to the same time since the day start
    const ey = proratedTotal(
      sumOf(yesterday.data, prevStart, prevLen),
      prevStart,
      prevStart + (now - day),
    );
    // live power: the meters that report are added up; the ones that do not are named in a note (OD-11)
    const reading = (id: string, key: string) => {
      const d = live.data?.devices.find((x) => x.id === id);
      const v = d?.online ? d.values[key]?.value : null;
      return typeof v === 'number' ? v : null;
    };
    const liveOf = (key: string) => {
      const vals = ids.map((id) => reading(id, key));
      return totalOf(vals);
    };
    const kw = liveOf('p_total');
    const kvar = liveOf('q_total');
    const liveCov = buildCoverage(
      ids.map((id) => ({
        id,
        name: names.get(id) ?? id,
        hasData: reading(id, 'p_total') !== null,
        // an online meter without a power reading is a setup issue ("Online, no power reading - check setup", owner
        // answer 45); an offline one is "communication lost" (a live state)
        reason: live.data?.devices.find((x) => x.id === id)?.online
          ? ('no_power_reading' as const)
          : ('communication_lost' as const),
      })),
    );
    const liveCoverage: MeterCoverage | null = isIncomplete(liveCov) ? liveCov : null;
    const pfOne =
      ids.length === 1
        ? (live.data?.devices.find((x) => x.id === ids[0])?.values['pf_total']?.value ?? null)
        : null;
    const pf =
      pfOne ?? (kw !== null && kvar !== null && (kw || kvar) ? kw / Math.hypot(kw, kvar) : null);
    const peak = max.none
      ? null
      : peakDemand(
          (demand.data?.series ?? []).filter((s) => !s.error).map((s) => s.points),
          day,
          dayLen,
        );
    return {
      hours,
      kwh,
      unalloc,
      coverage,
      liveCoverage,
      ey,
      kw,
      pf,
      peak,
      pfAvg,
      pfNotes,
      pfHours,
    };
  }, [
    today.data,
    yesterday.data,
    react.data,
    demand.data,
    max.none,
    live.data,
    ids,
    day,
    dayLen,
    prevStart,
    prevLen,
    now,
    names,
  ]);

  const mdi = settings.data?.contractMdiKw ?? null;
  const peakPct = model.peak && mdi ? (100 * model.peak.v) / mdi : null;
  const delta = model.kwh !== null && model.ey ? (100 * (model.kwh - model.ey)) / model.ey : null;

  useBodyCsv(
    ids.length
      ? {
          headers: ['Measure', 'Value', 'Unit'],
          rows: [
            ['Live demand', model.kw === null ? null : +model.kw.toFixed(1), 'kW'],
            [`Energy today ${since}`, model.kwh === null ? null : Math.round(model.kwh), 'kWh'],
            ...(model.unalloc > 0
              ? [['Unallocated energy (gaps over 7 days)', Math.round(model.unalloc), 'kWh']]
              : []),
            ['Peak today', model.peak ? Math.round(model.peak.v) : null, 'kW'],
            ['Peak time', model.peak ? clock(model.peak.at) : null, ''],
            ['Contract MDI', mdi ?? null, 'kW'],
            ['Power factor (live)', model.pf === null ? null : +model.pf.toFixed(2), ''],
          ],
          filename: 'site-now',
        }
      : null,
  );

  const state = settled
    ? foldState(noFigure ? [settings] : [settings, today])
    : { kind: 'loading' as const };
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
          <CoverageNote coverage={model.liveCoverage} className="op-cov" />
          {fromFeeders && <div>{FROM_FEEDERS}</div>}
          {mdi && model.kw !== null
            ? `${fmtNumber((100 * model.kw) / mdi, 0)} % of contract MDI (${fmtNumber(mdi, 0)} kW)`
            : 'Contract MDI not set'}
        </div>
      </div>
      <div className="op-tile">
        <div className="op-tl">Energy today {since}</div>
        <div className="op-tv">
          {fmtNumber(model.kwh, 0)} <small>kWh</small>
        </div>
        <div className="op-ts">
          <CoverageNote coverage={model.coverage} className="op-cov" />
          {delta === null
            ? 'No yesterday figure to compare'
            : `${delta >= 0 ? '+' : ''}${fmtNumber(delta, 1)} % vs yesterday ${since} at the same time`}
          {model.unalloc > 0 && <div>{unallocatedNote(model.unalloc, 'kWh')}</div>}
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
            : (max.note ?? 'No readings yet today')}
          {model.peak && max.note && <div>{max.note}</div>}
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
            : `Today average ${fmtNumber(model.pfAvg, 2)} (energy-weighted${
                model.pfHours === null
                  ? ''
                  : `, over ${model.pfHours} ${model.pfHours === 1 ? 'hour' : 'hours'}`
              })`}
          {model.pfNotes.map((n) => (
            <div key={n}>{n}</div>
          ))}
        </div>
      </div>
    </div>
  );
}
