/** Kiosk mode URL parameters (K4): `?kiosk=1`, optional `rotate=<ids>` and `every=<seconds>`. */

export const KIOSK_EVERY_MIN_S = 30;
export const KIOSK_EVERY_MAX_S = 600;
export const KIOSK_EVERY_DEFAULT_S = 60;

/** Only the viewer role gets the idle heartbeat (the one place to change it). */
export const KIOSK_HEARTBEAT_ROLES: readonly string[] = ['viewer'];
/** How often the heartbeat asks the API who is signed in; well inside the shortest idle limit. */
export const KIOSK_HEARTBEAT_MS = 10 * 60_000;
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
  /** Set when `every` was outside 30-600 and was changed (or was not a number). */
  note: string | null;
}

export function parseKiosk(search: string): KioskParams {
  const q = new URLSearchParams(search);
  const active = q.get('kiosk') === '1';
  const rotate = (q.get('rotate') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => {
      const parts = s.split('/');
      return parts.length <= 2 && parts.every((p) => ID.test(p));
    });
  const raw = q.get('every');
  let every = KIOSK_EVERY_DEFAULT_S;
  let note: string | null = null;
  if (raw !== null) {
    const n = Number(raw);
    if (!Number.isFinite(n) || raw.trim() === '') {
      note = `Rotation interval "${raw}" is not a number; using ${KIOSK_EVERY_DEFAULT_S} s.`;
    } else {
      every = Math.min(KIOSK_EVERY_MAX_S, Math.max(KIOSK_EVERY_MIN_S, Math.round(n)));
      if (every !== n) {
        note = `Rotation interval ${raw} s is outside ${KIOSK_EVERY_MIN_S}-${KIOSK_EVERY_MAX_S}; using ${every} s.`;
      }
    }
  }
  return { active, rotate, every, note };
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
