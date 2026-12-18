import { useState, type ReactNode } from 'react';
import { Button, Dialog, EmptyState, Menu, Pill, Skeleton } from '@/design';
import { todayWithStart, usePeriodCutContext } from '@/design/gadget';
import type { PeriodPreset } from '@qtech-ems/contracts';
import { fmtSiteTime } from '@/shared/lib/time';
import { Link } from 'react-router-dom';
import type { EmptyAction, GadgetSize } from './types';
import './gadgets.css';

export type FrameState =
  | { state: 'loading' }
  | { state: 'error'; message: string; retry?: () => void }
  | { state: 'empty'; reason: string; title?: string; action?: EmptyAction }
  | { state: 'ready' };

/** Periods a card can switch between, in the order the dropdown lists them. */
export const CARD_PERIODS: ReadonlyArray<{ value: PeriodPreset; label: string }> = [
  { value: 'today_over_yesterday', label: 'Today over yesterday' },
  { value: 'today', label: 'Today' },
  { value: 'yesterday', label: 'Yesterday' },
  { value: 'last_24h', label: 'Last 24 h' },
  { value: 'last_7d', label: 'Last 7 d' },
  { value: 'week_over_week', label: 'This week over last week' },
  { value: 'this_week', label: 'This week' },
  { value: 'this_month', label: 'This month' },
  { value: 'last_30d', label: 'Last 30 d' },
];

export interface GadgetFrameProps {
  title: string;
  /** Unit shown beside the title, e.g. "kWh". */
  unit?: string | null;
  /** Period pill text, e.g. "Today over yesterday". */
  periodLabel: string;
  /** "27 Nov 00:00 – 3 Dec 11:17 PKT" */
  subtitle: string;
  /** Makes the period pill a dropdown. Without it the pill is a plain label (live gadgets). */
  period?: { value: PeriodPreset; onChange: (p: PeriodPreset) => void };
  /** Epoch ms of the last data refresh; shown as "Updated hh:mm:ss". */
  updatedAt?: number | null;
  status: FrameState;
  /** The gadget body; rendered again, larger, inside the maximize dialog. */
  children: (size: GadgetSize) => ReactNode;
  /** Called by "Export CSV"; the item is disabled while there is nothing to export. */
  onExportCsv?: () => void;
  /** Opens the gadget's detail view. Without it, Maximize shows the body larger in a plain dialog. */
  onMaximize?: () => void;
}

/** Gadgets are edited from the dashboard's own Edit button, not from the gadget menu. */
export const EDIT_DISABLED_REASON = 'Use Edit at the top of the dashboard to change gadgets';

function Body({ status, children }: { status: FrameState; children: ReactNode }) {
  if (status.state === 'loading')
    return (
      <div className="gx-state" role="status" aria-busy="true" aria-label="Loading">
        <Skeleton height={14} width="40%" />
        <Skeleton height={90} />
      </div>
    );
  if (status.state === 'error')
    return (
      <div className="gx-state" role="alert">
        <EmptyState
          title="Could not load this gadget"
          description={status.message}
          action={
            status.retry && (
              <Button size="sm" onClick={status.retry}>
                Try again
              </Button>
            )
          }
        />
      </div>
    );
  if (status.state === 'empty')
    return (
      <div className="gx-state">
        <EmptyState
          title={status.title ?? 'No data'}
          description={status.reason}
          action={status.action && <Link to={status.action.to}>{status.action.label}</Link>}
        />
      </div>
    );
  return <>{children}</>;
}

/** Gadget chrome: title with unit, period pill and subtitle, maximize, and the menu. */
export function GadgetFrame({
  title,
  unit,
  periodLabel,
  subtitle,
  period,
  updatedAt,
  status,
  children,
  onExportCsv,
  onMaximize,
}: GadgetFrameProps) {
  const [maximized, setMaximized] = useState(false);
  const todayText = todayWithStart(usePeriodCutContext());
  const ready = status.state === 'ready';
  const maximize = () => (onMaximize ? onMaximize() : setMaximized(true));

  return (
    <article className="gx" aria-label={title}>
      <header className="gx-h">
        <h2 className="gx-t">
          {title}
          {unit && <span className="gx-u">{unit}</span>}
        </h2>
        <div className="gx-hc">
          <button
            type="button"
            className="q-btn ghost sm"
            aria-label={`Maximize ${title}`}
            onClick={maximize}
          >
            <span aria-hidden="true">⤢</span>
          </button>
          <Menu
            icon="⋯"
            alignEnd
            label={`${title} actions`}
            items={[
              { id: 'maximize', label: 'Maximize', onSelect: maximize },
              {
                id: 'csv',
                label: 'Export CSV',
                onSelect: () => onExportCsv?.(),
                disabledReason: ready && onExportCsv ? undefined : 'No data to export',
              },
              {
                id: 'edit',
                label: 'Edit',
                onSelect: () => {},
                disabledReason: EDIT_DISABLED_REASON,
              },
            ]}
          />
        </div>
        <div className="gx-pr">
          {period ? (
            <select
              className="gx-pill gx-pill-sel"
              aria-label={`Period for ${title}`}
              value={period.value}
              onChange={(e) => period.onChange(e.target.value as PeriodPreset)}
            >
              {CARD_PERIODS.some((p) => p.value === period.value) ? null : (
                <option value={period.value}>{periodLabel}</option>
              )}
              {CARD_PERIODS.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.value === 'today' ? (todayText ?? p.label) : p.label}
                </option>
              ))}
            </select>
          ) : (
            <Pill className="gx-pill" title={periodLabel}>
              {periodLabel}
            </Pill>
          )}
        </div>
      </header>
      <p className="gx-s">{subtitle}</p>
      <div className="gx-b">
        <Body status={status}>{children('normal')}</Body>
      </div>
      {updatedAt != null && ready && (
        <p className="gx-upd">Updated {fmtSiteTime(updatedAt, true)}</p>
      )}
      <Dialog open={maximized} title={title} onClose={() => setMaximized(false)}>
        <div className="gx-max">
          <div className="gx-max-bar">
            <span className="gx-s">{subtitle}</span>
            <Button size="sm" onClick={() => setMaximized(false)}>
              Close
            </Button>
          </div>
          <Body status={status}>{children('large')}</Body>
        </div>
      </Dialog>
    </article>
  );
}
