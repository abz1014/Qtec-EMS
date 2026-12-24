/**
 * Data health only measures time the system has actually been collecting. A window that reaches back before a
 * meter's first reading would count the empty time before collection started as "missing" and report a false
 * low value on a new install (or a meter that has just been added).
 */
const MINUTE_MS = 60_000;

/** Less collected history than this (or than the whole window, if that is shorter) is "collecting", not a percentage. */
export const MIN_HISTORY_MINUTES = 10;

/** Whole minute boundaries m*60000 with from <= m < to. */
export function minutesInRange(from: Date, to: Date): number {
  const first = Math.ceil(from.getTime() / MINUTE_MS);
  const last = Math.ceil(to.getTime() / MINUTE_MS) - 1;
  return Math.max(0, last - first + 1);
}

/** Owner answers 4 and 41 (F-17): how long a site (or a newly enabled meter) may wait for a reading. */
export const NO_DATA_AFTER_MINUTES = 15;
/** Owner answer B1: with nothing in this many days the text is "No data received in the last 30 days". */
export const NO_DATA_LOOKBACK_DAYS = 30;
/** The collector is "connected" while its last heartbeat is younger than this (it beats every 15 s). */
export const COLLECTOR_ALIVE_S = 60;
/** "No data received" is only judged for a window that ends at (nearly) now; a past report period is not "live". */
export const LIVE_WITHIN_MINUTES = 5;

export type NoDataCause = 'collector_not_connected' | 'no_meter_replies';

/** The words for the cause (owner answer 4). Never "communication lost": that is a live state, not a setup state. */
export const NO_DATA_CAUSE_TEXT: Record<NoDataCause, string> = {
  collector_not_connected: 'Collector not connected (PC/network)',
  no_meter_replies: 'Collector running, no meter replies (RS-485/gateway/setup)',
};

export interface NoDataInfo {
  /**
   * When the waiting began: for a meter that never reported, the collector's first start or its enabled_at if later;
   * for a meter that stopped, its last good reading.
   */
  since: Date;
  cause: NoDataCause;
  /** `since` is more than NO_DATA_LOOKBACK_DAYS old: the screens do not quote a time. */
  overLookback?: boolean;
}

export interface DeviceWindow {
  /** Minutes this meter is measured over: the window clipped to start at max(first reading, enabled_at). */
  minutes: number;
  /** True when too little history exists to judge (no percentage, no alarm). */
  collecting: boolean;
  /** Set when nothing has been received from this meter for over 15 minutes (owner answers 4 and "yes show it"). */
  noData: NoDataInfo | null;
}

/** Process start: the last-resort "since" when no collector has ever written a heartbeat and no enabled_at is known. */
export const PROCESS_STARTED_AT = Date.now();

export interface HealthDevice {
  id: string;
  /** When the device was last turned on (null/undefined = not known). */
  enabledAt?: Date | null | undefined;
  /** Its first analog reading time (any quality), null/undefined = never. */
  first?: Date | null | undefined;
  /** Its last good analog reading before the window end, null/undefined = never. */
  lastGood?: Date | null | undefined;
  /** Good (analog tag, minute) slots in the window. */
  goodSlots: number;
}

export interface HealthWindowInput {
  from: Date;
  to: Date;
  /** Now, ms: the DATABASE clock, because enabled_at, first_started_at and the buckets are database times. */
  now: number;
  devices: readonly HealthDevice[];
  /** The collector's heartbeat (null, or null fields = it has never written one). */
  collector: { firstStartedAt: Date | null; ageSeconds: number | null } | null;
  /** Override for tests. */
  processStartedAt?: number;
}

export interface HealthWindows {
  byDevice: Map<string, DeviceWindow>;
  /** Set when every meter in scope has "no data". */
  noData: NoDataInfo | null;
  /** True when no meter in scope has ever reported (then no percentage can be given). */
  siteNeverReported: boolean;
}

/**
 * Per-meter measured window for [from, to), and the "no data" verdicts per meter and for the whole scope.
 * - A meter is measured from max(window start, its first reading, its enabled_at): time before it was (re)enabled is
 *   not counted missing (owner answer 41). `siteFirst` is the earliest first reading in scope.
 * - Nobody has reported: "collecting" for 15 minutes after waiting began (the collector's first start, or the meter's
 *   enabled_at if later; the earliest such time in scope). After that: "no data", with the cause (no recent collector
 *   heartbeat = collector not connected (PC/network); a heartbeat = collector running, no meter replies).
 * - The scope as a whole has under 10 minutes of history: everyone is collecting.
 * - A meter with under 10 minutes of its own history is collecting.
 * - A meter turned on less than 15 minutes ago with no good reading yet is collecting (the grace ends at 15 minutes or
 *   at its first good reading). After that, a meter that never reported counts as missing (measured from its
 *   enabled_at, or the whole window if that is not known) and shows "no data".
 * - A working meter with no good reading for over 15 minutes shows "no data" since its last good reading, and keeps
 *   its percentage (the outage lowers it). Only judged for a live window (one that ends at about now).
 * - The scope has "no data" when every meter in it has.
 * "Now" for a past window is the window end, so a window that ends before collection started stays "collecting".
 */
export function healthWindows(i: HealthWindowInput): HealthWindows {
  const { from, to } = i;
  const full = minutesInRange(from, to);
  const need = Math.min(MIN_HISTORY_MINUTES, full);
  const clip = (t: Date) => minutesInRange(t > from ? t : from, to);
  const ref = Math.min(i.now, to.getTime());
  const live = i.now - to.getTime() <= LIVE_WITHIN_MINUTES * MINUTE_MS;
  const graceMs = NO_DATA_AFTER_MINUTES * MINUTE_MS;
  const lookbackMs = NO_DATA_LOOKBACK_DAYS * 86_400_000;
  const byDevice = new Map<string, DeviceWindow>();
  const collecting = (minutes = 0): DeviceWindow => ({ minutes, collecting: true, noData: null });
  const siteFirst = earliest(i.devices.flatMap((d) => (d.first ? [d.first] : [])));
  const collectorStart =
    i.collector?.firstStartedAt?.getTime() ?? i.processStartedAt ?? PROCESS_STARTED_AT;
  const age = i.collector?.ageSeconds;
  const cause: NoDataCause =
    age !== null && age !== undefined && age <= COLLECTOR_ALIVE_S
      ? 'no_meter_replies'
      : 'collector_not_connected';
  /** When waiting for a first reading began for this meter. */
  const waitStart = (d: HealthDevice) => Math.max(collectorStart, d.enabledAt?.getTime() ?? 0);
  const noData = (since: number): NoDataInfo => ({
    since: new Date(since),
    cause,
    ...(ref - since > lookbackMs ? { overLookback: true } : {}),
  });
  const siteNoData = (never: boolean): NoDataInfo | null => {
    const infos = [...byDevice.values()].map((w) => w.noData);
    if (infos.length === 0 || infos.some((n) => n === null)) return null;
    const times = infos.map((n) => n!.since.getTime());
    // never reported: the earliest wait start in scope; stopped: the latest last reading (nothing since then)
    return noData(never ? Math.min(...times) : Math.max(...times));
  };

  if (siteFirst === null) {
    // a past report period (not live) on a site that never reported: nothing was collected, nothing to judge
    if (!live) {
      for (const d of i.devices) byDevice.set(d.id, collecting());
      return { byDevice, noData: null, siteNeverReported: true };
    }
    const since = i.devices.length ? Math.min(...i.devices.map(waitStart)) : collectorStart;
    if (ref - since < graceMs) {
      for (const d of i.devices) byDevice.set(d.id, collecting());
      return { byDevice, noData: null, siteNeverReported: true };
    }
    for (const d of i.devices) {
      const inGrace = ref - waitStart(d) < graceMs;
      byDevice.set(
        d.id,
        inGrace
          ? collecting()
          : {
              minutes: d.enabledAt ? clip(d.enabledAt) : full,
              collecting: false,
              noData: noData(waitStart(d)),
            },
      );
    }
    return { byDevice, noData: siteNoData(true), siteNeverReported: true };
  }

  const allCollecting = clip(siteFirst) < need;
  for (const d of i.devices) {
    const inGrace = !!d.enabledAt && ref - d.enabledAt.getTime() < graceMs && d.goodSlots === 0;
    if (allCollecting || inGrace) {
      byDevice.set(d.id, collecting(d.first && !allCollecting ? clip(d.first) : 0));
      continue;
    }
    if (!d.first) {
      byDevice.set(d.id, {
        minutes: d.enabledAt ? clip(d.enabledAt) : full,
        collecting: false,
        noData: live ? noData(waitStart(d)) : null,
      });
      continue;
    }
    const start = d.enabledAt && d.enabledAt > d.first ? d.enabledAt : d.first;
    const minutes = clip(start);
    if (minutes < need) {
      byDevice.set(d.id, collecting(minutes));
      continue;
    }
    const last = d.lastGood?.getTime() ?? null;
    const stopped = live && (last === null ? ref - waitStart(d) > graceMs : ref - last > graceMs);
    // Nothing good stored: if even its first reading is older than the horizon, nothing is known inside it.
    const oldest = Math.min(d.first.getTime(), waitStart(d));
    const since = last ?? (ref - oldest > lookbackMs ? oldest : waitStart(d));
    byDevice.set(d.id, { minutes, collecting: false, noData: stopped ? noData(since) : null });
  }
  return { byDevice, noData: siteNoData(false), siteNeverReported: false };
}

export function earliest(dates: Iterable<Date>): Date | null {
  let best: Date | null = null;
  for (const d of dates) if (best === null || d < best) best = d;
  return best;
}
