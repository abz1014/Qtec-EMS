import {
  Play,
  Power,
  RefreshCw,
  RotateCcw,
  Settings2,
  Split,
  Wifi,
  WifiOff,
  CircleHelp,
  type LucideIcon,
} from 'lucide-react';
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

export function kindMeta(kind: string): KindMeta {
  return (
    KIND_META[kind] ?? {
      label: humanizeKind(kind),
      severity: 'idle',
      icon: CircleHelp,
      hint: 'An event kind this version does not know. Expand to see its detail.',
    }
  );
}

export const SEVERITY_STYLE: Record<
  Severity,
  { text: string; ring: string; bg: string; word: string }
> = {
  bad: { text: 'text-bad', ring: 'border-bad/50', bg: 'bg-bad/10', word: 'Fault' },
  warn: { text: 'text-warn', ring: 'border-warn/50', bg: 'bg-warn/10', word: 'Warning' },
  good: { text: 'text-good', ring: 'border-good/50', bg: 'bg-good/10', word: 'Recovered' },
  info: { text: 'text-info', ring: 'border-info/50', bg: 'bg-info/10', word: 'Info' },
  idle: { text: 'text-dim', ring: 'border-line/60', bg: 'bg-raised/60', word: 'Other' },
};

/** Filter options: known kinds first, then any other kind seen in the data. */
export function kindOptions(seen: Iterable<string>): string[] {
  const extra = [...new Set(seen)].filter((k) => !(k in KIND_META)).sort();
  return [...KNOWN_KINDS, ...extra];
}

/** Concatenate pages, dropping repeats (a refetch can overlap page boundaries). Order is kept. */
export function flattenPages(pages: { items: EventItem[] }[] | undefined): EventItem[] {
  const seen = new Set<string>();
  const out: EventItem[] = [];
  for (const p of pages ?? [])
    for (const e of p.items) {
      if (seen.has(e.id)) continue;
      seen.add(e.id);
      out.push(e);
    }
  return out;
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

/** One-line summary of an event's detail, e.g. "reason: connection · devices: 5". */
export function detailSummary(detail: Record<string, unknown>, max = 3): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(detail)) {
    if (v === null || typeof v === 'object') continue;
    const s = k === 'offline_ms' && typeof v === 'number' ? fmtDurationMs(v) : String(v);
    // paths and long strings are noise in a one-line summary; they live in the expanded view
    if (s.length > 40) continue;
    parts.push(k === 'offline_ms' ? `offline for ${s}` : `${k.replace(/_/g, ' ')}: ${s}`);
    if (parts.length >= max) break;
  }
  return parts.join(', ');
}

export function prettyDetail(detail: Record<string, unknown>): string {
  return JSON.stringify(detail ?? {}, null, 2);
}
