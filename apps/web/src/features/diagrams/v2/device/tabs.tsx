import { useEffect, useMemo } from 'react';
import {
  ALARM_KIND_INFO,
  kvahFromVah,
  periodNeedsSubHourData,
  type DeviceSettings,
} from '@qtech-ems/contracts';
import { PresetChart } from '@/design/charts/presets';
import { deviceDemand } from '@/features/diagrams/device/demand';
import { counterToK, usable, type Readings } from '@/features/diagrams/device/readings';
import { hhmm, toKw } from '@/features/dashboards/gadgets/model';
import { presetRange, toSiteIso } from '@/features/energy/model';
import {
  useAlarmHistory,
  usePeriodCut,
  useSiteSettings,
  useTodayLabel,
} from '@/shared/api/queries';
import { useSingleConnection } from '@/features/setup/v2/bill/useBilling';
import { deviceLimits, refSourceText, type Ref } from '../../device/limits';
import type { Device, DeviceTag } from '@/shared/api/types';
import { useHierarchy } from '@/shared/hierarchy';
import { EM_DASH, fmtNumber } from '@/shared/lib/format';
import { fmtSiteDateTime, fmtSiteTime } from '@/shared/lib/time';
import { NOT_MEASURED, isThdReported, thdText } from '@/shared/metrics/thd';
import { useDeviceEnergy, useDeviceStats, useRangeTrend, useSampleWindow } from './hooks';
import {
  lineToLine,
  NET_NOTES,
  netEnergy,
  statValue,
  neutralCurrent,
  percentLoad,
  thdFromValues,
  thdTrendKeys,
  unbalancePct,
} from './model';

export interface TabProps {
  id: string;
  name: string;
  readings: Readings;
  online: boolean;
  isTotal: boolean;
  tags: readonly DeviceTag[];
  settings: DeviceSettings | null;
}

const v = (r: Readings, k: string) => usable(r[k]);
const dash = (x: number | null, dp: number, unit = '') =>
  x === null ? EM_DASH : `${fmtNumber(x, dp)}${unit ? ` ${unit}` : ''}`;

function Tile({
  label,
  value,
  sub,
  id,
}: {
  label: string;
  value: React.ReactNode;
  sub?: React.ReactNode;
  id?: string;
}) {
  return (
    <div className="dv-tile">
      <span>{label}</span>
      <b id={id}>{value}</b>
      {sub ? <em>{sub}</em> : null}
    </div>
  );
}

const siteDay = (offsetDays = 0) => {
  const r = presetRange('today', Date.now());
  return { from: r.from + offsetDays * 86_400_000, to: r.to + offsetDays * 86_400_000 };
};

/** Phase values of the device page: from the meter's own tags, derived (120 degree phasors) when absent. */
export function phaseValues(r: Readings, online: boolean) {
  const get = (k: string) => (online ? v(r, k) : null);
  const vln = ['v_an', 'v_bn', 'v_cn'].map(get);
  const i = ['i_a', 'i_b', 'i_c'].map(get);
  const vllTag = ['v_ab', 'v_bc', 'v_ca'].map(get);
  // The meter's own L-L reading wins; a missing one is calculated from the phase voltages (120 degree phasors).
  const vllCalc: boolean[] = [];
  const vll = vllTag.map((x, k) => {
    if (x !== null) {
      vllCalc.push(false);
      return x;
    }
    const a = vln[k] ?? null;
    const b = vln[(k + 1) % 3] ?? null;
    const calc = a !== null && b !== null ? lineToLine(a, b) : null;
    vllCalc.push(calc !== null);
    return calc;
  });
  const all = <T,>(a: (T | null)[]): a is T[] => a.every((x) => x !== null);
  const mean = (a: (number | null)[]) => {
    const g = a.filter((x): x is number => x !== null);
    return g.length ? g.reduce((s, x) => s + x, 0) / g.length : null;
  };
  const iNTag = get('i_n');
  const iN = iNTag ?? (all(i) ? neutralCurrent(i as [number, number, number]) : null);
  const iNCalc = iNTag === null && iN !== null;
  return {
    vln,
    vll,
    vllCalc,
    i,
    iN,
    iNCalc,
    vllAvg: get('v_ll_avg') ?? mean(vll),
    iAvg: get('i_avg') ?? mean(i),
  };
}

export function VoltsAmpsTab({ readings: r, online, settings }: TabProps) {
  const p = phaseValues(r, online);
  const kwRaw = online ? v(r, 'p_total') : null;
  const kw = kwRaw === null ? null : toKw(kwRaw, r['p_total']?.unit ?? null);
  const rated = settings?.ratedCurrentA ?? null;
  return (
    <>
      <div className="dv-tiles">
        <Tile label="Power" value={dash(kw, 1, 'kW')} />
        <Tile label="Voltage L-L (avg)" value={dash(p.vllAvg, 1, 'V')} />
        <Tile label="Current (avg)" value={dash(p.iAvg, 1, 'A')} />
        <Tile label="Power factor" value={dash(online ? v(r, 'pf_total') : null, 2)} />
        <Tile label="Frequency" value={dash(online ? v(r, 'freq') : null, 2, 'Hz')} />
      </div>
      <table className="dv-tbl">
        <thead>
          <tr>
            <th>Phase</th>
            <th>Voltage L-N (V)</th>
            <th>Pair</th>
            <th>Voltage L-L (V)</th>
            <th>Current (A)</th>
            {rated !== null && <th>Load (% of rated current)</th>}
          </tr>
        </thead>
        <tbody>
          {['L1', 'L2', 'L3'].map((ph, k) => {
            const load = percentLoad(p.i[k] ?? null, rated);
            return (
              <tr key={ph}>
                <th scope="row">{ph}</th>
                <td className="dv-val">{dash(p.vln[k] ?? null, 1)}</td>
                <td>{`${ph}-${['L2', 'L3', 'L1'][k]}`}</td>
                <td className="dv-val">
                  {dash(p.vll[k] ?? null, 1)}
                  {p.vllCalc[k] && <span className="dv-calc"> calculated</span>}
                </td>
                <td className="dv-val">{dash(p.i[k] ?? null, 1)}</td>
                {rated !== null && <td className="dv-val">{dash(load, 1, '%')}</td>}
              </tr>
            );
          })}
          <tr>
            <th scope="row">N</th>
            <td>{EM_DASH}</td>
            <td>{EM_DASH}</td>
            <td>{EM_DASH}</td>
            <td className="dv-val">
              {dash(p.iN, 1)}
              {p.iNCalc && <span className="dv-calc"> calculated</span>}
            </td>
            {rated !== null && <td>{EM_DASH}</td>}
          </tr>
        </tbody>
      </table>
      {(p.vllCalc.some(Boolean) || p.iNCalc) && (
        <div className="dv-note">
          Values marked calculated are derived from the three phase values (120° phasors); the meter
          does not report them.
        </div>
      )}
      {rated === null && <div className="dv-note">Set rated current to see % load.</div>}
    </>
  );
}

const THD_KEYS = [
  'thd_v_ln',
  'thd_v_an',
  'thd_v_bn',
  'thd_v_cn',
  'thd_v_ll',
  'thd_v_ab',
  'thd_v_bc',
  'thd_v_ca',
  'thd_i_a',
  'thd_i_b',
  'thd_i_c',
];

/** 'value' when the meter reports THD now, 'unknown' when it has the tags but no reading, 'none' = Not measured. */
export function thdState(r: Readings, tags: readonly DeviceTag[]): 'value' | 'unknown' | 'none' {
  const values: Record<string, number | null> = {};
  for (const k of THD_KEYS) values[k] = v(r, k);
  if (isThdReported(values)) return 'value';
  return isThdReported(tags.map((t) => t.key)) ? 'unknown' : 'none';
}

export function PowerQualityTab({ id, readings: r, online, tags }: TabProps) {
  const p = phaseValues(r, online);
  const vu = online ? unbalancePct(p.vln) : null;
  const iu = online ? unbalancePct(p.i) : null;
  const pf = online ? v(r, 'pf_total') : null;
  const hz = online ? v(r, 'freq') : null;
  const state = thdState(r, tags);
  const values: Record<string, number | null> = {};
  for (const k of THD_KEYS) values[k] = v(r, k);
  const thd = thdFromValues(values);

  const day = siteDay();
  const from = toSiteIso(day.from);
  const to = toSiteIso(Math.min(Date.now(), day.to));
  const pfTrend = useRangeTrend(id, 'pf_total', from, to, 48);
  const keys = thdTrendKeys(tags.map((t) => t.key));
  const thdV = useRangeTrend(id, state === 'none' ? null : keys.voltage, from, to, 96);
  const thdI = useRangeTrend(id, state === 'none' ? null : keys.current, from, to, 96);

  const hzWin = useSampleWindow(hz, r['freq']?.time ?? null);
  const vuWin = useSampleWindow(vu, r['v_an']?.time ?? null);
  const label = (ts: number) => fmtSiteTime(ts, true);

  const pfPts = pfTrend.data?.points ?? [];
  const thdPts = thdV.data?.points ?? [];
  const thdIPts = thdI.data?.points ?? [];
  const thdSeries = [
    keys.voltage
      ? {
          name: 'THD voltage',
          data: thdPts.map((x) => (x.avg === null ? null : Number(x.avg.toFixed(2)))),
        }
      : null,
    keys.current
      ? {
          name: 'THD current',
          data: thdIPts.map((x) => (x.avg === null ? null : Number(x.avg.toFixed(2)))),
          color: '#3e78c2',
        }
      : null,
  ].filter((s): s is NonNullable<typeof s> => s !== null);
  const thdCats = (thdPts.length ? thdPts : thdIPts).map((x) => fmtSiteTime(Date.parse(x.ts)));

  return (
    <>
      <div className="dv-tiles">
        <Tile label="Voltage unbalance" value={dash(vu, 2, '%')} />
        <Tile label="Current unbalance" value={dash(iu, 2, '%')} />
        <Tile label="Power factor" value={dash(pf, 2)} />
        <Tile label="Frequency" value={dash(hz, 2, 'Hz')} />
        <div className="dv-tile">
          <span>THD (V / I)</span>
          {state === 'value' ? (
            <b>{`${thd.v === null ? EM_DASH : thdText(thd.v)} / ${thd.i === null ? EM_DASH : thdText(thd.i)}`}</b>
          ) : (
            <>
              <b>{EM_DASH}</b>
              {state === 'none' && <em className="dv-badge-nm">{NOT_MEASURED}</em>}
            </>
          )}
        </div>
      </div>
      <div className="dv-charts">
        <div className="dv-ch">
          <h3>Power factor today (hourly)</h3>
          <div className="dv-c">
            <PresetChart
              preset="line"
              height={220}
              ariaLabel="Power factor today"
              data={{
                categories: pfPts.map((x) => fmtSiteTime(Date.parse(x.ts))),
                series: [
                  {
                    name: 'Power factor',
                    data: pfPts.map((x) => (x.avg === null ? null : Number(x.avg.toFixed(3)))),
                    area: true,
                  },
                ],
                yName: 'PF',
                unit: '',
                yAxis: { min: 0.7, max: 1 },
              }}
            />
          </div>
        </div>
        <div className="dv-ch">
          <h3>Frequency (live samples)</h3>
          <div className="dv-c">
            <PresetChart
              preset="line"
              height={220}
              ariaLabel="Frequency live samples"
              data={{
                categories: hzWin.map((s) => label(s.t)),
                series: [{ name: 'Frequency', data: hzWin.map((s) => Number(s.v.toFixed(3))) }],
                yName: 'Hz',
                unit: 'Hz',
                yAxis: { scale: true },
              }}
            />
          </div>
        </div>
        <div className="dv-ch">
          <h3>Voltage unbalance (live samples)</h3>
          <div className="dv-c">
            <PresetChart
              preset="line"
              height={220}
              ariaLabel="Voltage unbalance live samples"
              data={{
                categories: vuWin.map((s) => label(s.t)),
                series: [
                  {
                    name: 'Voltage unbalance',
                    data: vuWin.map((s) => Number(s.v.toFixed(2))),
                    color: '#3e78c2',
                  },
                ],
                yName: '%',
                unit: '%',
                yAxis: { scale: true, min: 0 },
              }}
            />
          </div>
        </div>
        <div className="dv-ch">
          <h3>THD today (voltage and current)</h3>
          {state === 'none' ? (
            <div className="dv-empty" data-testid="thd-not-measured">
              <span className="dv-badge-nm">{NOT_MEASURED}</span>
              <p>This meter does not report THD.</p>
            </div>
          ) : thdSeries.length === 0 || thdCats.length === 0 ? (
            <div className="dv-empty">No THD readings yet today.</div>
          ) : (
            <div className="dv-c">
              <PresetChart
                preset="line"
                height={220}
                ariaLabel="THD today"
                data={{
                  categories: thdCats,
                  series: thdSeries,
                  yName: '%',
                  unit: '%',
                  yAxis: { scale: true, min: 0 },
                }}
              />
            </div>
          )}
        </div>
      </div>
    </>
  );
}

const STAT_ROWS = [
  ['p_total', 'Power', 'kW', 1],
  ['v_ln_avg', 'Voltage L-N (avg)', 'V', 1],
  ['i_avg', 'Current (avg)', 'A', 1],
  ['pf_total', 'Power factor', '', 2],
  ['freq', 'Frequency', 'Hz', 2],
] as const;

const atText = (iso: string | null) => (iso ? fmtSiteDateTime(Date.parse(iso)) : EM_DASH);

/** History pages read while looking for the newest demand reset (50 rows each, so at most 500 alarms). */
export const RESET_PAGE_CAP = 10;
export const DEMAND_RESET_RULE = 'sys.demand_peak_reset';

/**
 * Newest `sys.demand_peak_reset` info alarm of a meter. The history API has no rule filter, so older pages are read
 * (bounded by RESET_PAGE_CAP) until one is found. The alarm comes from the B1.10 system alarms.
 */
export function useDemandReset(id: string, siteId: string | undefined) {
  const q = useAlarmHistory({ ...(siteId ? { siteId } : {}), deviceId: id });
  const pages = q.data?.pages ?? [];
  const found = pages.flatMap((pg) => pg.items).find((a) => a.ruleId === DEMAND_RESET_RULE);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = q;
  useEffect(() => {
    if (!found && hasNextPage && !isFetchingNextPage && pages.length < RESET_PAGE_CAP)
      void fetchNextPage();
  }, [found, hasNextPage, isFetchingNextPage, fetchNextPage, pages.length]);
  return found;
}

export function EnergyDemandTab({ id, name, readings: r, isTotal, tags }: TabProps) {
  const now = Date.now();
  // today and this month follow the production day of the site (F-1b)
  const cut = usePeriodCut();
  const todayText = useTodayLabel().replace('Today ', 'today ');
  const today = presetRange('today', now, cut);
  const month = presetRange('month', now, cut);
  // a day that starts on a half hour cannot be built from the hourly rollups: no energy figure (F-1a rule)
  const energyOk =
    !periodNeedsSubHourData(cut, today.from, today.to) &&
    !periodNeedsSubHourData(cut, month.from, month.to);
  const tFrom = toSiteIso(today.from);
  const tTo = toSiteIso(today.to);
  const mFrom = toSiteIso(month.from);
  const mTo = toSiteIso(month.to);
  const hasTag = (k: string) => tags.some((t) => t.key === k);

  const kwhT = useDeviceEnergy(id, 'e_act_del', tFrom, tTo, energyOk);
  const kwhM = useDeviceEnergy(id, 'e_act_del', mFrom, mTo, energyOk, true);
  const kvT = useDeviceEnergy(id, 'e_react_del', tFrom, tTo, energyOk);
  const kvM = useDeviceEnergy(id, 'e_react_del', mFrom, mTo, energyOk, true);
  const totalKwh = counterToK(r['e_act_del']);
  const totalKvarh = counterToK(r['e_react_del']);
  const recKwh = counterToK(r['e_act_rec']);
  const vah = usable(r['e_app_del']);
  const kvah =
    vah === null ? null : kvahFromVah(r['e_app_del']?.unit === 'kVAh' ? vah * 1000 : vah);
  const net = netEnergy(totalKwh, recKwh, hasTag('e_act_rec'));
  const showKvah = hasTag('e_app_del') || vah !== null;

  const hierarchy = useHierarchy();
  const settings = useSiteSettings(hierarchy.data?.siteId);
  const mdi = settings.data?.contractMdiKw ?? null;
  // with one utility connection the figure is typed on the bill page
  const single = useSingleConnection();

  const trend = useRangeTrend(id, 'p_total', tFrom, toSiteIso(Math.min(now, today.to)), 1500);
  const demand = useMemo(
    () => (trend.data ? deviceDemand(trend.data, mdi, null) : null),
    [trend.data, mdi],
  );
  const statsToday = useDeviceStats(
    id,
    STAT_ROWS.map((x) => x[0]),
    tFrom,
    toSiteIso(Math.min(now, today.to)),
  );
  const statsMonth = useDeviceStats(id, ['p_total'], mFrom, toSiteIso(Math.min(now, month.to)));
  const monthPeak = statsMonth.data?.stats.find((s) => s.key === 'p_total');
  const monthKw = statValue('p_total', monthPeak?.max, monthPeak?.unit, toKw);

  const siteId = hierarchy.data?.siteId;
  const lastReset = useDemandReset(id, siteId);

  const peakKw = demand?.peakKw ?? null;
  const share = (kw: number | null) =>
    kw === null || mdi === null || mdi <= 0 ? null : (100 * kw) / mdi;
  const fmtE = (x: number | null, u: string) => (x === null ? EM_DASH : `${fmtNumber(x, 0)} ${u}`);

  const profile = demand?.profile ?? [];

  return (
    <>
      <div className="dv-tiles">
        <Tile label={`Active energy ${todayText}`} value={fmtE(kwhT.data?.total ?? null, 'kWh')} />
        <Tile label="Active energy this month" value={fmtE(kwhM.data?.total ?? null, 'kWh')} />
        <Tile label="Active energy, meter total" value={fmtE(totalKwh, 'kWh')} />
        <Tile
          label={`Reactive energy ${todayText}`}
          value={fmtE(kvT.data?.total ?? null, 'kvarh')}
        />
        <Tile label="Reactive energy this month" value={fmtE(kvM.data?.total ?? null, 'kvarh')} />
        <Tile label="Reactive energy, meter total" value={fmtE(totalKvarh, 'kvarh')} />
        {showKvah && <Tile label="Apparent energy, meter total" value={fmtE(kvah, 'kVAh')} />}
        <Tile
          label="Net active energy, meter total (import - export)"
          value={fmtE(net.kwh, 'kWh')}
          sub={net.note ? NET_NOTES[net.note] : undefined}
        />
      </div>
      <div className="dv-tiles">
        <Tile
          label="Peak demand today"
          value={
            peakKw === null || demand?.peakAt == null
              ? EM_DASH
              : `${fmtNumber(peakKw, 1)} kW at ${hhmm(demand.peakAt)}`
          }
        />
        <Tile
          label="Peak demand this month"
          value={monthKw === null ? EM_DASH : `${fmtNumber(monthKw, 1)} kW`}
          sub={monthPeak?.maxAt ? `at ${atText(monthPeak.maxAt)}` : undefined}
        />
        <Tile
          label={isTotal ? 'Today peak vs contract MDI' : 'Today peak, share of contract MDI'}
          value={dash(share(peakKw), 1, '%')}
          sub={
            mdi === null
              ? `Not set: Setup › ${single ? 'Utility connection (bill)' : 'Limits and targets'}`
              : `contract MDI ${fmtNumber(mdi, 0)} kW`
          }
        />
        <Tile
          label={isTotal ? 'Month peak vs contract MDI' : 'Month peak, share of contract MDI'}
          value={dash(share(monthKw), 1, '%')}
        />
        <Tile
          label="Demand last reset"
          value={lastReset ? fmtSiteDateTime(Date.parse(lastReset.startedAt)) : EM_DASH}
          sub={lastReset ? undefined : 'No reset recorded'}
        />
      </div>
      <div className="dv-ch dv-wide">
        <h3>Min / max today</h3>
        <table className="dv-tbl dv-minmax" aria-label={`Min and max today for ${name}`}>
          <thead>
            <tr>
              <th>Quantity</th>
              <th>Min</th>
              <th>at</th>
              <th>Max</th>
              <th>at</th>
              <th>Average</th>
            </tr>
          </thead>
          <tbody>
            {STAT_ROWS.map(([key, label, unit, dp]) => {
              const s = statsToday.data?.stats.find((x) => x.key === key);
              const ok = s && !s.error;
              const f = (x: number | null | undefined) => {
                const val = ok ? statValue(key, x, s?.unit, toKw) : null;
                return val === null ? EM_DASH : `${fmtNumber(val, dp)}${unit ? ` ${unit}` : ''}`;
              };
              const t = (iso: string | null | undefined) =>
                ok && iso ? fmtSiteTime(Date.parse(iso)) : EM_DASH;
              return (
                <tr key={key}>
                  <th scope="row">{label}</th>
                  <td>{f(s?.min)}</td>
                  <td>{t(s?.minAt)}</td>
                  <td>{f(s?.max)}</td>
                  <td>{t(s?.maxAt)}</td>
                  <td>{f(s?.avg)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="dv-ch dv-wide">
        <h3>15-minute demand profile today (kW)</h3>
        <div className="dv-c dv-tall">
          <PresetChart
            preset="bar"
            height={280}
            ariaLabel="15-minute demand profile today"
            data={{
              categories: profile.map(([ts]) => hhmm(ts)),
              series: [
                {
                  name: 'Demand (15 min)',
                  data: profile.map(([, kw]) => (kw === null ? null : Number(kw.toFixed(1)))),
                },
              ],
              yName: 'kW',
              unit: 'kW',
              legend: false,
              ...(isTotal && mdi !== null
                ? { limit: { value: mdi, label: `Contract MDI ${fmtNumber(mdi, 0)} kW` } }
                : {}),
            }}
          />
        </div>
      </div>
    </>
  );
}

const PRIO: Record<string, string> = { high: 'High', medium: 'Medium', low: 'Low' };

export function LogsTab({ id }: { id: string }) {
  const siteId = useHierarchy().data?.siteId;
  const q = useAlarmHistory({ ...(siteId ? { siteId } : {}), deviceId: id });
  const items = (q.data?.pages ?? []).flatMap((pg) => pg.items).slice(0, 60);
  if (q.isError)
    return (
      <div className="dv-empty" role="alert">
        Could not load this meter&apos;s events.
      </div>
    );
  if (q.isPending)
    return (
      <div className="dv-empty" role="status">
        Loading events...
      </div>
    );
  if (items.length === 0) return <div className="dv-empty">No events recorded for this meter.</div>;
  return (
    <div className="dv-scroll">
      <table className="dv-tbl dv-logs">
        <thead>
          <tr>
            <th>Time</th>
            <th>Type</th>
            <th>Priority</th>
            <th>Value</th>
            <th>State</th>
          </tr>
        </thead>
        <tbody>
          {items.map((a) => (
            <tr key={a.id}>
              <td>{fmtSiteDateTime(Date.parse(a.startedAt))}</td>
              <td>{ALARM_KIND_INFO[a.kind]?.label ?? a.kind}</td>
              <td>
                <span className={`dv-prio p-${a.priority}`}>{PRIO[a.priority] ?? a.priority}</span>
              </td>
              <td>
                {a.peakValue === null ? EM_DASH : `${fmtNumber(a.peakValue, 2)} ${a.unit}`.trim()}
              </td>
              <td>
                {a.state === 'active'
                  ? a.acknowledgedAt
                    ? 'Active, acknowledged'
                    : 'Active'
                  : a.clearedAt
                    ? `Cleared ${fmtSiteTime(Date.parse(a.clearedAt))}`
                    : 'Cleared'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function SetupTab({
  id,
  name,
  area,
  isTotal,
  device,
  tags,
  readings: r,
  settings,
}: TabProps & { area: string; device: Device | undefined }) {
  const state = thdState(r, tags);
  const set = (x: number | null | undefined, unit: string) =>
    x == null ? 'Not set' : `${fmtNumber(x, x % 1 ? 1 : 0)} ${unit}`;
  const rows: [string, string][] = [
    ['Meter name', name],
    ['Meter ID', id],
    ['Role', isTotal ? 'Incomer (site total)' : 'Feeder meter'],
    ['Area', area],
    ['Meter template', device?.template ?? EM_DASH],
    ['Protocol', device?.connection ? `Modbus via ${device.connection}` : EM_DASH],
    ['Modbus address (unit ID)', device ? String(device.unit_id) : EM_DASH],
    ['Rated current', set(settings?.ratedCurrentA, 'A')],
    ['Nominal voltage', set(settings?.nominalVoltageV, 'V')],
    ['Rated apparent power', set(settings?.ratedKva, 'kVA')],
    // SQL Server cannot store the wiring: no row, instead of a "4-wire" that was never set
    ...(settings?.wiringSupported === false
      ? []
      : [['Wiring', settings?.wiring === 3 ? '3-wire' : '4-wire'] as [string, string]]),
    ['THD', state === 'none' ? NOT_MEASURED : 'Reported by the meter'],
  ];
  const hierarchy = useHierarchy();
  const limits = deviceLimits(tags, useSiteSettings(hierarchy.data?.siteId).data);
  const ref = (x: Ref, unit: string) => `${x.value}${unit}${refSourceText(x.source)}`;
  rows.push(
    ['Nominal phase voltage', ref(limits.vln, ' V')],
    ['Nominal line voltage', ref(limits.vll, ' V')],
    ['Voltage alarm tolerance', ref(limits.vTolPct, ' %')],
    ['Voltage unbalance limit', ref(limits.vUnbalanceMax, ' %')],
    ['Nominal frequency', ref(limits.freqNominal, ' Hz')],
    ['Frequency warning tolerance', ref(limits.freqTol, ' Hz')],
    ['Current unbalance limit', ref(limits.iUnbalanceMax, ' %')],
    ['Minimum power factor', ref(limits.pfMin, '')],
  );
  return (
    <>
      <div className="dv-note dv-ro">
        Read-only view. Meter configuration is changed under Setup.
      </div>
      <dl className="dv-dl">
        {rows.flatMap(([k, val]) => [<dt key={`${k}-t`}>{k}</dt>, <dd key={`${k}-d`}>{val}</dd>])}
      </dl>
    </>
  );
}
