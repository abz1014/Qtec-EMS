import { Link } from 'react-router-dom';
import {
  balanceEstimatedNote,
  coverageNote,
  estimatedPart,
  isIncomplete,
  toSiteIso,
} from '@qtech-ems/contracts';
import { buildBarOption, useChartPalette, useReducedMotion } from '@/design/charts';
import { isLongRange, openPeriodEnd, useEnergyBalance } from '@/shared/api/queries';
import { fmtNumber } from '@/shared/lib/format';
import { lifecycle } from '../../gadgets/data';
import { fmtDigits, fmtQuality, fmtSiteDate, fmtSiteDateTime } from '../model';
import type { DetailCtx, DetailResult } from '../types';
import { DetailChart } from '../ui';

const UNIT = 'kWh';

/** Incomer against the sum of its children over time, the residual, and a per-child breakdown. */
export function useBalanceDetail(d: DetailCtx): DetailResult {
  const { ctx, period } = d;
  const palette = useChartPalette();
  const reduced = useReducedMotion();
  const node = ctx.gadget.sources.find((s) => s.kind === 'node');
  const q = useEnergyBalance(
    node
      ? {
          nodeId: node.id,
          siteId: ctx.siteId ?? undefined,
          tagKey: ctx.measurement,
          from: toSiteIso(period.current.from),
          to: toSiteIso(openPeriodEnd(period.current.from, period.current.to, period.now)),
          grain: period.grain,
        }
      : null,
    { long: isLongRange(period.current.from, period.current.to) },
  );
  if (!node) return { state: 'empty', reason: 'Choose a site or area node to balance.' };
  const state = lifecycle([q]);
  if (state) return state;
  const b = q.data!;
  if (!b.incomer)
    return {
      state: 'empty',
      reason: b.warnings[0] ?? 'This node has no total meter to balance against.',
    };
  if (b.children.length === 0)
    return { state: 'empty', reason: 'This node has nothing below it to compare with.' };
  if (b.series.every((s) => s.incomerKwh === null && s.childrenKwh === null))
    return { state: 'empty', reason: 'No energy readings in this period.' };

  const hour = period.grain === 'hour';
  const stamps = b.series.map((s) => Date.parse(s.ts));
  const labels = stamps.map((t) => (hour ? fmtSiteDateTime(t).slice(-5) : fmtSiteDate(t).slice(5)));
  // an incomplete balance states no difference for the period, so not for its hours or days either (answers 18, 134)
  const incomplete = isIncomplete(b.coverage);
  const diffOf = (v: number | null) => (incomplete ? null : v);
  const option = buildBarOption({
    categories: labels,
    series: [
      {
        name: `Incomer (${b.incomer.name})`,
        values: b.series.map((s) => s.incomerKwh),
        color: palette.series[0],
      },
      { name: 'Sum below', values: b.series.map((s) => s.childrenKwh), color: palette.series[1] },
    ],
    palette,
    reducedMotion: reduced,
    unit: UNIT,
    inProgressIndex: period.inProgressIndex >= 0 ? period.inProgressIndex : undefined,
  }) as { series: Array<Record<string, unknown>>; legend: Record<string, unknown> };
  option.series.push({
    type: 'line',
    name: 'Difference',
    data: b.series.map((s) => diffOf(s.residualKwh)),
    smooth: false,
    connectNulls: false,
    showSymbol: b.series.length <= 40,
    symbolSize: 6,
    lineStyle: { width: 2, color: palette.bad },
    itemStyle: { color: palette.bad },
    z: 4,
  });
  option.legend.show = true;

  // per child: energy over the buckets where the balance was computed, so shares are comparable
  const covered = b.series.filter((s) => s.residualKwh !== null);
  const perChild = b.children.map((c, i) => {
    const vals = covered.map((s) => s.byChild[i] ?? null);
    const present = vals.filter((v): v is number => v !== null);
    return {
      c,
      kwh: present.length ? present.reduce((a, x) => a + x, 0) : null,
      complete: present.length === covered.length,
    };
  });
  const incomerKwh = b.summary.incomerKwh;
  const S = b.summary;
  const to = (c: (typeof b.children)[number]) =>
    c.deviceIds.length === 1
      ? `/diagrams/devices/${encodeURIComponent(c.deviceIds[0]!)}`
      : c.deviceIds.length > 1
        ? `/diagrams?node=${encodeURIComponent(c.nodeId)}`
        : null;
  const KIND: Record<string, string> = {
    meter: 'meter',
    total_meter: 'total meter',
    children_sum: 'sum of meters below',
    unmeasured: 'not metered',
  };

  const extra = (
    <section className="gd-sec" aria-label="Breakdown by child">
      <h3 className="gd-h3">Breakdown by child</h3>
      <div className="gd-tablewrap gd-short">
        <table className="gx-table gd-table">
          <caption className="gd-sr">Energy per child below {b.incomer.name}</caption>
          <thead>
            <tr>
              <th scope="col">Child</th>
              <th scope="col">Metered as</th>
              <th scope="col" className="num">
                {UNIT}
              </th>
              <th scope="col" className="num">
                Share of incomer
              </th>
            </tr>
          </thead>
          <tbody>
            {perChild.map(({ c, kwh, complete }) => {
              const link = to(c);
              return (
                <tr key={c.nodeId}>
                  <th scope="row">{link ? <Link to={link}>{c.name}</Link> : c.name}</th>
                  <td>{KIND[c.kind] ?? c.kind}</td>
                  <td className="num">
                    {kwh === null ? <span className="gd-nd">— no data</span> : fmtNumber(kwh, 1)}
                    {kwh !== null && !complete && (
                      <small className="gd-inline-note"> partial</small>
                    )}
                  </td>
                  <td className="num">
                    {kwh === null || !incomerKwh
                      ? '—'
                      : `${fmtNumber((kwh / incomerKwh) * 100, 1)}%`}
                  </td>
                </tr>
              );
            })}
            <tr className="gd-total">
              <th scope="row">Difference (unmetered or loss)</th>
              <td />
              <td className="num">{S.residualKwh === null ? '—' : fmtNumber(S.residualKwh, 1)}</td>
              <td className="num">
                {S.residualPct === null ? '—' : `${fmtNumber(S.residualPct, 1)}%`}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  );

  return {
    state: 'ready',
    data: {
      unit: UNIT,
      chartLabel: 'Energy balance',
      chart: (
        <DetailChart
          option={option}
          label={`Incomer against the sum of ${b.children.length} below, ${period.current.label}: difference ${fmtDigits(S.residualKwh, 0, UNIT)}`}
        />
      ),
      summary: [
        {
          label: 'Incomer',
          value: fmtDigits(S.incomerKwh, 0, UNIT),
          note: [b.incomer.name, estimatedPart(S.incomerEstimatedKwh, (v) => fmtDigits(v, 0, ''))]
            .filter(Boolean)
            .join(', incl. '),
        },
        {
          label: `Sum of ${b.children.length} below`,
          value: fmtDigits(S.childrenKwh, 0, UNIT),
          ...(estimatedPart(S.childrenEstimatedKwh, (v) => fmtDigits(v, 0, ''))
            ? { note: `incl. ${estimatedPart(S.childrenEstimatedKwh, (v) => fmtDigits(v, 0, ''))}` }
            : {}),
        },
        {
          label: 'Difference',
          value: fmtDigits(S.residualKwh, 0, UNIT),
          note: 'Unmetered or loss',
        },
        {
          label: 'Difference share',
          value: S.residualPct === null ? '—' : `${fmtDigits(S.residualPct, 1)}%`,
          note: balanceEstimatedNote(S)
            ? `Of the incomer. ${balanceEstimatedNote(S)}`
            : 'Of the incomer',
        },
        {
          label: 'Data quality',
          value: fmtQuality(S.totalBuckets ? (S.coveredBuckets / S.totalBuckets) * 100 : null),
          note: `${S.coveredBuckets} of ${S.totalBuckets} intervals balanced`,
        },
      ],
      notes: [
        incomplete
          ? 'Totals add up every interval each meter has a reading for.'
          : 'Totals cover the intervals where the incomer and at least one child have a reading.',
        ...(balanceEstimatedNote(S) ? [`${balanceEstimatedNote(S)}.`] : []),
        ...(coverageNote(b.coverage)
          ? [`Difference left blank: ${coverageNote(b.coverage)}.`]
          : []),
        ...b.warnings,
      ],
      extra,
      table: {
        caption: `Energy balance, ${period.current.label}`,
        columns: [
          { label: hour ? 'Hour (Asia/Karachi)' : 'Day' },
          { label: 'Incomer (kWh)', numeric: true, digits: 1 },
          { label: 'Sum below (kWh)', numeric: true, digits: 1 },
          { label: 'Difference (kWh)', numeric: true, digits: 1 },
          { label: 'Difference (%)', numeric: true, digits: 1 },
          { label: 'Quality' },
        ],
        rows: b.series.map((s, i) => [
          hour ? fmtSiteDateTime(stamps[i]!) : fmtSiteDate(stamps[i]!),
          s.incomerKwh,
          s.childrenKwh,
          diffOf(s.residualKwh),
          diffOf(s.residualPct),
          s.quality,
        ]),
      },
    },
  };
}
