import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import type { HeldEnergy } from '@qtech-ems/contracts';
import { useAuth } from '@/app/auth';
import { ApiError } from '@/shared/api/client';
import { useOpenScan, usePendingScan } from './queries';
import { cardNoteText, heldNoteText } from './text';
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
  /** Whole site only: the meters the site total adds up. The others are under one of them. */
  mainIds?: readonly string[] | null;
  /** Whole site only: the meters in the hierarchy. A meter outside it is in no site total. */
  treeIds?: readonly string[] | null;
  /** For a small card: the count only. */
  short?: boolean;
  /** Gets the full sentence (also of a short note), for the CSV download; null when there is nothing to say. */
  onText?: (text: string | null) => void;
}

/** The link is for the people who may decide; only rendered when there is a note. */
function ReviewLink({
  deviceIds,
  short,
}: {
  deviceIds?: readonly string[] | null;
  short?: boolean;
}) {
  const { can } = useAuth();
  // a note about one meter opens the list on that meter
  const only = deviceIds?.length === 1 ? `?device=${encodeURIComponent(deviceIds[0]!)}` : '';
  return can('energy.review') ? (
    <Link to={`/setup/held-energy${only}`}>{short ? 'Review' : 'Review held readings'}</Link>
  ) : null;
}

const CHECK_FAILED =
  'Could not check for held energy readings, so this total may leave energy out.';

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
  // the meters are named to the server, so that "more than 1,000" is about them and not about the whole site
  const ids = props.deviceIds;
  const open = useOpenScan({
    siteId: props.siteId,
    deviceId: ids?.length === 1 ? ids[0] : undefined,
    // the server takes 1,000 meters; past that the whole site is read
    deviceIds: ids && ids.length > 1 && ids.length <= 1000 ? ids.join(',') : undefined,
    // to the hour, so that a moving period does not ask again at every render; the exact start is checked below
    from:
      props.from === undefined
        ? undefined
        : new Date(Math.floor(props.from / HOUR) * HOUR).toISOString(),
  });
  const pending = usePendingScan(props.siteId);
  const failed = [open.error, pending.error].some((e) => e instanceof ApiError && e.status >= 500);
  const main = props.deviceIds ? null : props.mainIds;
  const scoped = inScope(props);
  const keep = (h: HeldEnergy) =>
    scoped(h) && (!main || !props.treeIds || props.treeIds.includes(h.deviceId));
  const held = (open.data?.items ?? []).filter(keep);
  const waiting = (pending.data ?? []).filter(keep);
  // no meter drawn, nothing to say
  const tooMany = ids?.length === 0 ? false : open.data?.truncated;
  const full = heldNoteText(held, waiting, {
    amounts: !!props.deviceIds,
    tooMany,
    // a meter that is switched off or retired is in no list of meters: not known to be under one
    below: main ? (h) => h.deviceEnabled && !main.includes(h.deviceId) : undefined,
  });
  const text = props.short ? cardNoteText(held.length, waiting.length, tooMany) : full;
  const said = full ?? (failed ? CHECK_FAILED : null);
  const { onText } = props;
  useEffect(() => {
    onText?.(said);
    return () => onText?.(null);
  }, [said, onText]);
  if (!text && !failed) return null;
  return (
    <p className="held-note" data-testid="held-note">
      {text ?? CHECK_FAILED}{' '}
      {text && <ReviewLink deviceIds={props.deviceIds} short={props.short} />}
    </p>
  );
}
