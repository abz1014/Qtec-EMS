import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useHierarchy } from '@/shared/hierarchy';
import { useAuth } from '@/app/auth';
import { useAlarmCounts } from '@/shared/alarms';
import { PresetChart } from '@/design/charts/presets';
import { downloadCsv, toCsv } from '@/features/dashboards/gadgets/csv';
import { useNow } from '../useNow';
import { AckDialog } from './AckDialog';
import { AlarmDrawer } from './AlarmDrawer';
import { AlarmTable } from './AlarmTable';
import { AlarmToolbar } from './AlarmToolbar';
import { alarmsV2Api } from './api';
import type { AlarmPriorityV2, AlarmV2Dto } from './contract';
import { ShelveDialog } from './ShelveDialog';
import {
  flattenAlarms,
  useAckOne,
  useAlarmList,
  useBulkAck,
  useLiveIndicator,
  useShelveOne,
  useUnshelveOne,
  type ShelveOutcome,
} from './hooks';
import {
  CHIP_PRIORITIES,
  CSV_HEAD,
  DEFAULT_TOOLBAR,
  NO_ACK_REASON,
  NO_ACK_REASON_ID,
  NO_DEVICE,
  PRIORITY_LABEL,
  ackProblem,
  canShelveAlarm,
  alarmMessage,
  alarmOnDevice,
  failedText,
  csvRows,
  fmtShelveMinutes,
  dailyCounts,
  headerCounts,
  isAcked,
  isShelved,
  type AlarmsPageDef,
  type ToolbarState,
} from './model';
import type { RowsSink } from './EventsView';
import {
  SOURCE_NOT_FOUND,
  SOURCE_PARTLY_NOT_FOUND,
  SOURCE_UNCHECKED,
  deviceFilterOfSources,
  parseSourceParam,
  sourceParamOfSelection,
  sourceParamToSelection,
} from './sourceParam';
import { canSaveView } from './views/api';
import { SaveViewButton } from './views/SaveViewButton';
import { AlarmMessages } from './AlarmMessages';
import './alarmsV2.css';
import { lostAnswerText } from '@/shared/api/lostAnswer';
import { useOneAtATimeByKey } from '@/shared/lib/useOneAtATime';

const MAX_BULK = 500;

/** The priorities named by a `?priority=high,medium` query; unknown words are ignored. */
export function parsePriorityParam(v: string): AlarmPriorityV2[] {
  const want = new Set(v.split(',').map((x) => x.trim()));
  return CHIP_PRIORITIES.filter((p) => want.has(p));
}
/** By Priority reads at most this many pages of 100 (the API caps a list at 1000). */
const MAX_PAGES = 10;

/** Active, Unacknowledged, History and By Priority: toolbar, table, acknowledge and the detail drawer. */
export function AlarmListPage({
  page,
  onRows,
  initial,
  notes = [],
}: {
  page: AlarmsPageDef;
  onRows: RowsSink;
  /** Filter a saved view opens with (B2.5b); the page starts on the default toolbar without it. */
  initial?: { toolbar: ToolbarState; sourceIds: string[] };
  /** Visible notes of a saved view (meters left out, settings that are not applied). */
  notes?: readonly string[];
}) {
  const navigate = useNavigate();
  const { can } = useAuth();
  const canAck = can('alarms.ack');
  const canShelve = can('alarms.shelve');
  const now = useNow(30_000);
  const live = useLiveIndicator();
  const headerStore = useAlarmCounts();
  // The header counters link here with `?priority=high` (X3Q-P1-04): the chips follow that query.
  const [search, setSearch] = useSearchParams();
  const urlPriority = initial ? '' : (search.get('priority') ?? '');
  // `?source=<meter id>` (the device page alarm pill) pre-applies the Sources of More filters (L5.1). Until the
  // hierarchy is read the filter holds on "nothing", never on every alarm.
  const urlSource = initial ? '' : parseSourceParam(search.getAll('source')).join(',');
  const [toolbar, setToolbar] = useState<ToolbarState>(
    initial?.toolbar ?? {
      ...DEFAULT_TOOLBAR,
      priority: parsePriorityParam(urlPriority),
      deviceIds: urlSource ? [NO_DEVICE] : [],
    },
  );
  const [seenUrlPriority, setSeenUrlPriority] = useState(urlPriority);
  if (seenUrlPriority !== urlPriority) {
    // Reached again with another `priority` while the page is open (counter click on this page).
    setSeenUrlPriority(urlPriority);
    setToolbar((t) => ({ ...t, priority: parsePriorityParam(urlPriority) }));
  }
  const [sourceIds, setSourceIds] = useState<string[]>(initial?.sourceIds ?? []);
  const hierarchy = useHierarchy();
  // The `source` query this page has applied (null = none yet, or waiting for the hierarchy).
  const [appliedSource, setAppliedSource] = useState<string | null>(urlSource ? null : '');
  if (appliedSource !== urlSource && (urlSource === '' || hierarchy.data)) {
    setAppliedSource(urlSource);
    if (urlSource === '') {
      setSourceIds([]);
      setToolbar((t) => ({ ...t, deviceIds: [] }));
    } else {
      const picked = sourceParamToSelection(urlSource.split(','), hierarchy.data!);
      setSourceIds(picked);
      setToolbar((t) => ({
        ...t,
        deviceIds: picked.length ? deviceFilterOfSources(picked, hierarchy.data) : [NO_DEVICE],
      }));
    }
  }
  const priorityPage = page.id === 'priority';

  const q = useAlarmList(page, toolbar, now);
  const items = useMemo(() => flattenAlarms(q.data), [q.data]);
  const counts = headerStore ?? q.data?.pages[0]?.counts ?? null;

  // The By Priority page charts the whole 30 days: read every page (the API caps a list at 1000).
  const { hasNextPage, isFetchingNextPage, fetchNextPage, data } = q;
  useEffect(() => {
    if (priorityPage && hasNextPage && !isFetchingNextPage && (data?.pages.length ?? 0) < MAX_PAGES)
      void fetchNextPage();
  }, [priorityPage, hasNextPage, isFetchingNextPage, fetchNextPage, data]);

  useEffect(() => {
    onRows(CSV_HEAD, csvRows(items, now));
  }, [items, now, onRows]);

  const [open, setOpen] = useState<AlarmV2Dto | null>(null);
  const [ackTarget, setAckTarget] = useState<AlarmV2Dto | 'all' | null>(null);
  const [ackError, setAckError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  /** A failed unshelve from the row menu: stays until it is closed. */
  const [failure, setFailure] = useState<string | null>(null);
  const ackOne = useAckOne();
  const bulk = useBulkAck();
  const shelveOne = useShelveOne();
  const unshelveOne = useUnshelveOne();
  const [shelveTarget, setShelveTarget] = useState<AlarmV2Dto | null>(null);
  const [shelveError, setShelveError] = useState<string | null>(null);
  const [unshelveError, setUnshelveError] = useState<{ id: string; message: string } | null>(null);
  // After a shelve the row leaves the list: focus moves to the list so keyboard users are not dropped on the page.
  const [refocusId, setRefocusId] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (refocusId === null || items.some((a) => a.id === refocusId)) return;
    scrollRef.current?.focus();
    setRefocusId(null);
  }, [refocusId, items]);

  // a message that stays takes keyboard focus (the row menu it came from is gone), but not while a window is open, and
  // not from somebody who is typing or has a menu open: a space would close the message unread
  const closeFailure = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const busy =
      'input, textarea, select, [contenteditable="true"], [role="menu"], [role="listbox"]';
    if (
      failure &&
      !document.querySelector('[role="dialog"]') &&
      !document.activeElement?.closest(busy)
    )
      closeFailure.current?.focus();
  }, [failure]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(t);
  }, [toast]);

  const unacked = useMemo(() => items.filter((a) => !isAcked(a)), [items]);
  const closeAck = () => {
    setAckTarget(null);
    setAckError(null);
  };

  /** The alarm each window is open for now: an answer that comes late was sent for one alarm only. */
  const showing = useRef<{ ack: string | null; shelve: string | null; open: string | null }>({
    ack: null,
    shelve: null,
    open: null,
  });
  useLayoutEffect(() => {
    showing.current = {
      ack: ackTarget === 'all' ? 'all' : (ackTarget?.id ?? null),
      shelve: shelveTarget?.id ?? null,
      open: open?.id ?? null,
    };
  });

  const [once, isRunning] = useOneAtATimeByKey();
  const submitAck = async (note: string) => {
    if (ackTarget === null) return;
    setAckError(null);
    const target = ackTarget;
    const key = target === 'all' ? 'all' : target.id;
    const here = () => showing.current.ack === key;
    const close = () => {
      if (here()) closeAck();
    };
    // In its own window, or (when that is gone) in the message that stays, with the alarm named.
    const fail = (message: string, lost?: string | null) => {
      const what = target === 'all' ? 'the alarms' : alarmOnDevice(target);
      if (here()) setAckError(lost ?? message);
      else setFailure(failedText('acknowledge', what, message, lost));
    };
    if (target === 'all') {
      const ids = unacked.slice(0, MAX_BULK).map((a) => a.id);
      try {
        const r = await bulk.mutateAsync({ ids, ...(note ? { note } : {}) });
        const problem = ackProblem(r.results);
        if (problem) return fail(problem);
        setToast(`${r.acked} alarm${r.acked === 1 ? '' : 's'} acknowledged`);
        close();
      } catch (e) {
        fail(e instanceof Error ? e.message : 'Could not acknowledge', lostAnswerText(e));
      }
      return;
    }
    const r = await ackOne.mutateAsync({
      id: target.id,
      revision: target.revision,
      ...(note ? { note } : {}),
    });
    if (r.kind === 'ok') {
      setToast(`Acknowledged ${alarmOnDevice(target)}`);
      if (showing.current.open === target.id) setOpen(null);
      close();
    } else if (r.kind === 'conflict') {
      // Someone changed the alarm after this page loaded. Read it again: if it is acknowledged now, say so and
      // close; otherwise keep the dialog open on the fresh revision so the retry sends If-Match correctly.
      try {
        const fresh = (await alarmsV2Api.detail(target.id)).alarm;
        if (isAcked(fresh)) {
          setToast(
            `${alarmOnDevice(fresh)} was already acknowledged by ${fresh.acknowledgedBy ?? 'someone else'}`,
          );
          close();
        } else {
          if (here()) setAckTarget(fresh);
          fail(ackProblem([{ id: fresh.id, outcome: 'conflict' }])!);
        }
      } catch {
        fail(ackProblem([{ id: target.id, outcome: 'conflict' }])!);
      }
    } else fail(r.message, r.lost);
  };

  const closeShelve = () => {
    setShelveTarget(null);
    setShelveError(null);
  };

  const failureText = (o: Exclude<ShelveOutcome, { kind: 'ok' }>): string =>
    o.kind === 'conflict'
      ? 'Someone else changed this alarm. The list was refreshed; check it and try again.'
      : o.message;

  const submitShelve = async (minutes: number, note: string) => {
    if (!shelveTarget) return;
    setShelveError(null);
    const target = shelveTarget;
    const here = () => showing.current.shelve === target.id;
    const close = () => {
      if (here()) closeShelve();
    };
    const r = await shelveOne.mutateAsync({
      id: target.id,
      revision: target.revision,
      minutes,
      note,
    });
    if (r.kind === 'ok') {
      setToast(`Shelved ${alarmOnDevice(target)} for ${fmtShelveMinutes(minutes)}`);
      if (showing.current.open === target.id) setOpen(null);
      // focus moves to the list only from this alarm's own window, never out of another one
      if (here()) {
        closeShelve();
        setRefocusId(target.id);
      }
      return;
    }
    if (r.kind === 'conflict') {
      // Read the alarm again so the retry sends the current revision (and shows if it is already shelved).
      try {
        const fresh = (await alarmsV2Api.detail(target.id)).alarm;
        if (isShelved(fresh, now)) {
          setToast(
            `${alarmOnDevice(fresh)} was already shelved by ${fresh.shelvedBy ?? 'someone else'}`,
          );
          close();
          return;
        }
        if (!canShelveAlarm(fresh)) {
          // Cleared and acknowledged meanwhile: a retry would only fail again.
          setToast(`${alarmOnDevice(fresh)} can no longer be shelved`);
          close();
          return;
        }
        if (here()) setShelveTarget(fresh);
      } catch {
        /* keep the stale target: the message below asks the user to check */
      }
    }
    if (here()) setShelveError(failureText(r));
    else
      setFailure(
        failedText(
          'shelve',
          alarmOnDevice(target),
          failureText(r),
          r.kind === 'error' ? r.lost : null,
        ),
      );
  };

  const unshelve = async (a: AlarmV2Dto) => {
    setUnshelveError(null);
    setFailure(null);
    const r = await unshelveOne.mutateAsync({ id: a.id });
    if (r.kind === 'ok') {
      setToast(`Unshelved ${alarmOnDevice(a)}`);
      if (showing.current.open === a.id) setOpen(null);
    } else if (showing.current.open === a.id)
      setUnshelveError({ id: a.id, message: failureText(r) });
    else
      setFailure(
        failedText(
          'unshelve',
          alarmOnDevice(a),
          failureText(r),
          r.kind === 'error' ? r.lost : null,
        ),
      );
  };

  // Picked nodes become the devices below them (ancestor wins, retired meters resolve to none).
  const onSources = (nodeIds: string[]) => {
    setSourceIds(nodeIds);
    setToolbar((t) => ({ ...t, deviceIds: deviceFilterOfSources(nodeIds, hierarchy.data) }));
    if (initial) return;
    // The URL is the source of truth: it follows the picker, so a reload or a copied link keeps the filter.
    const value = sourceParamOfSelection(nodeIds);
    setAppliedSource(value);
    setSearch(
      (p) => {
        const n = new URLSearchParams(p);
        n.delete('source');
        if (value) n.set('source', value);
        return n;
      },
      { replace: true },
    );
  };

  // Why a `?source=` link lists nothing (never shown as an empty list without a reason).
  const linkNotes = useMemo(() => {
    if (!urlSource) return [];
    if (hierarchy.isError && !hierarchy.data) return [SOURCE_UNCHECKED];
    if (!hierarchy.data) return [];
    const words = urlSource.split(',');
    const found = sourceParamToSelection(words, hierarchy.data).length;
    return found === 0 ? [SOURCE_NOT_FOUND] : found < words.length ? [SOURCE_PARTLY_NOT_FOUND] : [];
  }, [urlSource, hierarchy.data, hierarchy.isError]);
  const allNotes = [...notes, ...linkNotes];

  const countText = `${items.length}${q.hasNextPage ? '+' : ''} alarm${items.length === 1 ? '' : 's'}`;
  const csv = () =>
    downloadCsv(`${page.csvId}-alarms.csv`, toCsv({ header: CSV_HEAD, rows: csvRows(items, now) }));
  const hc = headerCounts(counts);

  const table = (
    <>
      <AlarmToolbar
        value={toolbar}
        onChange={(t) => {
          setToolbar(t);
          // Keep `?priority=` equal to the chips, so a counter link clicked again changes them again.
          if (!initial && t.priority.join(',') !== (search.get('priority') ?? ''))
            setSearch(
              (p) => {
                const n = new URLSearchParams(p);
                if (t.priority.length) n.set('priority', t.priority.join(','));
                else n.delete('priority');
                return n;
              },
              { replace: true },
            );
        }}
        history={page.id === 'history'}
        countText={countText}
        live={live}
        unackedShown={unacked.length}
        shelvedCount={counts?.shelved ?? 0}
        canAck={canAck}
        onAckAll={() => setAckTarget('all')}
        onCsv={csv}
        onSources={onSources}
        sourceIds={sourceIds}
        saveView={
          canSaveView(page)
            ? (q) => (
                <SaveViewButton page={page} toolbar={{ ...toolbar, q }} sourceIds={sourceIds} />
              )
            : undefined
        }
      />
      {allNotes.length > 0 && (
        <div className="alarms-notes" role="status">
          {allNotes.map((n) => (
            <p key={n}>{n}</p>
          ))}
        </div>
      )}
      {!canAck && (
        <div id={NO_ACK_REASON_ID} className="alarms-count alarms-noack">
          {NO_ACK_REASON}
        </div>
      )}
      <div className="alarms-scroll" ref={scrollRef} tabIndex={-1}>
        {q.isPending ? (
          <div className="alarms-empty" aria-busy="true">
            Loading alarms...
          </div>
        ) : q.isError ? (
          <div className="alarms-empty" role="alert">
            Could not load alarms.{' '}
            <button type="button" className="alarms-mini" onClick={() => void q.refetch()}>
              Retry
            </button>
          </div>
        ) : items.length === 0 ? (
          <div className="alarms-empty">No alarms match the current filters.</div>
        ) : (
          <AlarmTable
            items={items}
            now={now}
            grouped={priorityPage}
            canAck={canAck}
            canShelve={canShelve}
            onAck={(a) => setAckTarget(a)}
            onShelve={(a) => setShelveTarget(a)}
            onUnshelve={(a) => void once(() => unshelve(a), `unshelve:${a.id}`)}
            onOpen={setOpen}
            onTrend={(href) => navigate(href)}
          />
        )}
        {q.hasNextPage && !priorityPage && (
          <div className="alarms-foot">
            <button
              type="button"
              className="alarms-btn"
              disabled={q.isFetchingNextPage}
              onClick={() => void q.fetchNextPage()}
            >
              {q.isFetchingNextPage ? 'Loading...' : 'Load more'}
            </button>
          </div>
        )}
      </div>
    </>
  );

  return (
    <div className={`alarms-wrap${priorityPage ? ' alarms-flow' : ''}`}>
      {page.id === 'active' && (
        <div className="alarms-bar" style={{ paddingTop: 4 }}>
          <span className="alarms-count">Active now (same as top-bar counters):</span>
          <span className="alarms-pri H">H {hc.H}</span>
          <span className="alarms-pri M">M {hc.M}</span>
          <span className="alarms-pri L">L {hc.L}</span>
        </div>
      )}
      {priorityPage ? (
        <PriorityExtras
          items={items}
          now={now}
          truncated={Boolean(q.hasNextPage) && (q.data?.pages.length ?? 0) >= MAX_PAGES}
        />
      ) : null}
      {priorityPage ? (
        <div
          style={{ display: 'flex', flexDirection: 'column', flex: '1 0 380px', minHeight: 380 }}
        >
          {table}
        </div>
      ) : (
        table
      )}
      {open && (
        <AlarmDrawer
          alarm={open}
          now={now}
          canAck={canAck}
          onAck={(a) => setAckTarget(a)}
          canShelve={canShelve}
          onShelve={(a) => setShelveTarget(a)}
          onUnshelve={(a) => void once(() => unshelve(a), `unshelve:${a.id}`)}
          error={unshelveError?.id === open.id ? unshelveError.message : null}
          onClose={() => {
            setOpen(null);
            setUnshelveError(null);
          }}
        />
      )}
      {ackTarget !== null && (
        <AckDialog
          count={ackTarget === 'all' ? Math.min(unacked.length, MAX_BULK) : 1}
          label={
            ackTarget === 'all'
              ? undefined
              : `${alarmMessage(ackTarget)} (${ackTarget.deviceName ?? 'System'})`
          }
          busy={ackTarget === 'all' ? bulk.isPending : isRunning(`ack:${ackTarget.id}`)}
          error={ackError}
          onSubmit={(n) =>
            void once(() => submitAck(n), `ack:${ackTarget === 'all' ? 'all' : ackTarget.id}`)
          }
          onClose={closeAck}
        />
      )}
      {shelveTarget !== null && (
        <ShelveDialog
          label={`${alarmMessage(shelveTarget)} (${shelveTarget.deviceName ?? 'System'})`}
          busy={isRunning(`shelve:${shelveTarget.id}`)}
          error={shelveError}
          onSubmit={(m, n) => void once(() => submitShelve(m, n), `shelve:${shelveTarget.id}`)}
          onClose={closeShelve}
        />
      )}
      <AlarmMessages
        toast={toast}
        failure={failure}
        closeRef={closeFailure}
        onClose={() => {
          setFailure(null);
          scrollRef.current?.focus();
        }}
      />
    </div>
  );
}

/** Tiles (30-day totals by priority) and the stacked daily chart of the By Priority page. */
function PriorityExtras({
  items,
  now,
  truncated,
}: {
  items: readonly AlarmV2Dto[];
  now: number;
  truncated: boolean;
}) {
  const daily = useMemo(() => dailyCounts(items, now), [items, now]);
  const tiles = (['high', 'medium', 'low'] as const).map((p) => ({
    p,
    total: items.filter((a) => a.priority === p).length,
    active: items.filter((a) => a.priority === p && a.state === 'active').length,
  }));
  const letter = { high: 'H', medium: 'M', low: 'L' } as const;
  const color = { high: '#da5a5a', medium: '#e6a423', low: '#4f86d9' } as const;
  return (
    <>
      {truncated && (
        <div className="alarms-count" role="status">
          Showing the newest {items.length} alarms of the last 30 days; older ones are not counted
          here.
        </div>
      )}
      <div className="alarms-tiles">
        {tiles.map((t) => (
          <div key={t.p} className={`alarms-tile ${letter[t.p]}`}>
            <b>{t.total}</b>
            <div>
              <div>{PRIORITY_LABEL[t.p]} priority</div>
              <span>last 30 days, {t.active} active now</span>
            </div>
          </div>
        ))}
      </div>
      <div className="alarms-chartbox">
        <div className="chart" data-fidelity="chart">
          <PresetChart
            preset="stackedBar"
            height="100%"
            ariaLabel="Alarms per day by priority, last 30 days"
            data={{
              categories: daily.categories,
              yName: 'Alarms',
              unit: '',
              series: (['high', 'medium', 'low'] as const).map((p) => ({
                name: PRIORITY_LABEL[p],
                data: daily.series[p],
                color: color[p],
              })),
            }}
          />
        </div>
      </div>
    </>
  );
}
