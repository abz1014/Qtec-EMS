import {
  Play,
  Power,
  RefreshCw,
  RotateCcw,
  Settings2,
  Split,
  TriangleAlert,
  Wifi,
  WifiOff,
  CircleHelp,
  type LucideIcon,
} from 'lucide-react';
import type { ShapeKind } from '@/design';
import type { EventItem } from '@/shared/api/types';
import { SITE_TZ } from '@/shared/lib/time';

export type Severity = 'bad' | 'warn' | 'good' | 'info' | 'idle';

export interface KindMeta {
  label: string;
  severity: Severity;
  icon: LucideIcon;
  /** What happened, in plain words. */
  hint: string;
}

/** Kinds written by the edge collector and API (see edge/collector and db/migrations). */
export const KIND_META: Record<string, KindMeta> = {
  comm_fail: {
    label: 'Communication lost',
    severity: 'bad',
    icon: WifiOff,
    hint: 'The meter stopped answering.',
  },
  comm_restored: {
    label: 'Back online',
    severity: 'good',
    icon: Wifi,
    hint: 'The meter is answering again.',
  },
  partial_read: {
    label: 'Partial read',
    severity: 'warn',
    icon: CircleHelp,
    hint: 'Some registers are not answering while others are. Check the register map or meter template.',
  },
  partial_read_restored: {
    label: 'All registers reading',
    severity: 'good',
    icon: Wifi,
    hint: 'Every register group of the meter answers again.',
  },
  counter_reset: {
    label: 'Counter reset',
    severity: 'warn',
    icon: RotateCcw,
    hint: 'An energy counter went backwards. It is flagged and not counted as a spike.',
  },
  watchdog_restart: {
    label: 'Watchdog restart',
    severity: 'warn',
    icon: RefreshCw,
    hint: 'The collector was restarted by its watchdog.',
  },
  service_start: {
    label: 'Service started',
    severity: 'info',
    icon: Play,
    hint: 'The collector service started.',
  },
  service_stop: {
    label: 'Service stopped',
    severity: 'warn',
    icon: Power,
    hint: 'The collector service stopped.',
  },
  block_split: {
    label: 'Read block split',
    severity: 'info',
    icon: Split,
    hint: 'A register read was split into smaller requests after the device rejected it.',
  },
  config_error: {
    label: 'Configuration error',
    severity: 'warn',
    icon: TriangleAlert,
    hint: 'A meter setting does not fit, so something is not read or saved. Expand to see its detail.',
  },
  config_changed: {
    label: 'Configuration changed',
    severity: 'info',
    icon: Settings2,
    hint: 'The site configuration was changed.',
  },
};

/** Kinds offered in the filter before any have been seen. */
export const KNOWN_KINDS = Object.keys(KIND_META);

export function humanizeKind(kind: string): string {
  const s = kind.replace(/[_-]+/g, ' ').trim();
  return s ? s[0]!.toUpperCase() + s.slice(1) : 'Event';
}

/** A meter that goes offline ends its partial-read warning; that is not an all-clear. */
const PARTIAL_OFFLINE: KindMeta = {
  label: 'Partial read ended: the meter went offline',
  severity: 'info',
  icon: WifiOff,
  hint: 'The warning closed because the meter stopped answering. It does not say the registers read again.',
};

export const isPartialOffline = (e: { kind: string; detail?: Record<string, unknown> | null }) =>
  e.kind === 'partial_read_restored' && e.detail?.['reason'] === 'offline';

/** With `detail`, the text of one event; without, the text of the kind (filters). */
export function kindMeta(kind: string, detail?: Record<string, unknown> | null): KindMeta {
  if (isPartialOffline({ kind, detail })) return PARTIAL_OFFLINE;
  return (
    KIND_META[kind] ?? {
      label: humanizeKind(kind),
      severity: 'idle',
      icon: CircleHelp,
      hint: 'An event kind this version does not know. Expand to see its detail.',
    }
  );
}

/** Shape tone (design primitives) and plain word for each severity. */
export const SEVERITY_STYLE: Record<Severity, { tone: ShapeKind; word: string }> = {
  bad: { tone: 'bad', word: 'Fault' },
  warn: { tone: 'warn', word: 'Warning' },
  good: { tone: 'ok', word: 'Recovered' },
  info: { tone: 'info', word: 'Info' },
  idle: { tone: 'nd', word: 'Other' },
};

/** Filter options: known kinds first, then any other kind seen in the data. */
export function kindOptions(seen: Iterable<string>): string[] {
  const extra = [...new Set(seen)].filter((k) => !(k in KIND_META)).sort();
  return [...KNOWN_KINDS, ...extra];
}

/**
 * Concatenate pages, dropping repeats (a refetch can overlap page boundaries), and return newest first.
 * The sort is stable, so events with the same timestamp keep the order the API gave them.
 */
export function flattenPages(pages: { items: EventItem[] }[] | undefined): EventItem[] {
  const seen = new Set<string>();
  const out: EventItem[] = [];
  for (const p of pages ?? [])
    for (const e of p.items) {
      if (seen.has(e.id)) continue;
      seen.add(e.id);
      out.push(e);
    }
  return out
    .map((e, i) => ({ e, i, t: Date.parse(e.time) }))
    .sort((a, b) => b.t - a.t || a.i - b.i)
    .map((x) => x.e);
}

const dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: SITE_TZ });
/** "2026-12-02" in site time. */
export function siteDay(iso: string): string {
  return dayFmt.format(new Date(iso));
}

export interface DayGroup {
  day: string;
  items: EventItem[];
}

/** Group consecutive events by site-local day, preserving newest-first order. */
export function groupByDay(items: EventItem[]): DayGroup[] {
  const groups: DayGroup[] = [];
  for (const e of items) {
    const day = siteDay(e.time);
    const last = groups[groups.length - 1];
    if (last && last.day === day) last.items.push(e);
    else groups.push({ day, items: [e] });
  }
  return groups;
}

export function dayHeading(day: string, now = Date.now()): string {
  const today = siteDay(new Date(now).toISOString());
  const yesterday = siteDay(new Date(now - 86_400_000).toISOString());
  const long = new Date(`${day}T12:00:00Z`).toLocaleDateString('en-GB', {
    timeZone: 'UTC',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
  if (day === today) return `Today, ${long}`;
  if (day === yesterday) return `Yesterday, ${long}`;
  return long;
}

/** "14:56:14" in site time. */
export function fmtEventTime(iso: string): string {
  return new Date(iso).toLocaleTimeString('en-GB', { timeZone: SITE_TZ, hour12: false });
}

/** "2 Dec 2026, 14:56:14.482 PKT" for the detail panel. */
export function fmtEventExact(iso: string): string {
  const d = new Date(iso);
  const date = d.toLocaleDateString('en-GB', {
    timeZone: SITE_TZ,
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
  const ms = String(d.getUTCMilliseconds()).padStart(3, '0');
  return `${date}, ${fmtEventTime(iso)}.${ms} PKT`;
}

/** "1959" ms -> "2 s", 63000 -> "1 min 3 s", 7500000 -> "2 h 5 min". */
export function fmtDurationMs(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  if (total < 60) return `${total} s`;
  const m = Math.floor(total / 60);
  if (m < 60) return total % 60 ? `${m} min ${total % 60} s` : `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}

const COMM_REASONS: Record<string, { cause: string; action: string }> = {
  timeout: { cause: 'Link timeouts', action: 'Check the gateway cable.' },
  connection: {
    cause: 'Could not connect',
    action: 'Check the gateway is powered on and on the network.',
  },
  gateway: {
    cause: 'The gateway reported an error',
    action: 'Check the gateway and the meter wiring behind it.',
  },
};

export interface EventText {
  /** What happened, in plain words ("Link timeouts"). null when there is nothing more to say. */
  cause: string | null;
  /** What to do about it ("Check the gateway cable."). null when no action is needed. */
  action: string | null;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * The collector's per-meter all-clear after its own start: it only ends a warning the last run left open, so no
 * event list shows it.
 */
export const isHousekeeping = (e: { kind: string; detail?: Record<string, unknown> | null }) =>
  e.kind === 'partial_read_restored' && e.detail?.['start'] === true;

/**
 * Plain-language cause and action for an event. Only whitelisted facts are shown: raw detail
 * (file paths, setting names, internal ids) is never passed through to the screen.
 */
export function describeEvent(kind: string, detail: Record<string, unknown> | null): EventText {
  const d = detail ?? {};
  switch (kind) {
    case 'comm_fail': {
      const r = typeof d.reason === 'string' ? COMM_REASONS[d.reason] : undefined;
      return r ?? { cause: null, action: "Check the meter's power and cable." };
    }
    case 'comm_restored': {
      const s =
        num(d.downtime_s) ?? (num(d.offline_ms) !== null ? num(d.offline_ms)! / 1000 : null);
      return {
        cause: s === null ? null : `Was offline for ${fmtDurationMs(s * 1000)}`,
        action: null,
      };
    }
    case 'counter_reset':
      return {
        cause: 'The meter counter went backwards',
        action: 'Energy around this time is flagged and not counted as a spike.',
      };
    case 'watchdog_restart': {
      const s = num(d.stalled_s);
      return {
        cause: s === null ? null : `The collector was stuck for ${fmtDurationMs(s * 1000)}`,
        action: 'No action needed unless this keeps repeating.',
      };
    }
    case 'service_start': {
      const n = num(d.devices);
      return {
        cause: n === null ? null : `Watching ${n} ${n === 1 ? 'meter' : 'meters'}`,
        action: null,
      };
    }
    case 'service_stop':
      return {
        cause: d.reason === 'shutdown' ? 'Stopped on purpose' : null,
        action: d.reason === 'shutdown' ? null : 'Check the collector computer is running.',
      };
    default:
      return { cause: null, action: null };
  }
}

/** "21:05" in site time. */
export function fmtClock(iso: string): string {
  return new Date(iso).toLocaleTimeString('en-GB', {
    timeZone: SITE_TZ,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export const GROUP_WINDOW_MS = 30 * 60_000;

export interface EventRun {
  key: string;
  kind: string;
  deviceId: string | null;
  /** Newest first, like the input. */
  items: EventItem[];
}

/**
 * Collapse consecutive events of the same kind and device into one run while each neighbour is
 * within `windowMs` of the next. Order is kept; a run of one is an ordinary event.
 */
export function groupRuns(items: EventItem[], windowMs = GROUP_WINDOW_MS): EventRun[] {
  const runs: EventRun[] = [];
  for (const e of items) {
    const last = runs[runs.length - 1];
    const prev = last?.items[last.items.length - 1];
    if (
      last &&
      prev &&
      last.kind === e.kind &&
      last.deviceId === e.deviceId &&
      isPartialOffline(prev) === isPartialOffline(e) &&
      new Date(prev.time).getTime() - new Date(e.time).getTime() <= windowMs
    ) {
      last.items.push(e);
    } else {
      runs.push({ key: e.id, kind: e.kind, deviceId: e.deviceId, items: [e] });
    }
  }
  return runs;
}

export type PeriodKey = 'all' | '1h' | '24h' | '7d';
export const PERIODS: { key: PeriodKey; label: string; ms: number | null }[] = [
  { key: 'all', label: 'All time', ms: null },
  { key: '1h', label: 'Last hour', ms: 3_600_000 },
  { key: '24h', label: 'Last 24 hours', ms: 86_400_000 },
  { key: '7d', label: 'Last 7 days', ms: 7 * 86_400_000 },
];

export function periodCutoff(key: PeriodKey, now: number): number | null {
  const ms = PERIODS.find((p) => p.key === key)?.ms ?? null;
  return ms === null ? null : now - ms;
}
