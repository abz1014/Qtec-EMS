import { useMemo } from 'react';
import { buildRows } from '@/features/overview/model';
import { useDataHealth, useOverview } from '@/shared/api/queries';
import { useLiveStore } from '@/shared/live/store';
import { useOverviewRefetchMs } from '@/shared/live/useLive';
import { DataHealthPill, Pill } from '@/design';
import { useActiveSite } from '@/shared/site';
import { ChevronDown } from 'lucide-react';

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
      Offline meters <b className="num">{count ?? '�'}</b>
    </Pill>
  );
}

/** Share of expected readings received in the last 24 hours; polled every 60 s (see useDataHealth). */
export function DataHealthLive() {
  const q = useDataHealth();
  const pct = q.data?.pct;
  return <DataHealthPill ratio={pct === null || pct === undefined ? null : pct / 100} />;
}
