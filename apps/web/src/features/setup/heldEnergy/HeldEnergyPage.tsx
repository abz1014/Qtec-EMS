import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { siteMidnight, type HeldEnergy } from '@qtech-ems/contracts';
import { useAuth } from '@/app/auth';
import '@/design';
import '@/design/gadget';
import { errorText } from '@/features/account/errors';
import { api } from '@/shared/api/client';
import {
  LIST_PAGE,
  useReviewLog,
  useWaitingPage,
  type HeldFilter,
} from '@/shared/energyReview/queries';
import {
  allowedText,
  decisionText,
  durationText,
  jumpText,
  limitSourceText,
  OUTSIDE_LINE,
  outsidePlace,
  totalsText,
  waitingSince,
  whenText,
} from '@/shared/energyReview/text';
import { useActiveSite } from '@/shared/site';
import { HeldDetail } from './HeldDetail';
import '../v2/setupV2.css';
import './heldEnergy.css';

type Tab = 'waiting' | 'reviewed';
const DAY = 86_400_000;

const meterName = (h: HeldEnergy) =>
  `${h.deviceName}${h.retiredAt || !h.deviceEnabled ? ' (retired)' : ''}`;

/** A date input's day at site midnight (ms), or null while it is not a whole date. */
function dayStart(value: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  return m ? siteMidnight(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}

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

function Pager({
  page,
  pages,
  onPage,
}: {
  page: number;
  pages: number;
  onPage: (p: number) => void;
}) {
  if (pages <= 1) return null;
  return (
    <div className="hr-pager">
      <button
        type="button"
        className="btn-ghost"
        disabled={page <= 1}
        onClick={() => onPage(page - 1)}
      >
        Previous page
      </button>
      <span className="rep-hint">
        Page {page} of {pages}
      </span>
      <button
        type="button"
        className="btn-ghost"
        disabled={page >= pages}
        onClick={() => onPage(page + 1)}
      >
        Next page
      </button>
    </div>
  );
}

interface ListProps {
  filter: HeldFilter;
  filtered: boolean;
  page: number;
  onPage: (p: number) => void;
  onOpen: (id: string) => void;
  /** Names of the meters on screen, for the meter filter. */
  onMeters: (rows: HeldEnergy[]) => void;
}

const state = (node: ReactNode) => <div className="rep-empty">{node}</div>;

function Waiting({ filter, filtered, page, onPage, onOpen, onMeters }: ListProps) {
  const q = useWaitingPage(filter, page);
  const rows = q.data?.items;
  useEffect(() => {
    if (rows?.length) onMeters(rows);
  }, [rows, onMeters]);
  if (q.isError && !q.data?.total)
    return (
      <p role="alert" className="hr-err">
        Could not load the held readings. {errorText(q.error)}
      </p>
    );
  if (!q.data) return state(<p role="status">Loading the held readings...</p>);
  if (q.data.total === 0)
    return state(
      filtered ? 'No waiting readings match these filters.' : 'No readings are waiting for review.',
    );
  const pages = Math.ceil(q.data.total / LIST_PAGE);
  const now = Date.now();
  return (
    <>
      <div className="rep-tblwrap">
        <table className="rep-tbl hr-tbl" aria-label="Readings waiting for review, oldest first">
          <thead>
            <tr>
              <th>Meter</th>
              <th>Time (PKT)</th>
              <th className="num">Jump</th>
              <th>Most possible</th>
              <th>Waiting</th>
              <th>
                <span className="sr-only">Action</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {q.data.items.map((h) => (
              <tr key={h.id}>
                <td data-label="Meter" className="hr-meter">
                  {meterName(h)}
                  {outsidePlace(h) && <span className="hr-sub">{OUTSIDE_LINE}</span>}
                </td>
                <td data-label="Time (PKT)">{whenText(h.current.time)}</td>
                <td data-label="Jump" className="num">
                  {jumpText(h)}
                </td>
                <td data-label="Most possible">
                  {allowedText(h)}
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
      <Pager page={q.data.page} pages={pages} onPage={onPage} />
    </>
  );
}

function Reviewed({ filter, filtered, page, onPage, onOpen }: Omit<ListProps, 'onMeters'>) {
  const q = useReviewLog(filter, page);
  if (q.isError && !q.data?.total)
    return (
      <p role="alert" className="hr-err">
        Could not load the decisions. {errorText(q.error)}
      </p>
    );
  if (!q.data) return state(<p role="status">Loading the decisions...</p>);
  if (q.data.total === 0)
    return state(filtered ? 'No decisions match these filters.' : 'No decisions yet.');
  return (
    <>
      <div className="rep-tblwrap">
        <table className="rep-tbl hr-tbl" aria-label="Decided readings, newest decision first">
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
              // the item id can repeat in this list; the review id cannot
              <tr key={h.review!.id}>
                <td data-label="Decided (PKT)">{whenText(h.review!.reviewedAt)}</td>
                <td data-label="Who">{h.review!.reviewedBy}</td>
                <td data-label="Meter and jump" className="hr-meter">
                  {meterName(h)}
                  {outsidePlace(h) && <span className="hr-sub">{OUTSIDE_LINE}</span>}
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
      <Pager page={page} pages={Math.ceil(q.data.total / q.data.pageSize)} onPage={onPage} />
    </>
  );
}

/**
 * Setup > Held readings (C-1): the counter jumps held out of every total, and the decisions on them. The address
 * carries the tab, the filters and the open reading (`?id=`), so a link to it stays good.
 */
export function HeldEnergyPage() {
  const { can } = useAuth();
  const { sites } = useActiveSite();
  const devices = useQuery({ queryKey: ['devices'], queryFn: ({ signal }) => api.devices(signal) });
  const [params, setParams] = useSearchParams();
  const id = params.get('id');
  const tab: Tab = params.get('tab') === 'reviewed' ? 'reviewed' : 'waiting';
  const siteId = params.get('site') ?? '';
  const deviceId = params.get('device') ?? '';
  const fromDay = params.get('from') ?? '';
  const toDay = params.get('to') ?? '';
  const page = Math.max(1, Number(params.get('page')) || 1);
  const heading = useRef<HTMLHeadingElement>(null);
  const opened = useRef<string | null>(null);
  const [seen, setSeen] = useState<Record<string, { name: string; atPlace: boolean }>>({});

  const set = (next: Record<string, string>, replace = false) =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p);
        for (const [k, v] of Object.entries(next)) {
          if (v) n.set(k, v);
          else n.delete(k);
        }
        return n;
      },
      { replace },
    );

  const from = dayStart(fromDay);
  const to = dayStart(toDay);
  const rangeError =
    from !== null && to !== null && to < from
      ? 'The end date must not be before the start date.'
      : null;
  const filter: HeldFilter = {
    ...(siteId ? { siteId } : {}),
    ...(deviceId ? { deviceId } : {}),
    ...(from !== null && !rangeError ? { from: new Date(from).toISOString() } : {}),
    // the end date is included
    ...(to !== null && !rangeError ? { to: new Date(to + DAY).toISOString() } : {}),
  };
  const filtered = Object.keys(filter).length > 0;

  // meter names for the filter: the devices, and the meters seen in the list (a retired one may be gone there)
  // an old meter of a place has rows of its time there (named with the place) and others: the first kind names it
  const addMeters = useCallback((rows: HeldEnergy[]) => {
    setSeen((s) => {
      const next = { ...s };
      for (const h of rows) {
        const atPlace = !!h.place?.deviceId && !!h.place.until;
        if (atPlace || !next[h.deviceId]?.atPlace)
          next[h.deviceId] = { name: meterName(h), atPlace };
      }
      return next;
    });
  }, []);
  const meters = {
    ...Object.fromEntries((devices.data ?? []).map((d) => [d.id, d.name])),
    ...Object.fromEntries(Object.entries(seen).map(([key, m]) => [key, m.name])),
  };
  if (deviceId && !meters[deviceId]) meters[deviceId] = deviceId;

  // keyboard: opening a reading moves to the heading, going back returns to the button that opened it
  useEffect(() => {
    if (id) {
      opened.current = id;
      heading.current?.focus();
    } else if (opened.current !== null) {
      const button = document.getElementById(`held-open-${opened.current}`);
      (button ?? heading.current)?.focus();
      opened.current = null;
    }
  }, [id]);

  const list: ListProps = {
    filter,
    filtered,
    page,
    onPage: (p) => set({ page: p === 1 ? '' : String(p) }),
    onOpen: (next) => set({ id: next }),
    onMeters: addMeters,
  };
  const changeFilter = (next: Record<string, string>) => set({ ...next, page: '' }, true);
  const dates = tab === 'waiting' ? 'Reading' : 'Decided';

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
                <HeldDetail
                  key={id}
                  id={id}
                  onBack={(decided) => {
                    // the row's button is gone: the heading takes the focus
                    if (decided) opened.current = '';
                    set({ id: '' });
                  }}
                  onOpen={(next) => set({ id: next })}
                />
              ) : (
                <>
                  <div className="hr-tabs" role="group" aria-label="Show">
                    {(['waiting', 'reviewed'] as const).map((t) => (
                      <button
                        key={t}
                        type="button"
                        aria-pressed={tab === t}
                        onClick={() => set({ tab: t === 'waiting' ? '' : t, page: '' })}
                      >
                        {t === 'waiting' ? 'Waiting' : 'Decided'}
                      </button>
                    ))}
                  </div>
                  <div className="hr-filters" role="group" aria-label="Filters">
                    <label className="rep-lbl">
                      Site
                      <select
                        className="rep-input"
                        value={siteId}
                        onChange={(e) => changeFilter({ site: e.target.value })}
                      >
                        <option value="">All sites</option>
                        {sites.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="rep-lbl">
                      Meter
                      <select
                        className="rep-input"
                        value={deviceId}
                        onChange={(e) => changeFilter({ device: e.target.value })}
                      >
                        <option value="">All meters</option>
                        {Object.entries(meters)
                          .sort((a, b) => a[1].localeCompare(b[1]))
                          .map(([value, name]) => (
                            <option key={value} value={value}>
                              {name}
                            </option>
                          ))}
                      </select>
                    </label>
                    <label className="rep-lbl">
                      {dates} from
                      <input
                        type="date"
                        className="rep-input"
                        value={fromDay}
                        onChange={(e) => changeFilter({ from: e.target.value })}
                      />
                    </label>
                    <label className="rep-lbl">
                      {dates} to
                      <input
                        type="date"
                        className="rep-input"
                        value={toDay}
                        onChange={(e) => changeFilter({ to: e.target.value })}
                      />
                    </label>
                  </div>
                  {rangeError && (
                    <p role="alert" className="hr-err">
                      {rangeError}
                    </p>
                  )}
                  {!can('energy.review') && (
                    <p className="rep-hint">Only engineers and administrators can decide.</p>
                  )}
                  {tab === 'waiting' ? <Waiting {...list} /> : <Reviewed {...list} />}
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
