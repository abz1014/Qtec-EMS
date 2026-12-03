import type { ReactNode } from 'react';
import { Download, Printer } from 'lucide-react';
import {
  REPORT_FLAG_GAP,
  REPORT_FLAG_PARTIAL,
  REPORT_FLAG_RESET,
  type EnergyUsageReportDoc,
} from '@qtech-ems/contracts';
import { Button } from '@/design';
import { fmtNumber } from '@/shared/lib/format';
import { ReportChart } from './ReportChart';
import {
  CARBON_UNIT,
  bucketLabelOf,
  carbonFactor,
  carbonOf,
  periodText,
  reportCsv,
  reportFileName,
  stamp,
} from './model';
import '../reports.css';

export function downloadText(name: string, text: string, type = 'text/csv;charset=utf-8') {
  const url = URL.createObjectURL(new Blob(['\ufeff', text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const MODE: Record<string, string> = {
  device: 'Meter',
  total: 'Total meter',
  sum: 'Sum of meters',
  empty: 'No meters',
  unknown: 'Not in hierarchy',
};

function flagWords(flags: number): string {
  return [
    flags & REPORT_FLAG_RESET ? 'Reset' : '',
    flags & REPORT_FLAG_GAP ? 'Gap' : '',
    flags & REPORT_FLAG_PARTIAL && !(flags & (REPORT_FLAG_RESET | REPORT_FLAG_GAP))
      ? 'Partial'
      : '',
  ]
    .filter(Boolean)
    .join(', ');
}

function qualityOf(s: EnergyUsageReportDoc['sources'][number]): string {
  const bits = [
    s.total === null ? 'No data' : '',
    s.resetBuckets ? `${s.resetBuckets} reset` : '',
    s.gapBuckets ? `${s.gapBuckets} gap` : '',
    s.partialBuckets - s.gapBuckets - s.resetBuckets > 0
      ? `${s.partialBuckets - s.gapBuckets - s.resetBuckets} partial`
      : '',
    s.missingBuckets ? `${s.missingBuckets} missing` : '',
  ].filter(Boolean);
  return bits.length ? bits.join(', ') : 'Complete';
}

/** One generated report: header, summary, chart, per-period table and quality notes. Prints on A4. */
export function ReportView({ doc, actions }: { doc: EnergyUsageReportDoc; actions?: ReactNode }) {
  const maxTotal = Math.max(0, ...doc.sources.map((s) => s.total ?? 0));
  const num = (v: number | null) => fmtNumber(v, 1);
  const factor = carbonFactor(doc);
  return (
    <article className="q-rpt" aria-label="Energy usage report">
      <div className="q-noprint q-rpt-actions">
        <Button variant="primary" onClick={() => downloadText(reportFileName(doc), reportCsv(doc))}>
          <Download size={15} aria-hidden="true" /> Download CSV
        </Button>
        <Button onClick={() => window.print()} title="Opens the print dialog; choose Save as PDF">
          <Printer size={15} aria-hidden="true" /> Print / save as PDF
        </Button>
        {actions}
      </div>

      <header className="q-rpt-head">
        <h2>Energy usage report</h2>
        <dl>
          <div>
            <dt>Site</dt>
            <dd>{doc.siteName}</dd>
          </div>
          <div>
            <dt>Period</dt>
            <dd>
              {doc.period.label}: {periodText(doc)}
            </dd>
          </div>
          <div>
            <dt>Rollup</dt>
            <dd>{doc.rollup === 'hour' ? 'Hourly' : doc.rollup === 'day' ? 'Daily' : 'Monthly'}</dd>
          </div>
          <div>
            <dt>Time zone</dt>
            <dd>{doc.tz} (PKT, UTC+5)</dd>
          </div>
          <div>
            <dt>Generated</dt>
            <dd>
              {stamp(doc.generatedAt)} by {doc.generatedBy}
            </dd>
          </div>
        </dl>
      </header>

      <section aria-labelledby="rpt-sum">
        <h3 id="rpt-sum">Summary by source</h3>
        <div className="q-rpt-scroll">
          <table className="q-rpt-table" aria-label="Summary by source">
            <thead>
              <tr>
                <th scope="col">Source</th>
                <th scope="col">Measured as</th>
                <th scope="col" className="r">
                  Energy ({doc.unit})
                </th>
                {factor && (
                  <th scope="col" className="r">
                    Carbon ({CARBON_UNIT})
                  </th>
                )}
                <th scope="col" className="bar">
                  <span className="sr-only">Relative size</span>
                </th>
                <th scope="col">Data</th>
              </tr>
            </thead>
            <tbody>
              {doc.sources.map((s) => (
                <tr key={s.id}>
                  <th scope="row">{s.label}</th>
                  <td>
                    {MODE[s.mode]}
                    {s.mode === 'sum' ? ` (${s.meterCount})` : ''}
                  </td>
                  <td className="r q-val">{num(s.total)}</td>
                  {factor && <td className="r q-val">{num(carbonOf(s.total, factor))}</td>}
                  <td className="bar" aria-hidden="true">
                    <span
                      style={{ width: `${maxTotal > 0 ? ((s.total ?? 0) / maxTotal) * 100 : 0}%` }}
                    />
                  </td>
                  <td>{qualityOf(s)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="q-rpt-muted">
          Each total comes from the energy service for the period. An incomer measures its feeders,
          so totals of overlapping sources are not added together.
          {factor &&
            ` Carbon is the energy total times the site emission factor of ${factor} ${CARBON_UNIT} per kWh.`}
        </p>
      </section>

      <section aria-labelledby="rpt-chart">
        <h3 id="rpt-chart">Energy per {doc.rollup}</h3>
        <ReportChart doc={doc} />
      </section>

      <section aria-labelledby="rpt-tbl">
        <h3 id="rpt-tbl">
          By {doc.rollup === 'hour' ? 'hour' : doc.rollup === 'day' ? 'day' : 'month'}
        </h3>
        <div
          className="q-rpt-scroll"
          tabIndex={0}
          role="group"
          aria-label="Energy by period, scrollable"
        >
          <table className="q-rpt-table q-rpt-period" aria-label="Energy by period">
            <thead>
              <tr>
                <th scope="col">Period</th>
                {doc.sources.map((s) => (
                  <th key={s.id} scope="col" className="r">
                    {s.label}
                  </th>
                ))}
                <th scope="col">Note</th>
              </tr>
            </thead>
            <tbody>
              {doc.buckets.map((b) => (
                <tr key={b.ts}>
                  <th scope="row">{bucketLabelOf(b.ts, doc.rollup)}</th>
                  {b.values.map((v, k) => (
                    <td key={doc.sources[k]!.id} className="r q-val">
                      {num(v)}
                    </td>
                  ))}
                  <td>{flagWords(b.flags)}</td>
                </tr>
              ))}
              {doc.buckets.length === 0 && (
                <tr>
                  <td colSpan={doc.sources.length + 2}>No readings in this period.</td>
                </tr>
              )}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row">Total ({doc.unit})</th>
                {doc.sources.map((s) => (
                  <td key={s.id} className="r q-val">
                    {num(s.total)}
                  </td>
                ))}
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
      </section>

      {doc.includeQuality && (
        <section aria-labelledby="rpt-q">
          <h3 id="rpt-q">Data quality notes</h3>
          {doc.notes.length === 0 ? (
            <p>All readings in this period are complete. Nothing to flag.</p>
          ) : (
            <ul className="q-rpt-notes">
              {doc.notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          )}
        </section>
      )}
    </article>
  );
}
