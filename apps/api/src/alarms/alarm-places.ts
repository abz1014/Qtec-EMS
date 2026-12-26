/**
 * F-11 (A3): which alarms belong to a place whose meter was replaced. A place is asked for by its current meter (or
 * a node that holds it); its earlier meters come with it, each for its own time there. The times are those of
 * `placeSegments`: a meter counts at a place from its `newStartAt` to its `oldEndAt`.
 *
 * `standing` = the meter is in service on a tree node now. A replaced meter that is, is a spare in use again: asked
 * for, it brings only what it raised after it left its old place.
 *
 * An alarm of the current meter that is still open (active or not acknowledged) counts whenever it started: the
 * unfiltered list, the header and the topology show it at the place, so the place has to show it too.
 */
import { metersBefore, type PlaceLink } from '@qtech-ems/contracts';

/** A meter whose alarms count, when they started in `[from, to)`; no bound = not limited on that side. */
export interface DeviceTime {
  deviceId: string;
  from?: Date;
  to?: Date;
  /** An open alarm (active or not acknowledged) counts even when it started before `from`. */
  orOpen?: boolean;
}

/** The links that are not undone, by the meter they end and by the meter they start. */
export interface PlaceIndex {
  live: readonly PlaceLink[];
  endedBy: ReadonlyMap<string, PlaceLink>;
  startedBy: ReadonlyMap<string, PlaceLink>;
}

const date = (v: string | Date): Date => new Date(v);

export const placeIndex = (links: readonly PlaceLink[]): PlaceIndex => {
  const live = links.filter((l) => !l.undoneAt);
  return {
    live,
    endedBy: new Map(live.map((l) => [l.oldDeviceId, l])),
    startedBy: new Map(live.map((l) => [l.newDeviceId, l])),
  };
};

/** The meters and times that asking for `deviceIds` means. A meter that no link names stays as it is. */
export function placeTimes(
  deviceIds: readonly string[],
  links: readonly PlaceLink[],
  standing: (deviceId: string) => boolean,
): DeviceTime[] {
  const { live, endedBy, startedBy } = placeIndex(links);
  // the old meters that come with a place asked for
  const withPlace = new Set(
    deviceIds.filter((id) => !endedBy.has(id)).flatMap((id) => metersBefore(id, live)),
  );
  const out: DeviceTime[] = [];
  for (const id of deviceIds) {
    const ended = endedBy.get(id);
    if (ended) {
      // an old meter in use elsewhere brings what it raised there; asked for alone it otherwise answers as before,
      // and beside its place it adds nothing: the place already has its time there
      if (standing(id)) out.push({ deviceId: id, from: date(ended.oldEndAt) });
      else if (!withPlace.has(id)) out.push({ deviceId: id });
      continue;
    }
    const started = startedBy.get(id);
    out.push(
      started ? { deviceId: id, from: date(started.newStartAt), orOpen: true } : { deviceId: id },
    );
    for (const earlier of metersBefore(id, live)) {
      const from = startedBy.get(earlier)?.newStartAt;
      out.push({
        deviceId: earlier,
        ...(from ? { from: date(from) } : {}),
        to: date(endedBy.get(earlier)!.oldEndAt),
      });
    }
  }
  return out;
}

/** Whether an alarm of `deviceId` that started `at` is in `times`; `open` = active or not acknowledged. */
export const inDeviceTimes = (
  times: readonly DeviceTime[],
  deviceId: string,
  at: Date,
  open: boolean,
): boolean =>
  times.some(
    (t) =>
      t.deviceId === deviceId &&
      (!t.from || at >= t.from || (!!t.orOpen && open)) &&
      (!t.to || at < t.to),
  );

/** True when the alarm was raised by a replaced meter while it was still at its place. */
export function raisedBeforeReplaced(
  deviceId: string,
  at: Date,
  { endedBy, startedBy }: PlaceIndex,
): boolean {
  const ended = endedBy.get(deviceId);
  if (!ended) return false;
  const from = startedBy.get(deviceId)?.newStartAt;
  return at < date(ended.oldEndAt) && (!from || at >= date(from));
}

/**
 * The meter whose place an alarm's location names: the current meter of the place for what a replaced meter raised
 * there; null when a meter now in use elsewhere raised it before that; else the meter itself.
 */
export function locationMeter(
  deviceId: string,
  at: Date,
  places: PlaceIndex,
  standing: (deviceId: string) => boolean,
): string | null {
  const { endedBy } = places;
  const ended = endedBy.get(deviceId);
  if (!ended) return deviceId;
  if (!raisedBeforeReplaced(deviceId, at, places))
    return standing(deviceId) && at < date(ended.oldEndAt) ? null : deviceId;
  let current = ended.newDeviceId;
  const seen = new Set([deviceId]);
  for (let next = endedBy.get(current); next && !seen.has(current); next = endedBy.get(current)) {
    seen.add(current);
    current = next.newDeviceId;
  }
  return current;
}
