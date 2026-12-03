import { useMemo } from 'react';
import { buildRows } from '@/shared/live/meterRows';
import { useDataHealth, useOverview } from '@/shared/api/queries';
import { useLiveStore } from '@/shared/live/store';
import { useOverviewRefetchMs } from '@/shared/live/useLive';
import { DataHealthPill, Pill, dataHealthTone } from '@/design';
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

function useOfflineCount() {
  const refetchMs = useOverviewRefetchMs();
  const overview = useOverview({ refetchMs });
  const live = useLiveStore((s) => s.devices);
  return useMemo(
    () => (overview.data ? buildRows(overview.data, live).filter((r) => !r.online).length : null),
    [overview.data, live],
  );
}

/** Shows how many meters are offline. Priority counters (High/Medium/Low) replace this in Phase B. */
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
  const pct = useDataHealth().data?.pct;
  const healthTone = dataHealthTone(pct === null || pct === undefined ? null : pct / 100);
  const offlineTone = count === null ? 'nd' : count > 0 ? 'bad' : 'ok';
  const tone = WORST[offlineTone] >= WORST[healthTone] ? offlineTone : healthTone;
  const offlineText = count === null ? '— offline' : count > 0 ? `${count} offline` : 'All online';
  const pctText = pct === null || pct === undefined ? '—' : `${Math.round(pct)} %`;
  const spoken = `${offlineText} · ${pctText}, show status details`;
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
        {offlineText} · {pctText}
      </span>
    </button>
  );
}

/** Share of expected readings received in the last 24 hours; polled every 60 s (see useDataHealth). */
export function DataHealthLive() {
  const q = useDataHealth();
  const pct = q.data?.pct;
  return <DataHealthPill ratio={pct === null || pct === undefined ? null : pct / 100} />;
}
