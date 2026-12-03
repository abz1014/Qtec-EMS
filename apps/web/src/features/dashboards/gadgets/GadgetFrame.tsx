import { useState, type ReactNode } from 'react';
import { Button, Dialog, EmptyState, Menu, Pill, Skeleton } from '@/design';
import type { GadgetSize } from './types';
import './gadgets.css';

export type FrameState =
  | { state: 'loading' }
  | { state: 'error'; message: string; retry?: () => void }
  | { state: 'empty'; reason: string }
  | { state: 'ready' };

export interface GadgetFrameProps {
  title: string;
  /** Unit shown beside the title, e.g. "kWh". */
  unit?: string | null;
  /** Period pill text, e.g. "Today over yesterday". */
  periodLabel: string;
  /** "Today 00:00-16:25 · Asia/Karachi" */
  subtitle: string;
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
        <EmptyState title="No data" description={status.reason} />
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
  status,
  children,
  onExportCsv,
  onMaximize,
}: GadgetFrameProps) {
  const [maximized, setMaximized] = useState(false);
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
        <Pill className="gx-pill" title={periodLabel}>
          {periodLabel}
        </Pill>
      </header>
      <p className="gx-s">{subtitle}</p>
      <div className="gx-b">
        <Body status={status}>{children('normal')}</Body>
      </div>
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
