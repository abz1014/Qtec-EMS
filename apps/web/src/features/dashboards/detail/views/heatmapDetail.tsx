import { useState } from 'react';
import { isLongRange, openPeriodEnd } from '@/shared/api/queries';
import { toSiteIso } from '@qtech-ems/contracts';
import { useChartPalette, withAlpha } from '@/design/charts';
import { fmtNumber } from '@/shared/lib/format';
import { NO_SOURCES, lifecycle, useGadgetEnergy, useSourceDevices } from '../../gadgets/data';
import { buildHeatmap, type HeatmapData } from '../../gadgets/Heatmap';
import { energyUnit } from '../../gadgets/model';
import { fmtDigits, fmtQuality } from '../model';
import type { DetailCtx, DetailResult } from '../types';

/** Relative luminance 0..1 of a #rgb or #rrggbb colour; mid-grey when it cannot be read. */
export function luminance(color: string): number {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim());
  if (!m) return 0.5;
  const hex = m[1]!.length === 3 ? m[1]!.replace(/./g, (x) => x + x) : m[1]!;
  const ch = [0, 2, 4].map((k) => {
    const v = parseInt(hex.slice(k, k + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * ch[0]! + 0.7152 * ch[1]! + 0.0722 * ch[2]!;
}

interface Grid {
  /** [day][hour]: kWh; null = no reading; undefined = the hour is outside the period (not yet, or not asked). */
  v: Array<Array<number | null | undefined>>;
  dayTotals: Array<{ sum: number | null; missing: number }>;
  hourTotals: Array<{ sum: number | null; missing: number }>;
  grand: number | null;
  min: number;
  max: number;
}

const sumOf = (vals: Array<number | null | undefined>) => {
  const inPeriod = vals.filter((x): x is number | null => x !== undefined);
  const present = inPeriod.filter((x): x is number => x !== null);
  return {
    sum: present.length ? present.reduce((a, b) => a + b, 0) : null,
    // only hours inside the period can be missing; hours that have not happened yet are not
    missing: inPeriod.length - present.length,
  };
};

/** Pure: lay the hour-by-day cells out as a grid with day and hour totals. */
export function buildGrid(data: HeatmapData): Grid {
  const v = data.days.map(() => Array<number | null | undefined>(24).fill(undefined));
  for (const [h, d, x] of data.cells) if (v[d]) v[d]![h] = x;
  const present = data.cells.map((c) => c[2]).filter((x): x is number => x !== null);
  return {
    v,
    dayTotals: v.map((row) => sumOf(row)),
    hourTotals: Array.from({ length: 24 }, (_, h) => sumOf(v.map((row) => row[h]))),
    grand: present.length ? present.reduce((a, b) => a + b, 0) : null,
    min: present.length ? Math.min(...present) : 0,
    max: present.length ? Math.max(...present) : 0,
  };
}

const total = (t: { sum: number | null; missing: number }, digits = 0) =>
  t.sum === null ? '—' : `${t.missing ? '≥ ' : ''}${fmtNumber(t.sum, digits)}`;

function HeatGrid({
  data,
  grid,
  unit,
  hours,
}: {
  data: HeatmapData;
  grid: Grid;
  unit: string;
  hours: string[];
}) {
  const palette = useChartPalette();
  const [active, setActive] = useState<string | null>(null);
  const colour = palette.series[0] ?? palette.info;
  const span = grid.max - grid.min || 1;
  // text on the strongest cells: white on a dark fill, near-black on the lighter fill
  const onStrong = luminance(colour) > 0.45 ? '#0b1118' : '#ffffff';
  return (
    <div className="gd-heat">
      <p className="gd-heat-read" aria-live="polite">
        {active ?? 'Hover a cell to read its value. Totals are on the right and at the bottom.'}
      </p>
      <div
        className="gd-tablewrap gd-heatwrap"
        role="region"
        aria-label="Heat map, hour of day by day"
        tabIndex={0}
      >
        <table className="gd-heattable">
          <caption className="gd-sr">Energy ({unit}) by hour of day and day, with totals</caption>
          <thead>
            <tr>
              <th scope="col">Day</th>
              {hours.map((h) => (
                <th key={h} scope="col">
                  {h}
                </th>
              ))}
              <th scope="col" className="gd-heat-tot">
                Total
              </th>
            </tr>
          </thead>
          <tbody>
            {data.days.map((day, di) => (
              <tr key={day}>
                <th scope="row">{day}</th>
                {hours.map((h, hi) => {
                  const x = grid.v[di]![hi];
                  // an hour that has not happened yet is blank, not "no reading"
                  if (x === undefined) return <td key={h} className="gd-heat-na" />;
                  const ratio = x === null ? 0 : (x - grid.min) / span;
                  const text =
                    x === null
                      ? `${day} ${h}:00: no reading`
                      : `${day} ${h}:00: ${fmtNumber(x, 1)} ${unit}`;
                  return (
                    <td
                      key={h}
                      title={text}
                      data-empty={x === null ? 'true' : undefined}
                      className={x === null ? 'q-nd-hatch' : undefined}
                      style={
                        x === null
                          ? undefined
                          : {
                              background: withAlpha(colour, 0.12 + 0.88 * ratio),
                              color: ratio > 0.55 ? onStrong : undefined,
                            }
                      }
                      onMouseEnter={() => setActive(text)}
                      onMouseLeave={() => setActive(null)}
                    >
                      {x === null ? <span className="gd-nd">—</span> : fmtNumber(x, 0)}
                    </td>
                  );
                })}
                <td className="gd-heat-tot" title={`${day} total`}>
                  {total(grid.dayTotals[di]!)}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">Total</th>
              {hours.map((h, hi) => (
                <td key={h} title={`${h}:00 total over the period`}>
                  {total(grid.hourTotals[hi]!)}
                </td>
              ))}
              <td className="gd-heat-tot">
                {grid.grand === null ? '—' : fmtNumber(grid.grand, 0)}
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
      <div className="gd-legend" aria-hidden="true">
        <span>{fmtNumber(grid.min, 0)}</span>
        <span
          className="gd-legend-bar"
          style={{ background: `linear-gradient(90deg, ${withAlpha(colour, 0.12)}, ${colour})` }}
        />
        <span>
          {fmtNumber(grid.max, 0)} {unit}
        </span>
      </div>
    </div>
  );
}

/** Hour-by-day heat map with hover values and a total row and column. */
export function useHeatmapDetail(d: DetailCtx): DetailResult {
  const { ctx, period } = d;
  const { query, devices } = useSourceDevices(ctx);
  const ids = devices.map((x) => x.id);
  const from = period.current.from;
  const to = openPeriodEnd(from, period.current.to, period.now);
  const energy = useGadgetEnergy(
    ids,
    ctx.measurement,
    { from: toSiteIso(from), to: toSiteIso(to) },
    'hour',
    { long: isLongRange(from, period.current.to) },
  );
  if (query.isSuccess && ids.length === 0) return { state: 'empty', reason: NO_SOURCES };
  const state = lifecycle([query, energy]);
  if (state) return state;
  const data = buildHeatmap(ids, energy.data, from, to, ctx.measurement);
  if (data.cells.every((c) => c[2] === null))
    return { state: 'empty', reason: 'No hourly energy readings in this period.' };
  const grid = buildGrid(data);
  const unit = energyUnit(ctx.measurement);
  const withValue = data.cells.filter((c) => c[2] !== null);
  const top = withValue.reduce((m, c) => ((c[2] as number) > (m[2] as number) ? c : m));
  const low = withValue.reduce((m, c) => ((c[2] as number) < (m[2] as number) ? c : m));
  const hourAvg = grid.hourTotals.map((t, h) => ({
    h,
    avg: t.sum === null ? null : t.sum / (data.days.length - t.missing),
  }));
  const bestHour = hourAvg.reduce<{ h: number; avg: number } | null>(
    (m, x) => (x.avg !== null && (m === null || x.avg > m.avg) ? { h: x.h, avg: x.avg } : m),
    null,
  );
  const quality = (withValue.length / data.cells.length) * 100;
  return {
    state: 'ready',
    data: {
      unit,
      chartLabel: 'Hour by day',
      chart: <HeatGrid data={data} grid={grid} unit={unit} hours={data.hours} />,
      summary: [
        { label: 'Total', value: fmtDigits(grid.grand, 0, unit), note: period.current.label },
        {
          label: 'Highest hour',
          value: fmtDigits(top[2], 1, unit),
          note: `${data.days[top[1]]} ${data.hours[top[0]]}:00`,
        },
        {
          label: 'Lowest hour',
          value: fmtDigits(low[2], 1, unit),
          note: `${data.days[low[1]]} ${data.hours[low[0]]}:00`,
        },
        {
          label: 'Busiest hour of day',
          value: bestHour ? `${data.hours[bestHour.h]}:00` : '—',
          note: bestHour ? `${fmtNumber(bestHour.avg, 0)} ${unit} on average` : undefined,
        },
        {
          label: 'Data quality',
          value: fmtQuality(quality),
          note: `${withValue.length} of ${data.cells.length} hours with a reading`,
        },
      ],
      notes: [
        'Hours with no reading are hatched and left out of the totals; a total marked ≥ is a lower bound.',
      ],
      table: {
        caption: `Hourly energy, ${period.current.label}`,
        columns: [
          { label: 'Day' },
          { label: 'Hour' },
          { label: `Energy (${unit})`, numeric: true, digits: 1 },
        ],
        rows: data.cells.map(([h, di, v]) => [data.days[di], `${data.hours[h]}:00`, v]),
      },
    },
  };
}
