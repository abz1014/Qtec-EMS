/**
 * Device state and alarm priority -> token, label, shape, hatch flag (Plan B D4 / B4.0).
 * Colours come from tokens.css (mirrors the mockup css/base.css). Shape + label always accompany
 * colour so colour is never the only cue.
 */
import type { ShapeKind } from '../primitives/shapes';

export type DeviceState = 'online' | 'offline' | 'stale' | 'comm-lost' | 'retired' | 'no-data';
export type AlarmPriority = 'high' | 'medium' | 'low' | 'info';

export interface StatusMeta {
  label: string;
  /** CSS custom property for fills and bars (mockup colour). */
  token: string;
  /** Darker token for text next to the glyph. */
  textToken: string;
  /** Glyph colour, >= 3:1 on white (see GLYPH_HEX). */
  glyphToken: string;
  shape: ShapeKind;
  /** True when the item is drawn with the hatch pattern (no reading). */
  hatch: boolean;
  /** Retired devices are hidden from diagrams and counts. */
  hidden: boolean;
  /** Higher is worse; used by `worstStatus`. */
  severity: number;
}

export const DEVICE_STATUS: Record<DeviceState, StatusMeta> = {
  online: {
    label: 'Online',
    token: '--ok',
    textToken: '--ok-text',
    glyphToken: '--ok',
    shape: 'ok',
    hatch: false,
    hidden: false,
    severity: 0,
  },
  stale: {
    label: 'Stale',
    token: '--warn',
    textToken: '--warn-text',
    glyphToken: '--warn-text',
    shape: 'warn',
    hatch: false,
    hidden: false,
    severity: 1,
  },
  'no-data': {
    label: 'No data',
    token: '--nd',
    textToken: '--muted',
    glyphToken: '--nd',
    shape: 'nd',
    hatch: true,
    hidden: false,
    severity: 2,
  },
  offline: {
    label: 'Offline',
    token: '--bad',
    textToken: '--bad-text',
    glyphToken: '--bad',
    shape: 'bad',
    hatch: true,
    hidden: false,
    severity: 3,
  },
  'comm-lost': {
    label: 'No communication',
    token: '--bad',
    textToken: '--bad-text',
    glyphToken: '--bad',
    shape: 'bad',
    hatch: true,
    hidden: false,
    severity: 4,
  },
  retired: {
    label: 'Retired',
    token: '--nd',
    textToken: '--muted',
    glyphToken: '--nd',
    shape: 'nd',
    hatch: false,
    hidden: true,
    severity: -1,
  },
};

export const PRIORITY_STATUS: Record<AlarmPriority, StatusMeta> = {
  high: {
    label: 'High',
    token: '--p-hi',
    textToken: '--bad-text',
    glyphToken: '--p-hi',
    shape: 'bad',
    hatch: false,
    hidden: false,
    severity: 3,
  },
  medium: {
    label: 'Medium',
    token: '--p-med',
    textToken: '--warn-text',
    glyphToken: '--warn-text',
    shape: 'warn',
    hatch: false,
    hidden: false,
    severity: 2,
  },
  low: {
    label: 'Low',
    token: '--p-lo',
    textToken: '--info',
    glyphToken: '--p-lo',
    shape: 'info',
    hatch: false,
    hidden: false,
    severity: 1,
  },
  info: {
    label: 'Info',
    token: '--info',
    textToken: '--info',
    glyphToken: '--info',
    shape: 'info',
    hatch: false,
    hidden: false,
    severity: 0,
  },
};

/** Hex values of the glyph tokens (light theme), checked against tokens.css by a test. */
export const GLYPH_HEX: Record<string, string> = {
  '--ok': '#2e9d63',
  '--warn-text': '#8c5e00',
  '--bad': '#d14b4b',
  '--nd': '#728095',
  '--p-hi': '#da5a5a',
  '--p-lo': '#4f86d9',
  '--info': '#3f82db',
};

const STATE_ALIASES: Record<string, DeviceState> = {
  comm_lost: 'comm-lost',
  commlost: 'comm-lost',
  nodata: 'no-data',
  no_data: 'no-data',
};

/** Unknown or missing state is treated as comm-lost, never as online. */
export function deviceStatus(state: string | null | undefined): StatusMeta {
  const k = (STATE_ALIASES[state ?? ''] ?? state ?? '') as DeviceState;
  return DEVICE_STATUS[k] ?? DEVICE_STATUS['comm-lost'];
}

export function priorityStatus(p: string | null | undefined): StatusMeta {
  return PRIORITY_STATUS[(p ?? 'info') as AlarmPriority] ?? PRIORITY_STATUS.info;
}

/** Worst device state of a set (retired ignored). Empty or all-retired -> 'no-data'. */
export function worstStatus(
  states: ReadonlyArray<DeviceState | string | null | undefined>,
): DeviceState {
  let worst: DeviceState | null = null;
  let sev = -Infinity;
  for (const s of states) {
    const meta = deviceStatus(s);
    if (meta.hidden) continue;
    if (meta.severity > sev) {
      sev = meta.severity;
      worst =
        (Object.keys(DEVICE_STATUS) as DeviceState[]).find((k) => DEVICE_STATUS[k] === meta) ??
        'comm-lost';
    }
  }
  return worst ?? 'no-data';
}

/** Worst alarm priority of a set; null when empty. */
export function worstPriority(ps: ReadonlyArray<AlarmPriority | string>): AlarmPriority | null {
  let worst: AlarmPriority | null = null;
  for (const p of ps) {
    const k = p as AlarmPriority;
    if (!(k in PRIORITY_STATUS)) continue;
    if (!worst || PRIORITY_STATUS[k].severity > PRIORITY_STATUS[worst].severity) worst = k;
  }
  return worst;
}
