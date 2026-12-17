import { useMemo } from 'react';
import { useMeterRows } from '@/shared/live/useMeterState';
import { useDataHealth } from '@/shared/api/queries';
import { useOverviewRefetchMs } from '@/shared/live/useLive';
import { DataHealthPill, Pill, dataHealthStateWord, dataHealthTone, noDataText } from '@/design';
import { useActiveSite } from '@/shared/site';
import { ChevronDown } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useHeaderAlarmCounts } from '@/shared/alarms/headerCounts';
import { PRIORITY_META, PRIORITY_ORDER } from '@/features/alarms/model';

/**
 * Site selector fed by GET /sites. With a single site it is a plain label (no chevron, nothing to
 * choose); with several it is a select that changes the site Setup works on.
 */
export function SitePicker() {
  const { sites, site, setSiteId } = useActiveSite();
  const name = site?.name ?? 'Site';
  const label = <span className="text-muted">Site</span>;
  if (sites.length <= 1) {
    return (
      <span className="q-pill gap-2" aria-label={`Site: ${name}`} role="group">
        {label}
        <span className="max-w-[9rem] truncate font-semibold">{name}</span>
      </span>
    );
  }
  return (
    <label className="q-pill relative gap-2 pr-7">
      {label}
      <select
        aria-label="Site"
        value={site?.id}
        onChange={(e) => setSiteId(e.target.value)}
        className="max-w-[9rem] cursor-pointer appearance-none truncate bg-transparent font-semibold outline-none"
      >
        {sites.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
      </select>
      <ChevronDown
        size={14}
        aria-hidden="true"
        className="pointer-events-none absolute right-2.5 text-muted"
      />
    </label>
  );
}

function useOfflineCount() {
  const rows = useMeterRows(useOverviewRefetchMs());
  return useMemo(() => (rows ? rows.filter((r) => !r.state.online).length : null), [rows]);
}

/** Shows how many meters are offline. The High/Medium/Low alarm counters sit next to it. */
export function OfflineCounter() {
  const count = useOfflineCount();
  const tone = count === null ? 'nd' : count > 0 ? 'bad' : 'ok';
  return (
    <Pill
      tone={tone}
      shape
      role="status"
      title="Meters that are not communicating"
      className="whitespace-nowrap"
    >
      Offline meters <b className="num">{count ?? '—'}</b>
    </Pill>
  );
}

const WORST = { bad: 3, warn: 2, nd: 1, ok: 0 } as const;

/**
 * Phone-sized status summary: one chip showing the worst state (offline meters and data health). It
 * opens the menu sheet, which carries the full status (site, offline meters, data health, live, clock).
 */
export function MobileStatusChip({
  onClick,
  expanded,
  controls,
}: {
  onClick: () => void;
  expanded: boolean;
  controls: string;
}) {
  const count = useOfflineCount();
  const health = useDataHealth().data;
  const pct = health?.pct;
  const healthTone = dataHealthTone(pct === null || pct === undefined ? null : pct / 100);
  const offlineTone = count === null ? 'nd' : count > 0 ? 'bad' : 'ok';
  const alarms = useAlarmCounts();
  const alarmTone = alarms ? (alarms.high > 0 ? 'bad' : alarms.medium > 0 ? 'warn' : 'ok') : 'nd';
  const worstOf = (a: keyof typeof WORST, b: keyof typeof WORST) => (WORST[a] >= WORST[b] ? a : b);
  const tone = worstOf(worstOf(offlineTone, healthTone), alarmTone);
  const alarmText = alarms
    ? [
        alarms.high > 0 && `${alarms.high} High`,
        alarms.medium > 0 && `${alarms.medium} Med`,
        alarms.low > 0 && `${alarms.low} Low`,
      ]
        .filter(Boolean)
        .join(' ')
    : '';
  const offlineText = count === null ? '— offline' : count > 0 ? `${count} offline` : 'All online';
  const pctText =
    pct === null || pct === undefined
      ? health?.collecting
        ? 'Collecting data'
        : health?.noData
          ? noDataText(health.noData)
          : '—'
      : `${Math.round(pct)} %`;
  const spoken = `${alarmText ? `${alarmText} · ` : ''}${offlineText} · ${pctText}, show status details`;
  return (
    <button
      type="button"
      onClick={onClick}
      aria-expanded={expanded}
      aria-controls={controls}
      aria-label={spoken}
      className={`q-pill ${tone} min-w-0 shrink cursor-pointer whitespace-nowrap font-semibold`}
    >
      <span className="num truncate">
        {alarmText && `${alarmText} · `}
        {offlineText} · {pctText}
      </span>
    </button>
  );
}

/** Share of expected readings received in the last 24 hours; polled every 60 s (see useDataHealth). */
export function DataHealthLive() {
  const q = useDataHealth();
  const pct = q.data?.pct;
  const ratio = pct === null || pct === undefined ? null : pct / 100;
  const state = { collecting: q.data?.collecting === true, noData: q.data?.noData };
  return (
    <>
      <DataHealthPill ratio={ratio} {...state} />
      <span role="status" className="sr-only">
        Data health: {dataHealthStateWord(ratio, state)}
      </span>
    </>
  );
}

function useAlarmCounts() {
  const { siteId } = useActiveSite();
  return useHeaderAlarmCounts(siteId);
}

const SHORT = { high: 'High', medium: 'Med', low: 'Low' } as const;

/** Three always-visible counters of active alarms by priority (High, Medium, Low); they open Active alarms. */
export function AlarmCounters() {
  const counts = useAlarmCounts();
  const total = counts ? counts.high + counts.medium + counts.low : null;
  return (
    <Link
      to="/alarms/active"
      title={total === 0 ? 'No active alarms' : 'Active alarms by priority'}
      className="inline-flex items-center gap-1 whitespace-nowrap"
    >
      {PRIORITY_ORDER.map((p) => {
        const n = counts?.[p] ?? null;
        return (
          <Pill
            key={p}
            tone={n === null ? 'nd' : n > 0 ? PRIORITY_META[p].tone : 'nd'}
            shape
            data-priority={p}
          >
            {SHORT[p]} <b className="num">{n ?? '—'}</b>
          </Pill>
        );
      })}
    </Link>
  );
}
