import { Link } from 'react-router-dom';
import type { HeldEnergy } from '@qtech-ems/contracts';
import { useAuth } from '@/app/auth';
import { ApiError } from '@/shared/api/client';
import { useOpenHeld, usePendingHeld } from './queries';
import { heldNoteText } from './text';
import './heldNote.css';

export interface HeldEnergyNoteProps {
  /** The period of the total (epoch ms). Both absent: every held jump of the meters. */
  from?: number;
  to?: number;
  /** The meters in the total; null or absent: every meter of the site. */
  deviceIds?: readonly string[] | null;
  siteId?: string;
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

/** A jump touches the period when any of the time between its two readings falls inside it. */
function inScope({ from, to, deviceIds }: HeldEnergyNoteProps) {
  return (h: HeldEnergy) =>
    (from === undefined || Date.parse(h.current.time) >= from) &&
    (to === undefined || Date.parse(h.previous.time) < to) &&
    (!deviceIds || deviceIds.includes(h.deviceId));
}

/**
 * The one note for every total, chart and report: what is held for review in the period. Renders nothing when
 * nothing is held (and on SQL Server, which has no guard). The link is for the people who may decide.
 */
export function HeldEnergyNote(props: HeldEnergyNoteProps) {
  const open = useOpenHeld({ siteId: props.siteId });
  const pending = usePendingHeld(props.siteId);
  const failed = [open.error, pending.error].some((e) => e instanceof ApiError && e.status >= 500);
  const keep = inScope(props);
  const text = heldNoteText((open.data ?? []).filter(keep), (pending.data ?? []).filter(keep));
  if (!text && !failed) return null;
  return (
    <p className="held-note" data-testid="held-note">
      {text ?? 'Could not check for held energy readings, so this total may leave energy out.'}{' '}
      {text && <ReviewLink deviceIds={props.deviceIds} />}
    </p>
  );
}
