import { AlertTriangle, CheckCircle2, CircleHelp, UserRound } from 'lucide-react';
import { useMemo } from 'react';
import { buildRows } from '@/features/overview/model';
import { useDataHealth, useOverview } from '@/shared/api/queries';
import { useLiveStore } from '@/shared/live/store';
import { useOverviewRefetchMs } from '@/shared/live/useLive';

export const pillBase =
  'inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-head px-3 py-1 text-xs font-medium';

type Tone = 'ok' | 'warn' | 'bad' | 'nd';
const TONE: Record<Tone, string> = {
  ok: 'bg-ok-bg text-ok-text',
  warn: 'bg-warn-bg text-warn-text',
  bad: 'bg-bad-bg text-bad-text',
  nd: 'bg-head text-muted',
};

/** Single site for now; A10 (hierarchy) supplies the real list. */
export const SITES = [{ id: 'main', name: 'Main site' }];

export function SitePicker() {
  return (
    <label className={`${pillBase} gap-2`}>
      <span className="text-muted">Site</span>
      <select
        aria-label="Site"
        defaultValue={SITES[0]!.id}
        className="max-w-[9rem] cursor-pointer truncate bg-transparent font-semibold outline-none"
      >
        {SITES.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Shows how many meters are offline. Priority counters (High/Medium/Low) replace this in Phase B. */
export function OfflineCounter() {
  const refetchMs = useOverviewRefetchMs();
  const overview = useOverview({ refetchMs });
  const live = useLiveStore((s) => s.devices);
  const count = useMemo(
    () => (overview.data ? buildRows(overview.data, live).filter((r) => !r.online).length : null),
    [overview.data, live],
  );
  const tone: Tone = count === null ? 'nd' : count > 0 ? 'bad' : 'ok';
  const Icon = count === null ? CircleHelp : count > 0 ? AlertTriangle : CheckCircle2;
  return (
    <span
      role="status"
      className={`${pillBase} ${TONE[tone]}`}
      title="Meters that are not communicating"
    >
      <Icon size={14} aria-hidden="true" />
      Offline meters <b className="num">{count ?? '–'}</b>
    </span>
  );
}

export function dataHealthTone(pct: number | null | undefined): Tone {
  if (pct === null || pct === undefined) return 'nd';
  return pct >= 95 ? 'ok' : pct >= 80 ? 'warn' : 'bad';
}

/** Share of expected readings received in the last 24 hours. */
export function DataHealthPill({
  pct,
  failed,
}: {
  pct: number | null | undefined;
  failed?: boolean;
}) {
  const tone = failed ? 'nd' : dataHealthTone(pct);
  const text = failed
    ? 'unavailable'
    : pct === null || pct === undefined
      ? '–'
      : `${pct.toFixed(1)}%`;
  const Icon = tone === 'ok' ? CheckCircle2 : tone === 'nd' ? CircleHelp : AlertTriangle;
  return (
    <span
      className={`${pillBase} ${TONE[tone]}`}
      title="Share of expected readings received in the last 24 hours"
    >
      <Icon size={14} aria-hidden="true" />
      Data health <b className="num">{text}</b>
    </span>
  );
}

export function DataHealthLive() {
  const q = useDataHealth();
  return <DataHealthPill pct={q.data?.pct} failed={q.isError && !q.data} />;
}

/** Placeholder until sign-in lands (A11). */
export function RoleSlot({ role = 'Local access', user }: { role?: string; user?: string }) {
  return (
    <span className="inline-flex items-center gap-2">
      <span className="rounded-full bg-brand-bg px-3 py-1 text-xs font-semibold text-ink">
        {role}
      </span>
      <span
        role="img"
        aria-label={user ?? 'No user signed in'}
        title={user ?? 'No user signed in'}
        className="grid h-8 w-8 place-items-center rounded-full bg-head text-muted"
      >
        <UserRound size={16} aria-hidden="true" />
      </span>
    </span>
  );
}
