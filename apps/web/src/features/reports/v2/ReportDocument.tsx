import { Fragment, useMemo, type ReactNode } from 'react';
import { EChart } from '@/design/charts';
import {
  barOption,
  hbarOption,
  lineOption,
  readPresetColors,
  stackedBarOption,
  type BarOpts,
} from '@/design/charts/presets';
import logo from '@/assets/logo-qtech-mark.png';
import { PreviewBadge } from '@/design/gadget';
import {
  cellText,
  shareText,
  type Cell,
  type ReportChart,
  type ReportMeta,
  type ReportView,
  splitColumns,
} from './view';
import './reports-v2.css';

/** Most series that get a legend, on paper and on a wide screen; above that it is longer than it is useful. */
const MAX_LEGEND_SERIES = 25;
/** Most series whose legend a phone-width screen shows; the stylesheet swaps it for the sentence above that. */
const MAX_LEGEND_SERIES_NARROW = 5;

/**
 * The mockup chart preset as an ECharts option, drawn by the all-modules `EChart`. (`PresetChart` creates its
 * instance before its lazy chart modules are registered, so a bar or line series is never laid out the first
 * time a page uses it: a kit follow-up, see the PR.)
 */
function Chart({
  chart,
  label,
  manySeries,
}: {
  chart: ReportChart;
  label: string;
  /** One series per source: the legend is drawn under the chart, not on it, however many lines it takes. */
  manySeries?: boolean;
}) {
  const option = useMemo(() => {
    const C = readPresetColors();
    if (chart.kind === 'hbar')
      return hbarOption(
        { categories: chart.categories, values: chart.values, unit: chart.unit },
        C,
      );
    const data: BarOpts = {
      categories: chart.categories,
      series: chart.series,
      yName: chart.yName,
      ...(chart.unit ? { unit: chart.unit } : {}),
      ...(chart.legend === false || manySeries ? { legend: false } : {}),
      ...(chart.limit ? { limit: chart.limit } : {}),
    };
    return chart.kind === 'line'
      ? lineOption(data, C)
      : chart.kind === 'stackedBar'
        ? stackedBarOption(data, C)
        : barOption(data, C);
  }, [chart, manySeries]);
  const count = manySeries && chart.kind !== 'hbar' ? chart.series.length : 0;
  // from 6 to 25 sources both the list and the sentence are there, and the stylesheet picks one:
  // paper always has the list, a phone-width screen the sentence, also after a resize
  const swap = count > MAX_LEGEND_SERIES_NARROW && count <= MAX_LEGEND_SERIES ? ' rep-swap' : '';
  // the same colours the preset gave the bars
  const legend =
    count > 0 && count <= MAX_LEGEND_SERIES
      ? (option.series as { name: string; itemStyle?: { color?: string } }[])
          .slice(0, count)
          .map((s) => ({ name: s.name, color: s.itemStyle?.color }))
      : null;
  return (
    <>
      <div role="img" aria-label={label}>
        <EChart option={option} height={300} />
      </div>
      {legend && (
        <ul className={`rep-legend${swap}`} aria-label="Chart legend">
          {legend.map((s, i) => (
            <li key={i}>
              <span style={{ background: s.color }} aria-hidden="true" />
              {s.name}
            </li>
          ))}
        </ul>
      )}
      {count > MAX_LEGEND_SERIES_NARROW && (
        <div className={`rep-kn rep-nolegend${swap}`}>
          Chart legend not shown: too many sources. Each one has its own column in the table below.
        </div>
      )}
    </>
  );
}

function Table({
  headers,
  rows,
  totalRow,
  shareCol,
  label,
}: {
  headers: string[];
  rows: Cell[][];
  totalRow?: Cell[];
  shareCol?: number;
  label: string;
}) {
  const numeric = (i: number) => i > 0 && typeof (rows[0] ?? [])[i] === 'number';
  const td = (c: Cell, k: string, i: number) => (
    <td key={k} className={typeof c === 'number' ? 'num' : undefined}>
      {i === shareCol && (typeof c === 'number' || c === null) ? shareText(c) : cellText(c)}
    </td>
  );
  return (
    <table className="rep-tbl" aria-label={label}>
      <thead>
        <tr>
          {headers.map((h, i) => (
            <th key={h} scope="col" className={numeric(i) ? 'num' : undefined}>
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r, ri) => (
          <tr key={ri}>{r.map((c, i) => td(c, `${ri}-${i}`, i))}</tr>
        ))}
        {rows.length === 0 && (
          <tr>
            <td colSpan={headers.length}>No data for the selected period.</td>
          </tr>
        )}
      </tbody>
      {totalRow && (
        <tfoot>
          <tr>{totalRow.map((c, i) => td(c, `t-${i}`, i))}</tr>
        </tfoot>
      )}
    </table>
  );
}

/** One report: toolbar (not printed), then the printable document (mockup `renderReport`). */
export function ReportDocument({
  meta,
  view,
  toolbar,
  above,
}: {
  meta: ReportMeta;
  view: ReportView;
  /** Buttons left to right: `back` first, then Save (optional), Export CSV and Print. */
  toolbar: {
    back?: { label: string; onClick: () => void };
    save?: ReactNode;
    onCsv: () => void;
    /** Server files (B5.6b): the status line comes before Export CSV, the Download menu after it. */
    files?: { status: ReactNode; menu: ReactNode };
  };
  above?: ReactNode;
}) {
  const title = `${meta.title} Report`;
  return (
    <div className="rep-gen">
      {above}
      <div className="rep-toolbar rep-noprint">
        {toolbar.back && (
          <button type="button" className="btn-ghost" onClick={toolbar.back.onClick}>
            {toolbar.back.label}
          </button>
        )}
        <span className="rep-spacer" />
        {toolbar.save}
        {toolbar.files?.status}
        <button type="button" className="btn-ghost" onClick={toolbar.onCsv}>
          Export CSV
        </button>
        {toolbar.files?.menu}
        <button type="button" className="rep-primary" onClick={() => window.print()}>
          Print
        </button>
      </div>
      <article className="rep-doc" aria-label={title}>
        <div className="rep-dochead">
          <div className="rep-brand">
            <img src={logo} alt="" width={34} height={34} />
            <span>Q-Tech EMS</span>
          </div>
          <div className="rep-docmeta">
            <div>{meta.siteName}</div>
            <div>{meta.generatedText}</div>
          </div>
        </div>
        <div className="rep-docbody">
          <div className="rep-titlerow">
            <h1 className="rep-h1">{title}</h1>
            {meta.preview && <PreviewBadge>Preview</PreviewBadge>}
          </div>
          <dl className="rep-params">
            {(
              [
                ['Sources', meta.sourcesText],
                ['Period', meta.periodText],
                ['Rollup', meta.rollupText],
              ] as const
            ).map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
                {/* printed only: on screen the same line is the footnote under the last block */}
                {k === 'Period' && meta.periodNote && (
                  <dd className="rep-pnote">{meta.periodNote}</dd>
                )}
              </div>
            ))}
          </dl>
          <div className="rep-kpis">
            {view.kpis.map((k) => (
              <div className="rep-kpi" key={k.l}>
                <div className="rep-kl">{k.l}</div>
                <div className="rep-kv">
                  <span>{k.v}</span> <small>{k.u}</small>
                </div>
                <div className="rep-kn">{k.n || '\u00a0'}</div>
              </div>
            ))}
          </div>
          <div className="rep-chart">
            <Chart
              chart={view.chart}
              label={`${title} chart`}
              manySeries={view.columnsPerTable !== undefined}
            />
          </div>
          {splitColumns(view.headers, view.rows, view.columnsPerTable).map((t, i, all) => {
            const part = all.length > 1 ? ` ${i + 1} of ${all.length}` : '';
            return (
              <div
                key={i}
                className={`rep-tblwrap${view.columnsPerTable ? ' rep-bysource' : ''}`}
                tabIndex={0}
                role="group"
                aria-label={`${meta.title} table${part}, scrollable`}
              >
                <Table
                  headers={t.headers}
                  rows={t.rows}
                  totalRow={view.totalRow}
                  shareCol={view.shareCol}
                  label={`${meta.title} table${part}`}
                />
              </div>
            );
          })}
          {[...(view.sub ? [view.sub] : []), ...(view.moreSubs ?? [])].map((sub) => (
            <Fragment key={sub.title}>
              <h3 className="rep-h3">{sub.title}</h3>
              <div
                className="rep-tblwrap"
                tabIndex={0}
                role="group"
                aria-label={`${sub.title}, scrollable`}
              >
                <Table headers={sub.headers} rows={sub.rows} label={sub.title} />
              </div>
            </Fragment>
          ))}
          {view.notes.length > 0 && (
            <>
              <h3 className="rep-h3">Data quality notes</h3>
              <ul className="rep-notes">
                {view.notes.map((n) => (
                  <li key={n}>{n}</li>
                ))}
              </ul>
            </>
          )}
          {meta.periodNote && <p className="rep-footnote rep-noprint">{meta.periodNote}</p>}
        </div>
        <div className="rep-docfoot">
          <span>Generated by Q-Tech EMS</span>
          <span>{meta.sample ? 'Preview: sample data' : 'Times in Pakistan Time (PKT)'}</span>
        </div>
      </article>
    </div>
  );
}
