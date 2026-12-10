/** Kiosk mode URL parameters (K4): `?kiosk=1`, optional `rotate=<ids>` and `every=<seconds>`. */

export const KIOSK_EVERY_MIN_S = 30;
export const KIOSK_EVERY_MAX_S = 600;
export const KIOSK_EVERY_DEFAULT_S = 60;

/**
 * How often the heartbeat asks the API who is signed in. Automatic dashboard refreshes no longer keep a
 * session alive (the API ignores them for the idle timer), so a wall screen must check in itself. The idle
 * limit can be set as low as 5 minutes and the API records activity at most once a minute, so the screen
 * checks in at once and then every 2 minutes. Every signed-in role does this.
 */
export const KIOSK_HEARTBEAT_MS = 2 * 60_000;
/** A dashboard that failed to load is asked for again this often while in kiosk mode. */
export const KIOSK_RETRY_MS = 30_000;
/** The cursor hides after this long without mouse or key activity. */
export const KIOSK_CURSOR_HIDE_MS = 5000;

const KIOSK_KEYS = ['kiosk', 'rotate', 'every'] as const;
const ID = /^[a-z0-9][a-z0-9-]*$/i;

export interface KioskParams {
  active: boolean;
  /** Dashboards to cycle through, as `folder/item` paths. Bare ids use the current folder. */
  rotate: string[];
  /** Seconds between dashboards, after clamping. */
  every: number;
  /** Set when `every` was changed, or rotate entries were dropped or too few to rotate. */
  note: string | null;
}

export function parseKiosk(search: string): KioskParams {
  const q = new URLSearchParams(search);
  const active = q.get('kiosk') === '1';
  const asked = (q.get('rotate') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '');
  const rotate = asked.filter((s) => {
    const parts = s.split('/');
    return parts.length <= 2 && parts.every((p) => ID.test(p));
  });
  const notes: string[] = [];
  if (asked.length > 0) {
    if (rotate.length < asked.length) {
      notes.push(`${asked.length - rotate.length} rotate entries were not valid and were ignored.`);
    }
    if (rotate.length < 2) notes.push('Rotation needs at least 2 dashboards; showing this one.');
  }
  const raw = q.get('every');
  let every = KIOSK_EVERY_DEFAULT_S;
  if (raw !== null) {
    const n = Number(raw);
    if (!Number.isFinite(n) || raw.trim() === '') {
      notes.push(`Rotation interval "${raw}" is not a number; using ${KIOSK_EVERY_DEFAULT_S} s.`);
    } else {
      const rounded = Math.round(n);
      every = Math.min(KIOSK_EVERY_MAX_S, Math.max(KIOSK_EVERY_MIN_S, rounded));
      if (every !== rounded) {
        notes.push(
          `Rotation interval ${raw} s is outside ${KIOSK_EVERY_MIN_S}-${KIOSK_EVERY_MAX_S}; using ${every} s.`,
        );
      }
    }
  }
  return { active, rotate, every, note: notes.length > 0 ? notes.join(' ') : null };
}

/** The same query string without the kiosk parameters (other parameters stay). */
export function withoutKiosk(search: string): string {
  const q = new URLSearchParams(search);
  for (const k of KIOSK_KEYS) q.delete(k);
  const s = q.toString();
  return s ? `?${s}` : '';
}

/** Resolve a rotate entry to a dashboard path. */
export function rotatePath(entry: string, folder: string): string {
  return entry.includes('/') ? `/dashboards/${entry}` : `/dashboards/${folder}/${entry}`;
}

/**
 * The dashboards to cycle through. A bare id means "in the folder where kiosk started", so the caller passes
 * that start folder and never the folder of the dashboard on screen (which changes during a rotation).
 */
export function rotateList(entries: readonly string[], startFolder: string): string[] {
  return entries.map((e) => rotatePath(e, startFolder));
}
