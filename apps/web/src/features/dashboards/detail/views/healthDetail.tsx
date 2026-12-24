import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { toSiteIso } from '@qtech-ems/contracts';
import { Pill } from '@/design';
import { buildBarOption, useChartPalette, useReducedMotion } from '@/design/charts';
import { api } from '@/shared/api/client';
import { onlineFraction } from '@/shared/live/metersOnline';
import { useDevices, useOverview, useTodayLabel } from '@/shared/api/queries';
import { fmtNumber } from '@/shared/lib/format';
import { fmtAgo } from '@/shared/lib/time';
import { NO_SOURCES, lifecycle } from '../../gadgets/data';
import { buildDeviceStatus } from '../../gadgets/DeviceStatus';
import { fmtDigits } from '../model';
import type { DetailCtx, DetailResult } from '../types';
import { DetailChart } from '../ui';

const HEALTHY = 97;

/** Meters online and per-meter data health over the chosen period (Meters online, Device status). */
export function useHealthDetail(d: DetailCtx): DetailResult {
  const { ctx, period } = d;
  const palette = useChartPalette();
  const reduced = useReducedMotion();
  const devices = useDevices();
  const overview = useOverview({ refetchMs: 30_000 });
  const todayText = useTodayLabel();
  const to = Math.min(period.now, period.current.to);
  const health = useQuery({
    queryKey: ['detail-health', toSiteIso(period.current.from), toSiteIso(to)] as const,
    queryFn: ({ signal }) =>
      api.dataHealth(
        {
          from: new Date(period.current.from).toISOString(),
          to: new Date(to).toISOString(),
        },
        signal,
      ),
    refetchInterval: 60_000,
  });
  // data health is a nicety: its failure leaves the column empty instead of failing the view
  const state = lifecycle([devices, overview]);
  if (state) return state;
  const s = buildDeviceStatus(
    devices.data ?? [],
    (overview.data?.devices ?? []).map((o) => ({ ...o })),
    health.data?.devices ?? [],
    ctx.deviceIds,
    10_000,
    new Date(period.now),
  );
  if (s.rows.length === 0) return { state: 'empty', reason: NO_SOURCES };
  const rows = s.rows;
  const known = rows.filter((r) => r.healthPct !== null);
  const avg = known.length
    ? known.reduce((a, r) => a + (r.healthPct as number), 0) / known.length
    : null;
  const lowest = known.length
    ? known.reduce((m, r) => ((r.healthPct as number) < (m.healthPct as number) ? r : m))
    : null;
  const offline = rows.filter((r) => r.tone === 'bad').length;
  const never = rows.filter((r) => r.tone === 'nd').length;
  const unit = '%';

  const option = buildBarOption({
    categories: rows.map((r) => (r.healthPct === null ? `${r.name} (no data)` : r.name)),
    series: [
      { name: 'Data health', values: rows.map((r) => r.healthPct), color: palette.series[0] },
    ],
    palette,
    reducedMotion: reduced,
    unit,
    limits: [{ value: HEALTHY, label: 'Healthy', color: palette.ok }],
  }) as {
    yAxis: Record<string, unknown>;
    xAxis: { axisLabel?: Record<string, unknown> };
  };
  option.yAxis.min = 0;
  option.yAxis.max = 100;
  option.xAxis.axisLabel = { interval: 0, hideOverlap: true, width: 96, overflow: 'truncate' };

  const missingHealth = health.isError || known.length === 0;
  return {
    state: 'ready',
    data: {
      unit: null,
      chartLabel: 'Data health per meter',
      chart: (
        <DetailChart
          option={option}
          label={`Data health per meter over ${period.current.label}: average ${fmtDigits(avg, 1, '%')}`}
        />
      ),
      summary: [
        { label: 'Meters online', value: onlineFraction(s.onlineCount, rows.length) },
        {
          label: 'Offline',
          value: String(offline),
          note: never ? `${never} never connected` : undefined,
        },
        {
          label: 'Lowest data health',
          value: fmtDigits(lowest?.healthPct, 1, '%'),
          note: lowest?.name,
        },
        {
          label: 'Data quality',
          value: fmtDigits(avg, 1, '%'),
          note: `Average data health, ${period.current.label.toLowerCase()}`,
        },
      ],
      notes: missingHealth
        ? ['Data health could not be measured for this period; those meters show no value.']
        : ['Data health is the share of expected readings that arrived with good quality.'],
      extra: (
        <section className="gd-sec" aria-label="Meter status">
          <h3 className="gd-h3">Meter status</h3>
          <div className="gd-tablewrap gd-short">
            <table className="gx-table gd-table">
              <caption className="gd-sr">Status of each meter</caption>
              <thead>
                <tr>
                  <th scope="col">Meter</th>
                  <th scope="col">Status</th>
                  <th scope="col">Last seen</th>
                  <th scope="col" className="num">
                    Data health
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <th scope="row">
                      <Link to={`/diagrams/devices/${encodeURIComponent(r.id)}`}>{r.name}</Link>
                    </th>
                    <td>
                      <Pill tone={r.tone} shape>
                        {r.status}
                      </Pill>
                    </td>
                    <td>{r.lastSeen ? fmtAgo(r.lastSeen, period.now) : '—'}</td>
                    <td className="num">
                      {r.healthPct === null ? (
                        <span className="gd-nd">— unknown</span>
                      ) : (
                        `${fmtNumber(r.healthPct, 1)}%`
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ),
      table: {
        caption: `Meters, ${period.current.label}`,
        columns: [
          { label: 'Meter' },
          { label: 'Status' },
          { label: 'Last seen' },
          { label: `${todayText} (kWh)`, numeric: true, digits: 1 },
          { label: 'Data health (%)', numeric: true, digits: 1 },
        ],
        rows: rows.map((r) => [r.name, r.status, r.lastSeen, r.todayKwh, r.healthPct]),
      },
    },
  };
}
