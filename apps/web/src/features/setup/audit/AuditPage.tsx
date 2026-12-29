import { Fragment, useMemo, useState, type FormEvent } from 'react';
import { AUDIT_ACTION_GROUPS, AUDIT_ACTION_LABELS, type AuditAction } from '@qtech-ems/contracts';
import { usePeriodCut, useTodayLabel } from '@/shared/api/queries';
import {
  AUDIT_PRESETS,
  EMPTY_AUDIT_FILTERS,
  auditRangeError,
  buildAuditQuery,
  type AuditFilters,
  type AuditPresetId,
} from './auditQuery';
import { settingsChanges } from './settingsChanges';
import { tariffChanges } from './tariffChanges';
import { downloadAuditCsv, useAudit } from './useAudit';
// the card (`.gadget`): without it a page opened directly has no white background
import '@/design';
import '@/design/gadget';
import '../v2/setupV2.css';
import './audit.css';

const PKT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Karachi',
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

/** `04 Dec 2026, 21:16:19` in Pakistan time. */
export const formatAuditTime = (iso: string): string => PKT.format(new Date(iso)).replace(',', '');

export const auditActionLabel = (a: string): string =>
  (AUDIT_ACTION_LABELS as Record<string, string>)[a] ?? a;

const detailText = (d: unknown): string =>
  d === null || d === undefined ? '' : typeof d === 'string' ? d : JSON.stringify(d, null, 2);

/** A settings or tariff change in words, else null. */
const inWords = (d: unknown): string | null => settingsChanges(d) ?? tariffChanges(d);

/** What the opened row shows: a change in words, everything else as stored. */
const shownText = (d: unknown): string => inWords(d) ?? detailText(d);

/** Setup > Audit: filters, table, Load more and CSV export of the audit log (administrators). */
export function AuditPage() {
  const [draft, setDraft] = useState<AuditFilters>(EMPTY_AUDIT_FILTERS);
  const [applied, setApplied] = useState<AuditFilters>(EMPTY_AUDIT_FILTERS);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  // The period is resolved when the filters are applied, so a page stays stable while paging.
  const [appliedAt, setAppliedAt] = useState(() => Date.now());
  const cut = usePeriodCut();
  const todayText = useTodayLabel();
  const params = useMemo(() => buildAuditQuery(applied, appliedAt, cut), [applied, appliedAt, cut]);
  const q = useAudit(params);

  const set = <K extends keyof AuditFilters>(k: K, v: AuditFilters[K]) =>
    setDraft((d) => ({ ...d, [k]: v }));
  const apply = (e?: FormEvent) => {
    e?.preventDefault();
    if (auditRangeError(draft)) return;
    setApplied(draft);
    setAppliedAt(Date.now());
    setOpen(new Set());
  };
  const reset = () => {
    setDraft(EMPTY_AUDIT_FILTERS);
    setApplied(EMPTY_AUDIT_FILTERS);
    setAppliedAt(Date.now());
    setOpen(new Set());
  };

  const needle = applied.text.trim().toLowerCase();
  const loaded = q.data?.pages.flatMap((p) => p.events) ?? [];
  const loadedCount = loaded.length;
  const rows = loaded.filter(
    (e) =>
      !needle ||
      [
        auditActionLabel(e.action),
        e.action,
        e.actorName,
        e.targetType,
        e.targetId,
        e.ip,
        detailText(e.detail),
        inWords(e.detail),
      ]
        .join(' ')
        .toLowerCase()
        .includes(needle),
  );
  const rangeError = auditRangeError(draft);
  const group = AUDIT_ACTION_GROUPS.find((g) => g.id === draft.group);

  const toggle = (id: string) =>
    setOpen((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const doExport = async () => {
    setExporting(true);
    setExportError(null);
    try {
      await downloadAuditCsv(params, `audit-log-${new Date().toISOString().slice(0, 10)}.csv`);
    } catch (err) {
      setExportError(err instanceof Error ? err.message : 'Export failed');
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="rep-view">
      <div className="rep-page">
        <div className="rep-card rep-card-wide">
          <div className="gadget">
            <div className="g-head">
              <div className="g-titles">
                <div className="g-titlerow">
                  <h1 className="g-title">Audit log</h1>
                </div>
                <div className="g-sub">
                  Who changed what, newest first. Times are Pakistan Time (PKT).
                </div>
              </div>
              <div className="g-tools">
                <span className="aud-hint">
                  Export uses the filters above; text search is not applied.
                </span>
                <button
                  type="button"
                  className="btn-ghost"
                  onClick={() => void doExport()}
                  disabled={exporting}
                >
                  {exporting ? 'Exporting...' : 'Export CSV'}
                </button>
              </div>
            </div>
            <div className="g-body">
              <form className="aud-filters" onSubmit={apply} aria-label="Audit filters">
                <label className="rep-lbl">
                  Period
                  <select
                    className="rep-input"
                    value={draft.preset}
                    onChange={(e) => set('preset', e.target.value as AuditPresetId)}
                  >
                    {AUDIT_PRESETS.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.id === 'today' ? todayText : p.label}
                      </option>
                    ))}
                  </select>
                </label>
                {draft.preset === 'custom' && (
                  <>
                    <label className="rep-lbl">
                      From (PKT)
                      <input
                        className="rep-input"
                        type="date"
                        value={draft.fromDate}
                        onChange={(e) => set('fromDate', e.target.value)}
                      />
                    </label>
                    <label className="rep-lbl">
                      To (PKT, inclusive)
                      <input
                        className="rep-input"
                        type="date"
                        value={draft.toDate}
                        onChange={(e) => set('toDate', e.target.value)}
                      />
                    </label>
                  </>
                )}
                <label className="rep-lbl">
                  Action group
                  <select
                    className="rep-input"
                    value={draft.group}
                    onChange={(e) => setDraft((d) => ({ ...d, group: e.target.value, action: '' }))}
                  >
                    <option value="">All actions</option>
                    {AUDIT_ACTION_GROUPS.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="rep-lbl">
                  Action
                  <select
                    className="rep-input"
                    value={draft.action}
                    disabled={!group}
                    onChange={(e) => set('action', e.target.value)}
                  >
                    <option value="">{group ? 'Whole group' : 'Pick a group first'}</option>
                    {group?.actions.map((a: AuditAction) => (
                      <option key={a} value={a}>
                        {AUDIT_ACTION_LABELS[a]}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="rep-lbl">
                  Actor
                  <input
                    className="rep-input"
                    value={draft.actor}
                    onChange={(e) => set('actor', e.target.value)}
                    placeholder="User name"
                  />
                </label>
                <label className="rep-lbl">
                  Target type
                  <input
                    className="rep-input"
                    value={draft.targetType}
                    onChange={(e) => set('targetType', e.target.value)}
                    placeholder="e.g. user"
                  />
                </label>
                <label className="rep-lbl">
                  Target id
                  <input
                    className="rep-input"
                    value={draft.targetId}
                    onChange={(e) => set('targetId', e.target.value)}
                  />
                </label>
                <label className="rep-lbl">
                  Search loaded rows
                  <input
                    className="rep-input"
                    value={draft.text}
                    onChange={(e) => set('text', e.target.value)}
                    placeholder="Any text"
                  />
                </label>
                <div className="aud-btns">
                  <button type="submit" className="rep-primary">
                    Apply
                  </button>
                  <button type="button" className="btn-ghost" onClick={reset}>
                    Reset
                  </button>
                </div>
              </form>
              {rangeError && (
                <p role="alert" className="aud-err">
                  {rangeError}
                </p>
              )}
              {exportError && (
                <p role="alert" className="aud-err">
                  {exportError}
                </p>
              )}
              {q.isError ? (
                <p role="alert" className="aud-err">
                  Could not load the audit log. {q.error instanceof Error ? q.error.message : ''}
                </p>
              ) : q.isLoading ? (
                <p className="rep-empty" role="status">
                  Loading the audit log...
                </p>
              ) : rows.length === 0 ? (
                <p className="rep-empty">
                  {loadedCount > 0 && q.hasNextPage
                    ? 'No loaded events match. Load more to search further.'
                    : 'No events match these filters.'}
                </p>
              ) : (
                <div className="rep-tblwrap">
                  <table className="rep-tbl aud-tbl">
                    <thead>
                      <tr>
                        <th>Time (PKT)</th>
                        <th>Actor</th>
                        <th>Action</th>
                        <th>Target</th>
                        <th>IP</th>
                        <th>
                          <span className="aud-sr">Detail</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((e) => {
                        const has = detailText(e.detail) !== '';
                        const isOpen = open.has(e.id);
                        return (
                          <Fragment key={e.id}>
                            <tr>
                              <td className="aud-time">{formatAuditTime(e.time)}</td>
                              <td>{e.actorName ?? <span className="aud-dim">System</span>}</td>
                              <td>{auditActionLabel(e.action)}</td>
                              <td>
                                {e.targetType
                                  ? `${e.targetType}${e.targetId ? ` ${e.targetId}` : ''}`
                                  : '—'}
                              </td>
                              <td>{e.ip ?? '—'}</td>
                              <td>
                                {has && (
                                  <button
                                    type="button"
                                    className="btn-ghost set-mini"
                                    aria-expanded={isOpen}
                                    aria-label={`${isOpen ? 'Hide' : 'Show'} detail of event ${e.id}`}
                                    onClick={() => toggle(e.id)}
                                  >
                                    {isOpen ? 'Hide' : 'Detail'}
                                  </button>
                                )}
                              </td>
                            </tr>
                            {isOpen && (
                              <tr className="aud-detail">
                                <td colSpan={6}>
                                  <pre>{shownText(e.detail)}</pre>
                                </td>
                              </tr>
                            )}
                          </Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              <div className="aud-foot">
                <span className="rep-hint">
                  {needle
                    ? `${rows.length} of ${loadedCount} loaded events shown`
                    : `${rows.length} events shown`}
                </span>
                {q.hasNextPage && (
                  <button
                    type="button"
                    className="btn-ghost"
                    disabled={q.isFetchingNextPage}
                    onClick={() => void q.fetchNextPage()}
                  >
                    {q.isFetchingNextPage ? 'Loading...' : 'Load more'}
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
