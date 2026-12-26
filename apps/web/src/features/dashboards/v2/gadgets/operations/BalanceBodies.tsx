import { useMemo } from 'react';
import { useQueries } from '@tanstack/react-query';
import {
  offMidnightDayStart,
  startOfSiteDay,
  balanceEstimatedNote,
  estimatedPart,
  isIncomplete,
  toSiteIso,
  type EnergyBalance,
  isFromFeedersNote,
  isStoppedNote,
} from '@qtech-ems/contracts';
import { readPresetColors } from '@/design/charts/presets';
import { api } from '@/shared/api/client';
import {
  hourReadFrom,
  useEnergyBalance,
  usePeriodCut,
  isLongRange,
  openPeriodEnd,
  balanceRefetchMs,
  orRetry,
} from '@/shared/api/queries';
import { fmtNumber } from '@/shared/lib/format';
import { useActiveSite } from '@/shared/site';
import { CoverageNote, MissingDash } from '@/shared/ui';
import { BALANCE_MIDNIGHT_PRESETS, type V2GadgetProps } from '../registry';
import { Fill } from './chart';
import { areaRow, buildBalance, type AreaRow } from './model';
import { OpsState, foldState, useBodyCsv, useResolvedPeriod, useSiteHierarchy } from './shared';
import './operations.css';

const TAG = 'e_act_del';

/** Why this card's days differ from the others': the whole card at midnight, or only its day bars. */
const MidnightNote = ({ start, barsOnly }: { start: string; barsOnly?: boolean }) => (
  <div className="op-cov op-midnight">
    {barsOnly
      ? `The total runs from ${start} to ${start}. The bars are cut at midnight, so the first and last bars are part days.`
      : `Days on this card run from midnight to midnight. Most other cards count days from ${start}, so totals can differ a little.`}
  </div>
);
/** "(12 kWh estimated)" next to a kWh figure; nothing when none of it is estimated. */
function EstimatedMark({ kwh }: { kwh: number | null }) {
  const t = estimatedPart(kwh, (v) => fmtNumber(v, 0));
  return t ? <small className="op-est"> ({t})</small> : null;
}

/** The node a balance gadget reads: its first node source, else the site root (empty selection = site). */
function useBalanceNode(doc: V2GadgetProps['doc']) {
  const hier = useSiteHierarchy();
  const node = doc.sources.find((s) => s.kind === 'node')?.id ?? hier.root?.id ?? null;
  return { hier, node };
}

function useRange(doc: V2GadgetProps['doc'], preset: V2GadgetProps['period']) {
  // The balance service cuts its day and month bars at midnight: the rolling and yearly ranges stay midnight to
  // midnight, so no bar is a part day (follow-up: production-day balance buckets).
  const midnight = BALANCE_MIDNIGHT_PRESETS.includes(preset ?? doc.period ?? 'last_30d');
  const cut = usePeriodCut();
  // said on the card only when the other cards' days do not start at midnight
  const start = offMidnightDayStart(cut, Date.now());
  const period = useResolvedPeriod(doc, preset, 'last_30d', !midnight);
  return {
    period,
    start,
    midnightNote: midnight && start !== null,
    // "This week" / "This month" start at the day start while the service still cuts the day bars at midnight
    partDayBars:
      !midnight &&
      period.grain !== 'hour' &&
      startOfSiteDay(period.current.from) !== period.current.from,
    from: toSiteIso(period.current.from),
    to: toSiteIso(openPeriodEnd(period.current.from, period.current.to, period.now)),
    long: isLongRange(period.current.from, period.current.to),
  };
}

const kwhCell = (v: number | null) => fmtNumber(v, 0);

/** Incomer against the sum of its children per day, with the loss as a line (mockup "Incomer vs Sum of Children"). */
export function EnergyBalanceBody({ doc, period: preset }: V2GadgetProps) {
  const { hier, node } = useBalanceNode(doc);
  const { siteId } = useActiveSite();
  const { period, from, to, long, start, midnightNote, partDayBars } = useRange(doc, preset);
  const q = useEnergyBalance(
    node
      ? { nodeId: node, ...(siteId ? { siteId } : {}), tagKey: TAG, from, to, grain: period.grain }
      : null,
    { long },
  );
  const model = useMemo(() => (q.data?.incomer ? buildBalance(q.data) : null), [q.data]);
  useBodyCsv(
    model
      ? {
          headers: ['Day', `${model.incomerName} kWh`, 'Sum of children kWh', 'Loss kWh', 'Loss %'],
          rows: model.labels.map((l, i) => {
            const inc = model.incomer[i]!;
            const ch = model.children[i]!;
            return [
              l,
              inc === null ? null : Math.round(inc),
              ch === null ? null : Math.round(ch),
              inc === null || ch === null || isIncomplete(model.coverage)
                ? null
                : Math.round(inc - ch),
              model.lossPct[i] ?? null,
            ];
          }),
          filename: 'energy-balance',
        }
      : null,
  );

  if (hier.query.isError)
    return (
      <OpsState
        kind="error"
        message="The site hierarchy could not be loaded."
        onRetry={() => void hier.query.refetch()}
      />
    );
  if (hier.query.isPending) return <OpsState kind="loading" />;
  if (!node) return <OpsState kind="empty" message="Choose a site or area node to balance." />;
  const state = foldState([q]);
  if (state?.kind === 'error')
    return <OpsState kind="error" message={state.message} onRetry={state.retry} />;
  if (state?.kind === 'loading' || !q.data) return <OpsState kind="loading" />;
  if (!q.data.incomer)
    return (
      <OpsState
        kind="empty"
        message={reason(q.data.warnings) ?? 'This node has no total meter to balance against.'}
      />
    );
  if (q.data.children.length === 0 || !model)
    return (
      <OpsState
        kind="empty"
        message={reason(q.data.warnings) ?? 'This node has nothing below it to compare with.'}
      />
    );
  const C = readPresetColors();
  const loss = model.lossKwh;
  return (
    <div className="op-bal">
      <div className="op-total">
        {model.incomerName} {kwhCell(model.incomerKwh)} kWh
        <EstimatedMark kwh={model.incomerEstimatedKwh} /> − areas {kwhCell(model.childrenKwh)} kWh
        <EstimatedMark kwh={model.childrenEstimatedKwh} /> ={' '}
        <b>
          {loss === null ? (
            <>
              loss <MissingDash />
            </>
          ) : (
            `${kwhCell(loss)} kWh loss (${fmtNumber(model.lossPctTotal, 1)} %)`
          )}
        </b>
        <CoverageNote coverage={model.coverage} className="op-cov" />
        {midnightNote && <MidnightNote start={start!} />}
        {partDayBars && <MidnightNote start={start ?? '00:00'} barsOnly />}
        {balanceEstimatedNote({
          estimatedPct: model.estimatedPct,
          residualPct: model.lossPctTotal,
        }) && (
          <p className="op-cov" data-testid="balance-estimated-note">
            {balanceEstimatedNote({
              estimatedPct: model.estimatedPct,
              residualPct: model.lossPctTotal,
            })}
          </p>
        )}
      </div>
      <div className="op-bal-chart">
        <Fill
          preset="lineOverlayBar"
          ariaLabel="Incomer against the sum of its children"
          data={{
            categories: model.labels,
            bars: [
              { name: 'Sum of areas', data: model.children },
              { name: model.incomerName, data: model.incomer },
            ],
            lines: [{ name: 'Loss (%)', data: model.lossPct, color: C.hi, dashed: true }],
            yName: 'Energy (kWh)',
            y2Name: 'Loss (%)',
            unit: 'kWh',
          }}
        />
      </div>
    </div>
  );
}

/** Why there is no balance. The API's lines about a missing or retired incomer are notes, not the reason. */
const reason = (warnings: readonly string[] | undefined) =>
  warnings?.find((w) => !isFromFeedersNote(w) && !isStoppedNote(w));

/** One row per area under the node: the area's own meter against the meters below it, and its share of the incomer. */
export function BalanceByAreaBody({ doc, period: preset }: V2GadgetProps) {
  const { hier, node } = useBalanceNode(doc);
  const { siteId } = useActiveSite();
  const { period, from, to, long, start, midnightNote } = useRange(doc, preset);
  const base = {
    ...(siteId ? { siteId } : {}),
    tagKey: TAG,
    from,
    to,
    grain: period.grain,
  } as const;
  const top = useEnergyBalance(node ? { nodeId: node, ...base } : null, { long });
  const kids = useMemo(() => (top.data?.children ?? []).map((c, i) => ({ c, i })), [top.data]);
  const subs = useQueries({
    queries: kids.map(({ c }) => ({
      queryKey: ['energy-balance', { nodeId: c.nodeId, ...base }] as const,
      // the same hours as the top meter: see `useEnergyBalance`
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        api.energyBalance(c.nodeId, { ...base, from: hourReadFrom(base.from) }, signal),
      enabled: c.kind !== 'meter',
      refetchInterval: orRetry(balanceRefetchMs(long)),
    })),
  });
  const table = useMemo(() => {
    if (!top.data) return null;
    const inc = top.data.summary.incomerKwh;
    const rows: AreaRow[] = kids.map(({ c, i }, k) => {
      const bal: EnergyBalance | null = c.kind === 'meter' ? null : (subs[k]?.data ?? null);
      const own = top.data!.series.reduce<number | null>((a, b) => {
        const v = b.byChild[i];
        return v === null || v === undefined ? a : (a ?? 0) + v;
      }, null);
      return areaRow(c, bal, inc, own);
    });
    return {
      rows,
      incomer: inc,
      children: top.data.summary.childrenKwh,
      childrenEstimated: top.data.summary.childrenEstimatedKwh ?? null,
      incomerEstimated: top.data.summary.incomerEstimatedKwh ?? null,
      loss: top.data.summary.residualKwh,
      name: top.data.incomer?.name ?? 'Incomer',
      coverage: top.data.coverage ?? null,
    };
  }, [top.data, kids, subs]);
  useBodyCsv(
    table
      ? {
          headers: [
            'Area',
            'Meters',
            'Sum of meters kWh',
            'Area energy kWh',
            'Difference kWh',
            'Share of incomer %',
          ],
          rows: table.rows.map((r) => [
            r.name,
            r.meters,
            r.sumKwh === null ? null : Math.round(r.sumKwh),
            r.areaKwh === null ? null : Math.round(r.areaKwh),
            r.diffKwh === null ? null : +r.diffKwh.toFixed(1),
            r.share === null ? null : +r.share.toFixed(1),
          ]),
          filename: 'balance-by-area',
        }
      : null,
  );

  if (hier.query.isError)
    return (
      <OpsState
        kind="error"
        message="The site hierarchy could not be loaded."
        onRetry={() => void hier.query.refetch()}
      />
    );
  if (hier.query.isPending) return <OpsState kind="loading" />;
  if (!node) return <OpsState kind="empty" message="Choose a site or area node to balance." />;
  const state = foldState([top, ...subs]);
  if (state?.kind === 'error')
    return <OpsState kind="error" message={state.message} onRetry={state.retry} />;
  if (state?.kind === 'loading' || !table) return <OpsState kind="loading" />;
  if (top.data?.children.length === 0)
    return (
      <OpsState
        kind="empty"
        message={reason(top.data.warnings) ?? 'This node has nothing below it to compare with.'}
      />
    );
  if (!top.data?.incomer)
    return (
      <OpsState
        kind="empty"
        message={reason(top.data?.warnings) ?? 'This node has no total meter to balance against.'}
      />
    );
  const pct = (v: number | null) =>
    v !== null && table.incomer ? (100 * v) / table.incomer : null;
  return (
    <div className="op-st-wrap" tabIndex={0} role="region" aria-label="Balance by area">
      {midnightNote && <MidnightNote start={start!} />}
      <table className="op-tbl">
        <thead>
          <tr>
            <th scope="col">Area</th>
            <th scope="col" className="op-n">
              Meters
            </th>
            <th scope="col" className="op-n">
              Sum of meters (kWh)
            </th>
            <th scope="col" className="op-n">
              Area energy (kWh)
            </th>
            <th scope="col" className="op-n">
              Difference (kWh)
            </th>
            <th scope="col" className="op-n">
              Share of incomer (%)
            </th>
          </tr>
        </thead>
        <tbody>
          {table.rows.map((r) => (
            <tr key={r.id}>
              <td>
                <b>{r.name}</b>
                <CoverageNote coverage={r.coverage} className="op-cov" />
              </td>
              <td className="op-n">{r.meters}</td>
              <td className="op-n">
                {kwhCell(r.sumKwh)}
                <EstimatedMark kwh={r.sumEstimatedKwh ?? null} />
              </td>
              <td className="op-n">
                {kwhCell(r.areaKwh)}
                <EstimatedMark kwh={r.areaEstimatedKwh ?? null} />
              </td>
              <td className="op-n">{fmtNumber(r.diffKwh, 1)}</td>
              <td className="op-n">{fmtNumber(r.share, 1)}</td>
            </tr>
          ))}
          <tr className="op-sub">
            <td>Sum of areas</td>
            <td />
            <td />
            <td className="op-n">
              {kwhCell(table.children)}
              <EstimatedMark kwh={table.childrenEstimated} />
            </td>
            <td />
            <td className="op-n">{fmtNumber(pct(table.children), 1)}</td>
          </tr>
          <tr className="op-loss">
            <td>
              Unmetered / losses
              <CoverageNote coverage={table.coverage} className="op-cov" />
            </td>
            <td />
            <td />
            <td className="op-n">{table.loss === null ? <MissingDash /> : kwhCell(table.loss)}</td>
            <td />
            <td className="op-n">{fmtNumber(pct(table.loss), 1)}</td>
          </tr>
          <tr className="op-sub">
            <td>{table.name}</td>
            <td />
            <td />
            <td className="op-n">
              {kwhCell(table.incomer)}
              <EstimatedMark kwh={table.incomerEstimated} />
            </td>
            <td />
            <td className="op-n">{table.incomer === null ? '—' : fmtNumber(100, 1)}</td>
          </tr>
        </tbody>
      </table>
      {(table.childrenEstimated ?? 0) > 0 && (
        <p className="op-cov">
          Estimated energy of a single meter is not marked on its own row; it is included in the
          sum.
        </p>
      )}
    </div>
  );
}
