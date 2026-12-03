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
