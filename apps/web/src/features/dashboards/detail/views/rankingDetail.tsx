import { buildCoverage, coverageNote, periodBucketStarts, toSiteIso } from '@qtech-ems/contracts';
import { buildBarOption, useChartPalette, useReducedMotion } from '@/design/charts';
import {
  NO_SOURCES,
  lifecycle,
  sourceUnits,
  useGadgetEnergy,
  useSourceDevices,
} from '../../gadgets/data';
import { alignEnergy, energyUnit, pctChange, sumBuckets } from '../../gadgets/model';
import { buildRanking } from '../../gadgets/Ranking';
import { fmtNumber } from '@/shared/lib/format';
import { fmtDigits, fmtQuality } from '../model';
import type { DetailCtx, DetailResult } from '../types';
import { DetailChart, Sparkline, sourceLink } from '../ui';

/** Every source ranked by energy, with share, comparison and a per-bucket sparkline. */
export function useRankingDetail(d: DetailCtx): DetailResult {
  const { ctx, period } = d;
  const palette = useChartPalette();
  const reduced = useReducedMotion();
  const { query, devices } = useSourceDevices(ctx);
  const units = sourceUnits(ctx, devices);
  const ids = devices.map((x) => x.id);
  const energy = useGadgetEnergy(
    ids,
    ctx.measurement,
    { from: toSiteIso(period.current.from), to: toSiteIso(period.current.to) },
    period.grain,
  );
  const prevBuckets = period.previous ? periodBucketStarts(period, period.previous) : null;
  const prevEnergy = useGadgetEnergy(
    ids,
    ctx.measurement,
    period.previous
      ? { from: toSiteIso(period.previous.from), to: toSiteIso(period.previous.to) }
      : null,
    period.grain,
  );
  if (query.isSuccess && ids.length === 0) return { state: 'empty', reason: NO_SOURCES };
  const state = lifecycle([query, energy, ...(period.previous ? [prevEnergy] : [])]);
  if (state) return state;

  const unit = energyUnit(ctx.measurement);
  const ranking = buildRanking(units, energy.data, period.buckets, ctx.measurement, 500);
  if (ranking.rows.every((r) => r.status !== 'ok'))
    return {
      state: 'empty',
      reason: 'No device has readings for this measurement in this period.',
    };
  const prev = prevBuckets
    ? new Map(
        buildRanking(units, prevEnergy.data, prevBuckets, ctx.measurement, 500).rows.map((r) => [
          r.id,
          r.value,
        ]),
      )
    : null;
  const byId = new Map(units.map((u) => [u.id, u]));
  const spark = (id: string): Array<number | null> => {
    const u = byId.get(id);
    // closed buckets only: the one still accumulating would read as a drop
    const upTo = period.inProgressIndex >= 0 ? period.inProgressIndex : period.buckets.length;
    return u
      ? sumBuckets(
          u.deviceIds.map((x) => alignEnergy(energy.data, x, period.buckets.slice(0, upTo))),
          upTo,
        )
      : [];
  };
  const rows = ranking.rows;
  const total = ranking.total;
  const ok = rows.filter((r) => r.status === 'ok');
  const top = ok[0];
  const share = (v: number | null) => (v !== null && total ? (v / total) * 100 : null);

  const chartRows = rows.slice(0, 20);
  const option = buildBarOption({
    categories: chartRows.map((r) => r.name),
    series: [
      ...(prev
        ? [
            {
              name: period.previous!.label,
              values: chartRows.map((r) => prev.get(r.id) ?? null),
              color: palette.nd,
            },
          ]
        : []),
      {
        name: period.current.label,
        values: chartRows.map((r) => r.value),
        color: palette.series[0],
      },
    ],
    palette,
    reducedMotion: reduced,
    unit,
  }) as { xAxis: { axisLabel?: Record<string, unknown> } };
  option.xAxis.axisLabel = { interval: 0, hideOverlap: true, width: 96, overflow: 'truncate' };

  const table = {
    caption: `Ranking by ${unit}, ${period.current.label}`,
    columns: [
      { label: 'Rank', numeric: true, digits: 0 },
      {
        label: 'Source',
        href: (i: number) => {
          const u = byId.get(rows[i]!.id);
          return u ? sourceLink(u) : null;
        },
      },
      { label: `Energy (${unit})`, numeric: true, digits: 1 },
      { label: 'Share (%)', numeric: true, digits: 1 },
      ...(prev
        ? [
            { label: `${period.previous!.label} (${unit})`, numeric: true, digits: 1 },
            { label: 'Change (%)', numeric: true, digits: 1 },
          ]
        : []),
      { label: 'Status' },
      {
        label: `Per ${period.grain}`,
        render: (i: number) => (
          <Sparkline
            values={spark(rows[i]!.id)}
            label={`${rows[i]!.name} energy per ${period.grain}`}
          />
        ),
      },
    ],
    rows: rows.map((r, i) => {
      const p = prev?.get(r.id) ?? null;
      return [
        r.status === 'ok' ? i + 1 : null,
        r.name,
        r.value,
        share(r.value),
        ...(prev ? [p, pctChange(r.value, p)] : []),
        r.status === 'ok' ? 'ok' : r.status === 'no_data' ? 'no data' : 'not measured',
        null,
      ];
    }),
  };

  // the total adds up several meters: say which have no data or too little of the period (OD-11)
  const note = coverageNote(
    buildCoverage(
      devices.map((x) => {
        const t = energy.data?.tags.find((e) => e.deviceId === x.id);
        return {
          id: x.id,
          name: x.name,
          hasData: !!t?.series.some((b) => b.energy !== null),
          reason: t?.reason ?? null,
          ...(t?.coverage !== undefined ? { pct: t.coverage } : {}),
        };
      }),
    ),
  );

  return {
    state: 'ready',
    data: {
      unit,
      chartLabel: ctx.gadget.title,
      chart: (
        <DetailChart
          option={option}
          label={`${unit} by source, ${period.current.label}: ${top ? `${top.name} highest at ${fmtDigits(top.value, 0, unit)}` : 'no readings'}`}
        />
      ),
      summary: [
        {
          label: 'Total',
          value: fmtDigits(total, 0, unit),
          note: `${ok.length} of ${rows.length} sources`,
        },
        {
          label: 'Highest',
          value: fmtDigits(top?.value, 0, unit),
          note: top ? `${top.name}, ${fmtNumber(share(top.value), 1)}% of total` : undefined,
        },
        {
          label: 'Lowest',
          value: fmtDigits(ok[ok.length - 1]?.value, 0, unit),
          note: ok.length > 1 ? ok[ok.length - 1]!.name : undefined,
        },
        {
          label: 'Average per source',
          value: fmtDigits(total === null ? null : total / ok.length, 0, unit),
        },
        {
          label: 'Data quality',
          value: fmtQuality(rows.length ? (ok.length / rows.length) * 100 : null),
          note: `${ok.length} of ${rows.length} sources with a reading`,
        },
      ],
      notes: [
        ...(note ? [`The totals are partial: ${note}.`] : []),
        'A source with no reading or that does not measure this tag is ranked last and never counted as 0.',
      ],
      table,
    },
  };
}
