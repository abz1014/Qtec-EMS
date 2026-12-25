import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import type { HeldEnergy } from '@qtech-ems/contracts';
import { useAuth } from '@/app/auth';
import '@/design/gadget';
import { errorText } from '@/features/account/errors';
import { useOpenHeld, useReviewLog } from '@/shared/energyReview/queries';
import {
  decisionText,
  durationText,
  allowedText,
  jumpText,
  limitSourceText,
  totalsText,
  waitingSince,
  whenText,
} from '@/shared/energyReview/text';
import { useActiveSite } from '@/shared/site';
import { HeldDetail } from './HeldDetail';
import '../v2/setupV2.css';
import './heldEnergy.css';

type Tab = 'waiting' | 'log';

const meterName = (h: HeldEnergy) =>
  `${h.deviceName}${h.retiredAt || !h.deviceEnabled ? ' (retired)' : ''}`;

function OpenButton({ h, onOpen }: { h: HeldEnergy; onOpen: (id: string) => void }) {
  const { can } = useAuth();
  const verb = h.status === 'open' && can('energy.review') ? 'Review' : 'View';
  return (
    <button
      type="button"
      id={`held-open-${h.id}`}
      className="btn-ghost"
      aria-label={`${verb} ${h.deviceName}, ${whenText(h.current.time)}`}
      onClick={() => onOpen(h.id)}
    >
      {verb}
    </button>
  );
}

function Waiting({ siteId, onOpen }: { siteId: string; onOpen: (id: string) => void }) {
  const q = useOpenHeld({ siteId }, !!siteId);
  if (q.isError)
    return (
      <p role="alert" className="hr-err">
        Could not load the held readings. {errorText(q.error)}
      </p>
    );
  if (!q.data)
    return (
      <p className="rep-empty" role="status">
        Loading the held readings...
      </p>
    );
  if (q.data.length === 0) return <p className="rep-empty">No readings are waiting for review.</p>;
  const rows = [...q.data].sort(
    (a, b) => Date.parse(waitingSince(a)) - Date.parse(waitingSince(b)),
  );
  const now = Date.now();
  return (
    <div className="rep-tblwrap">
      <table className="rep-tbl hr-tbl" aria-label="Readings waiting for review, oldest first">
        <thead>
          <tr>
            <th>Meter</th>
            <th>Time (PKT)</th>
            <th className="num">Jump</th>
            <th>Limit it broke</th>
            <th>Waiting</th>
            <th>
              <span className="sr-only">Action</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((h) => (
            <tr key={h.id}>
              <td data-label="Meter">{meterName(h)}</td>
              <td data-label="Time (PKT)">{whenText(h.current.time)}</td>
              <td data-label="Jump" className="num">
                {jumpText(h)}
              </td>
              <td data-label="Limit it broke">
                At most {allowedText(h)}
                <span className="hr-sub">{limitSourceText(h)}</span>
              </td>
              <td data-label="Waiting">{durationText(now - Date.parse(waitingSince(h)))}</td>
              <td className="hr-act">
                <OpenButton h={h} onOpen={onOpen} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Log({ siteId, onOpen }: { siteId: string; onOpen: (id: string) => void }) {
  const [page, setPage] = useState(1);
  useEffect(() => setPage(1), [siteId]);
  const q = useReviewLog(siteId || undefined, page);
  if (q.isError)
    return (
      <p role="alert" className="hr-err">
        Could not load the decisions. {errorText(q.error)}
      </p>
    );
  if (!q.data)
    return (
      <p className="rep-empty" role="status">
        Loading the decisions...
      </p>
    );
  if (q.data.total === 0) return <p className="rep-empty">No decisions yet.</p>;
  const pages = Math.ceil(q.data.total / q.data.pageSize);
  return (
    <>
      <div className="rep-tblwrap">
        <table className="rep-tbl hr-tbl" aria-label="Log of decisions, newest first">
          <thead>
            <tr>
              <th>Decided (PKT)</th>
              <th>Who</th>
              <th>Meter and jump</th>
              <th>Decision</th>
              <th>Why</th>
              <th>
                <span className="sr-only">Action</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {q.data.items.map((h) => (
              <tr key={h.review!.id}>
                <td data-label="Decided (PKT)">{whenText(h.review!.reviewedAt)}</td>
                <td data-label="Who">{h.review!.reviewedBy}</td>
                <td data-label="Meter and jump">
                  {meterName(h)}
                  <span className="hr-sub">
                    {jumpText(h)} at {whenText(h.current.time)}
                  </span>
                </td>
                <td data-label="Decision">
                  {decisionText(h)}
                  <span className="hr-sub">{totalsText(h)}</span>
                </td>
                <td data-label="Why" className="hr-note-cell">
                  {h.review!.note}
                </td>
                <td className="hr-act">
                  <OpenButton h={h} onOpen={onOpen} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {pages > 1 && (
        <div className="hr-pager">
          <button
            type="button"
            className="btn-ghost"
            disabled={page <= 1}
            onClick={() => setPage(page - 1)}
          >
            Newer
          </button>
          <span className="rep-hint">
            Page {page} of {pages}
          </span>
          <button
            type="button"
            className="btn-ghost"
            disabled={page >= pages}
            onClick={() => setPage(page + 1)}
          >
            Older
          </button>
        </div>
      )}
    </>
  );
}

/** Setup > Held readings (C-1): the counter jumps held out of every total, and the decisions on them. */
export function HeldEnergyPage() {
  const { can } = useAuth();
  const { siteId } = useActiveSite();
  const [params, setParams] = useSearchParams();
  const id = params.get('id');
  const tab: Tab = params.get('tab') === 'log' ? 'log' : 'waiting';
  const heading = useRef<HTMLHeadingElement>(null);
  const opened = useRef<string | null>(null);

  const go = (next: { tab: Tab; id?: string }) =>
    setParams((p) => {
      const n = new URLSearchParams(p);
      if (next.tab === 'log') n.set('tab', 'log');
      else n.delete('tab');
      if (next.id) n.set('id', next.id);
      else n.delete('id');
      return n;
    });
  const open = (next: string) => go({ tab, id: next });

  // keyboard: opening a reading moves to the heading, going back returns to the button that opened it
  useEffect(() => {
    if (id) {
      opened.current = id;
      heading.current?.focus();
    } else if (opened.current) {
      const button = document.getElementById(`held-open-${opened.current}`);
      (button ?? heading.current)?.focus();
      opened.current = null;
    }
  }, [id]);

  return (
    <div className="rep-view">
      <div className="rep-page">
        <div className="rep-card rep-card-wide">
          <div className="gadget">
            <div className="g-head">
              <div className="g-titles">
                <div className="g-titlerow">
                  <h1 className="g-title" ref={heading} tabIndex={-1}>
                    Held energy readings
                  </h1>
                </div>
                <div className="g-sub">
                  A counter that jumps by more than the meter could have used is held and not
                  counted until an engineer or administrator decides.
                </div>
              </div>
            </div>
            <div className="g-body">
              {id ? (
                <HeldDetail key={id} id={id} onBack={() => go({ tab })} />
              ) : (
                <>
                  <div className="hr-tabs" role="group" aria-label="Show">
                    {(['waiting', 'log'] as const).map((t) => (
                      <button
                        key={t}
                        type="button"
                        aria-pressed={tab === t}
                        onClick={() => go({ tab: t })}
                      >
                        {t === 'waiting' ? 'Waiting for review' : 'Decisions'}
                      </button>
                    ))}
                  </div>
                  {!can('energy.review') && (
                    <p className="rep-hint">Engineers and administrators decide these readings.</p>
                  )}
                  {tab === 'waiting' ? (
                    <Waiting siteId={siteId ?? ''} onOpen={open} />
                  ) : (
                    <Log siteId={siteId ?? ''} onOpen={open} />
                  )}
                  <p className="rep-hint">
                    <Link to="/setup/hierarchy">Set Max kW for a meter in the hierarchy.</Link>
                  </p>
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
