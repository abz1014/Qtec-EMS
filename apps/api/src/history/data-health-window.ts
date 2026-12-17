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

export interface DeviceWindow {
  /** Minutes this meter is measured over: the window clipped to start at its first reading. */
  minutes: number;
  /** True when too little history exists to judge (no percentage, no alarm). */
  collecting: boolean;
  /** True when nothing has been received for over 15 minutes (no percentage; the alarm check counts it as 0 %). */
  noData: boolean;
}

/** Owner answers 4 and 41 (F-17): how long a site (or a newly enabled meter) may wait for its first reading. */
export const NO_DATA_AFTER_MINUTES = 15;
/** The collector is "connected" while its last heartbeat is younger than this (it beats every 15 s). */
export const COLLECTOR_ALIVE_S = 60;

export type NoDataCause = 'collector_not_connected' | 'no_meter_replies';

/** The words for the cause (owner answer 4). Never "communication lost": that is a live state, not a setup state. */
export const NO_DATA_CAUSE_TEXT: Record<NoDataCause, string> = {
  collector_not_connected: 'Collector not connected (PC/network)',
  no_meter_replies: 'Collector running, no meter replies (RS-485/gateway/setup)',
};

export interface NoDataInfo {
  /** The collector's first start, or the meter's enabled_at if later: when waiting for data began. */
  since: Date;
  cause: NoDataCause;
}

/** Process start: the last-resort "since" when no collector has ever written a heartbeat and no enabled_at is known. */
export const PROCESS_STARTED_AT = Date.now();

export interface HealthDevice {
  id: string;
  /** When the device was last turned on (null/undefined = not known). */
  enabledAt?: Date | null | undefined;
  /** Its first analog reading time (any quality), null/undefined = never. */
  first?: Date | null | undefined;
  /** Good (analog tag, minute) slots in the window. */
  goodSlots: number;
}

export interface HealthWindowInput {
  from: Date;
  to: Date;
  /** Now, ms. */
  now: number;
  devices: readonly HealthDevice[];
  /** The collector's heartbeat (null = it has never written one). */
  collector: { firstStartedAt: Date; ageSeconds: number } | null;
  /** Override for tests. */
  processStartedAt?: number;
}

export interface HealthWindows {
  byDevice: Map<string, DeviceWindow>;
  /** Set when every device is in the "no data" state. */
  noData: NoDataInfo | null;
}

/**
 * Per-meter measured window for [from, to), and the "no data" verdict for the whole scope.
 * - A meter's first reading (any quality) starts its window: coverage is measured only over time the system has been
 *   collecting. `siteFirst` is the earliest first reading in scope (none = nobody has ever reported).
 * - Nobody has reported: "collecting" until 15 minutes after waiting began (the collector's first start, or the
 *   meter's enabled_at if later; the earliest such time in scope). After that it is "no data" with the cause: no
 *   recent collector heartbeat = collector not connected (PC/network), a heartbeat = collector running, no meter
 *   replies (RS-485/gateway/setup). The alarm check counts it as 0 %.
 * - The scope as a whole has under 10 minutes of history: everyone is collecting.
 * - A meter with a first reading is measured from max(from, first); under 10 minutes of its own history is collecting.
 * - Owner answer 41: a meter turned on less than 15 minutes ago, with no good reading yet, is collecting (the grace
 *   ends at 15 minutes or at its first good reading, whichever comes first). A meter that never reported in a scope
 *   that has been collecting is, after its grace, measured over the full window (0 %, as before).
 * "Now" for a past window is the window end, so a window that ends before collection started stays "collecting".
 */
export function healthWindows(i: HealthWindowInput): HealthWindows {
  const { from, to } = i;
  const full = minutesInRange(from, to);
  const need = Math.min(MIN_HISTORY_MINUTES, full);
  const clip = (t: Date) => minutesInRange(t > from ? t : from, to);
  const ref = Math.min(i.now, to.getTime());
  const graceMs = NO_DATA_AFTER_MINUTES * MINUTE_MS;
  const byDevice = new Map<string, DeviceWindow>();
  const collecting = (minutes = 0): DeviceWindow => ({ minutes, collecting: true, noData: false });
  const siteFirst = earliest(i.devices.flatMap((d) => (d.first ? [d.first] : [])));

  if (siteFirst === null) {
    const collectorStart =
      i.collector?.firstStartedAt.getTime() ?? i.processStartedAt ?? PROCESS_STARTED_AT;
    const starts = i.devices.map((d) => Math.max(collectorStart, d.enabledAt?.getTime() ?? 0));
    const since = starts.length ? Math.min(...starts) : collectorStart;
    if (ref - since < graceMs) {
      for (const d of i.devices) byDevice.set(d.id, collecting());
      return { byDevice, noData: null };
    }
    for (const d of i.devices)
      byDevice.set(d.id, { minutes: full, collecting: false, noData: true });
    const connected = i.collector !== null && i.collector.ageSeconds <= COLLECTOR_ALIVE_S;
    return {
      byDevice,
      noData: {
        since: new Date(since),
        cause: connected ? 'no_meter_replies' : 'collector_not_connected',
      },
    };
  }

  const allCollecting = clip(siteFirst) < need;
  for (const d of i.devices) {
    const inGrace = !!d.enabledAt && ref - d.enabledAt.getTime() < graceMs && d.goodSlots === 0;
    if (allCollecting) byDevice.set(d.id, collecting());
    else if (!d.first)
      byDevice.set(
        d.id,
        inGrace ? collecting() : { minutes: full, collecting: false, noData: false },
      );
    else {
      const minutes = clip(d.first);
      byDevice.set(
        d.id,
        minutes < need || inGrace
          ? collecting(minutes)
          : { minutes, collecting: false, noData: false },
      );
    }
  }
  return { byDevice, noData: null };
}

export function earliest(dates: Iterable<Date>): Date | null {
  let best: Date | null = null;
  for (const d of dates) if (best === null || d < best) best = d;
  return best;
}
