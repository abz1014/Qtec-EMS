import { UserRound } from 'lucide-react';
import { useMemo } from 'react';
import { buildRows } from '@/features/overview/model';
import { useDataHealth, useOverview } from '@/shared/api/queries';
import { useLiveStore } from '@/shared/live/store';
import { useOverviewRefetchMs } from '@/shared/live/useLive';
import { DataHealthPill, Pill } from '@/design';

/** Single site for now; A10 (hierarchy) supplies the real list. */
export const SITES = [{ id: 'main', name: 'Main site' }];

export function SitePicker() {
  return (
    <label className="q-pill gap-2">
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
  const tone = count === null ? 'nd' : count > 0 ? 'bad' : 'ok';
  return (
    <Pill
      tone={tone}
      shape
      role="status"
      title="Meters that are not communicating"
      className="whitespace-nowrap"
    >
      Offline meters <b className="num">{count ?? '–'}</b>
    </Pill>
  );
}

/** Share of expected readings received in the last 24 hours; polled every 60 s (see useDataHealth). */
export function DataHealthLive() {
  const q = useDataHealth();
  const pct = q.data?.pct;
  return <DataHealthPill ratio={pct === null || pct === undefined ? null : pct / 100} />;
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
