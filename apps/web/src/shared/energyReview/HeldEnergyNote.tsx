import { Link } from 'react-router-dom';
import type { HeldEnergy } from '@qtech-ems/contracts';
import { useAuth } from '@/app/auth';
import { ApiError } from '@/shared/api/client';
import { useOpenScan, usePendingScan } from './queries';
import { heldNoteText } from './text';
import './heldNote.css';

export interface HeldEnergyNoteProps {
  /** The period of the total (epoch ms). Both absent: every held jump of the meters. */
  from?: number;
  to?: number;
  /** The meters in the total; null or absent: every meter of the site. */
  deviceIds?: readonly string[] | null;
  siteId?: string;
  /** The counters in the total (tag keys); absent: every counter. */
  counters?: readonly string[];
}

/** The link is for the people who may decide; only rendered when there is a note. */
function ReviewLink({ deviceIds }: { deviceIds?: readonly string[] | null }) {
  const { can } = useAuth();
  // a note about one meter opens the list on that meter
  const only = deviceIds?.length === 1 ? `?device=${encodeURIComponent(deviceIds[0]!)}` : '';
  return can('energy.review') ? (
    <Link to={`/setup/held-energy${only}`}>Review held readings</Link>
  ) : null;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/**
 * A jump touches the period when any of the time between its two readings falls inside it. Energy is counted by the
 * minute, to the end of which it belongs: a jump ending at 06:00:05 is in the period that ends at 06:00.
 */
function inScope({ from, to, deviceIds, counters }: HeldEnergyNoteProps) {
  return (h: HeldEnergy) => {
    const minute = Math.floor(Date.parse(h.current.time) / MINUTE) * MINUTE;
    return (
      (from === undefined || minute > from) &&
      (to === undefined || Math.min(Date.parse(h.previous.time), minute - 1) < to) &&
      (!deviceIds || deviceIds.includes(h.deviceId)) &&
      (!counters || counters.includes(h.tagKey))
    );
  };
}

/**
 * The one note for every total, chart and report: what is held for review in the period. Renders nothing when
 * nothing is held (and on SQL Server, which has no guard). The link is for the people who may decide.
 */
export function HeldEnergyNote(props: HeldEnergyNoteProps) {
  const open = useOpenScan({
    siteId: props.siteId,
    deviceId: props.deviceIds?.length === 1 ? props.deviceIds[0] : undefined,
    // to the hour, so that a moving period does not ask again at every render; the exact start is checked below
    from:
      props.from === undefined
        ? undefined
        : new Date(Math.floor(props.from / HOUR) * HOUR).toISOString(),
  });
  const pending = usePendingScan(props.siteId);
  const failed = [open.error, pending.error].some((e) => e instanceof ApiError && e.status >= 500);
  const keep = inScope(props);
  const text = heldNoteText(
    (open.data?.items ?? []).filter(keep),
    (pending.data ?? []).filter(keep),
    { amounts: !!props.deviceIds, tooMany: open.data?.truncated },
  );
  if (!text && !failed) return null;
  return (
    <p className="held-note" data-testid="held-note">
      {text ?? 'Could not check for held energy readings, so this total may leave energy out.'}{' '}
      {text && <ReviewLink deviceIds={props.deviceIds} />}
    </p>
  );
}
