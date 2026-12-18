import { fmtOfflineLabel } from '@/shared/lib/time';

/**
 * The one definition of a meter's state, used by the header counter, Diagrams cards, device header,
 * Plant Summary gadgets and the ranking. It comes from the API's overview (online + last good sample)
 * with the live stream's online flag taking precedence.
 *  - online:    answering now.
 *  - comm_fail: has produced readings before, not answering now; `since` is its last good sample
 *               (a stored time, so it is the same on every reload and on every page).
 *  - never:     no reading has ever been stored: nothing is measured, so no energy is shown anywhere.
 */
export type MeterStateKind = 'online' | 'comm_fail' | 'never';

export interface MeterState {
  kind: MeterStateKind;
  online: boolean;
  /** ISO time of the last good sample; null for online and never-connected meters. */
  since: string | null;
  /** "Online", "Comm fail since 06:55" or "Never connected". */
  label: string;
}

export function meterStateOf(online: boolean, lastSeen: string | null | undefined): MeterState {
  if (online) return { kind: 'online', online: true, since: null, label: 'Online' };
  if (!lastSeen) return { kind: 'never', online: false, since: null, label: 'Never connected' };
  return {
    kind: 'comm_fail',
    online: false,
    since: lastSeen,
    label: fmtOfflineLabel(lastSeen),
  };
}

/**
 * How fresh a meter's newest reading is (Trends meter tree, owner decision 2026-12-17). A separate scale on top of
 * `MeterStateKind`: it never changes what `meterStateOf` returns, so no other page changes.
 *  - online:  a reading within the last minute.
 *  - stale:   no reading for 1 to 15 minutes.
 *  - offline: no reading for more than 15 minutes, or never a reading.
 */
export type MeterHealthKind = 'online' | 'stale' | 'offline';

export const HEALTH_ONLINE_MAX_MS = 60_000;
export const HEALTH_STALE_MAX_MS = 15 * 60_000;

export interface MeterHealth {
  kind: MeterHealthKind;
  /** "Online", "Stale: no reading for 5 min", "Offline: no reading for 2 h" or "Offline: never connected". */
  label: string;
}

const ago = (ms: number): string => {
  const min = Math.floor(ms / 60_000);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  return h < 48 ? `${h} h` : `${Math.floor(h / 24)} d`;
};

/**
 * Health from the instant (epoch ms) of the newest reading. A reading exactly 60 s old is still online and one exactly
 * 15 min old is still stale. A reading time in the future (clock skew) counts as online.
 */
export function meterHealthOf(
  newestReadingMs: number | null | undefined,
  now: number,
): MeterHealth {
  if (
    newestReadingMs === null ||
    newestReadingMs === undefined ||
    !Number.isFinite(newestReadingMs)
  )
    return { kind: 'offline', label: 'Offline: never connected' };
  const age = now - newestReadingMs;
  if (age <= HEALTH_ONLINE_MAX_MS) return { kind: 'online', label: 'Online' };
  if (age <= HEALTH_STALE_MAX_MS)
    return { kind: 'stale', label: `Stale: no reading for ${ago(age)}` };
  return { kind: 'offline', label: `Offline: no reading for ${ago(age)}` };
}
