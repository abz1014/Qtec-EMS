import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import type { HeldEnergy } from '@qtech-ems/contracts';
import { useAuth } from '@/app/auth';
import { ApiError } from '@/shared/api/client';
import { readFiguresAgain } from './figures';
import { useOpenScan, usePendingScan } from './queries';
import { cardNoteText, heldFileText, heldNoteText } from './text';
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
  /**
   * Gets the full sentence (also of a short note) for the CSV download, worded in the past tense because a file is
   * kept; null when there is nothing to say.
   */
  onText?: (text: string | null) => void;
}

const MAX_NAMED = 1000;
/** The list travels in the address, which servers and proxies cut off at 8 to 16 thousand characters. */
const MAX_NAMED_CHARS = 6000;

function namedMeters(ids: readonly string[] | null | undefined): string | undefined {
  if (!ids || ids.length < 2 || ids.length > MAX_NAMED) return undefined;
  const list = ids.join(',');
  return list.length <= MAX_NAMED_CHARS ? list : undefined;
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
const FILE_CHECK_FAILED =
  'Could not check for held energy readings when this file was made, so this total may leave energy out.';

/** What the note says about, as it was last shown with figures that agree with it. */
interface Shown {
  scope: string;
  sig: string;
  held: HeldEnergy[];
  waiting: HeldEnergy[];
  tooMany: boolean | undefined;
}

/** True when `now` no longer has something the note said before. */
function lost(before: Shown, now: Pick<Shown, 'held' | 'waiting' | 'tooMany'>): boolean {
  const ids = new Set([...now.held, ...now.waiting].map((h) => h.id));
  return (
    (!!before.tooMany && !now.tooMany) ||
    [...before.held, ...before.waiting].some((h) => !ids.has(h.id))
  );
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
      // a replaced meter (F-11) counts at its place for its own time only, as the server marks it. The same rule
      // stands in the API: `inMeterTime` (held-places.ts), `list` and `heldInPeriod` (pg-energy-review.repositories.ts)
      h.place?.deviceId !== null &&
      (from === undefined || !h.place?.until || Date.parse(h.place.until) > from) &&
      (to === undefined || !h.place?.since || Date.parse(h.place.since) < to) &&
      (!deviceIds ||
        deviceIds.includes(h.deviceId) ||
        (!!h.place && deviceIds.includes(h.place.deviceId))) &&
      (!counters || counters.includes(h.tagKey))
    );
  };
}

/**
 * The one note for every total, chart and report: what is held for review in the period. Renders nothing when
 * nothing is held (and on SQL Server, which has no guard). The link is for the people who may decide.
 *
 * A reading leaves the note only together with the figures: first the energy on screen is read again.
 */
export function HeldEnergyNote(props: HeldEnergyNoteProps) {
  // the meters are named to the server, so that "more than 1,000" is about them and not about the whole site
  const ids = props.deviceIds;
  const open = useOpenScan({
    siteId: props.siteId,
    deviceId: ids?.length === 1 ? ids[0] : undefined,
    // past the meters the server takes, or an address too long to send, the whole site is read and sorted here
    deviceIds: namedMeters(ids),
    // to the hour, so that a moving period does not ask again at every render; the exact start is checked below
    from:
      props.from === undefined
        ? undefined
        : new Date(Math.floor(props.from / HOUR) * HOUR).toISOString(),
  });
  const pending = usePendingScan(props.siteId);
  // no answer at all counts as a failed check; a refusal (below 500) does not
  const failed = [open.error, pending.error].some(
    (e) => !!e && !(e instanceof ApiError && e.status < 500),
  );
  const main = props.deviceIds ? null : props.mainIds;
  const scoped = inScope(props);
  // the meter that stands in the tree for this jump: the current one of its place, for an earlier meter
  const inTree = (h: HeldEnergy) => h.place?.deviceId ?? h.deviceId;
  const keep = (h: HeldEnergy) =>
    scoped(h) && (!main || !props.treeIds || props.treeIds.includes(inTree(h)));
  const held = (open.data?.items ?? []).filter(keep);
  const waiting = (pending.data ?? []).filter(keep);
  // no meter drawn, nothing to say
  const current = { held, waiting, tooMany: ids?.length === 0 ? false : open.data?.truncated };
  const loaded = !!open.data && !!pending.data;
  // another period or other meters: nothing to hold back
  const hour = (t: number | undefined) => t && Math.floor(t / HOUR);
  const scope = JSON.stringify([
    props.siteId,
    ids,
    props.counters,
    hour(props.from),
    hour(props.to),
  ]);
  const sig = JSON.stringify([current.tooMany, held.map((h) => h.id), waiting.map((h) => h.id)]);
  const [kept, setKept] = useState<Shown | null>(null);
  const behind = loaded && kept?.scope === scope && lost(kept, current) ? kept : null;
  if (loaded && !behind && (kept?.scope !== scope || kept.sig !== sig))
    setKept({ scope, sig, ...current });
  const qc = useQueryClient();
  const waitsForFigures = !!behind;
  const asked = `${scope}${sig}`;
  useEffect(() => {
    if (!waitsForFigures) return;
    let live = true;
    // on a failure the note stays, and the next look at the held readings tries again
    readFiguresAgain(qc).then(
      () => live && setKept(null),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [waitsForFigures, asked, open.dataUpdatedAt, pending.dataUpdatedAt, qc]);
  const view = behind ?? current;
  const opts = {
    amounts: !!props.deviceIds,
    tooMany: view.tooMany,
    // a meter that is switched off or retired is in no list of meters: not known to be under one
    below: main
      ? (h: HeldEnergy) =>
          (h.deviceEnabled || inTree(h) !== h.deviceId) && !main.includes(inTree(h))
      : undefined,
  };
  const full = heldNoteText(view.held, view.waiting, opts);
  const text = props.short
    ? cardNoteText(view.held.length, view.waiting.length, view.tooMany)
    : full;
  // one of the two lists may have been read and not the other: the note says what it has, and that
  const unread = failed && !loaded;
  const fileText = heldFileText(view.held, view.waiting, opts);
  const said =
    [unread || (failed && !fileText) ? FILE_CHECK_FAILED : null, fileText]
      .filter(Boolean)
      .join(' ') || null;
  const { onText } = props;
  useEffect(() => {
    onText?.(said);
    return () => onText?.(null);
  }, [said, onText]);
  if (!text && !failed) return null;
  return (
    <p className="held-note" data-testid="held-note">
      {unread || !text ? CHECK_FAILED : null}
      {unread && text ? ' ' : null}
      {text} {text && <ReviewLink deviceIds={props.deviceIds} short={props.short} />}
    </p>
  );
}
