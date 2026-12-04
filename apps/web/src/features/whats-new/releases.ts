import { siteDate } from '@/design/gadget';
import { siteMidnight } from '@/features/energy/model';

export interface Release {
  /** Route and library id: `r-0-3` for version 0.3. */
  id: string;
  ver: string;
  name: string;
  /** Display date, "03 Dec 2026". */
  date: string;
  /** Sort key: the release date at site midnight. */
  at: number;
  tag: string;
  /** Library row name, "Release 0.3 - Dashboards". */
  menu: string;
  items: string[];
}

/**
 * One release note file: a front-matter block (`version`, `name`, `date` as YYYY-MM-DD, `tag`, `short`) and a
 * markdown list, one `- ` line per item. Returns null when the file is not a release note (missing fields).
 */
export function parseRelease(raw: string): Release | null {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(raw.replace(/^\ufeff/, ''));
  if (!m) return null;
  const meta = new Map<string, string>();
  for (const line of m[1]!.split(/\r?\n/)) {
    const k = /^([A-Za-z]+):\s*(.*)$/.exec(line);
    if (k) meta.set(k[1]!, k[2]!.trim());
  }
  const version = meta.get('version');
  const name = meta.get('name');
  const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(meta.get('date') ?? '');
  if (!version || !name || !date) return null;
  const at = siteMidnight(Number(date[1]), Number(date[2]) - 1, Number(date[3]));
  const items = m[2]!
    .split(/\r?\n/)
    .map((l) => /^\s*[-*]\s+(.*\S)\s*$/.exec(l)?.[1])
    .filter((x): x is string => !!x);
  return {
    id: `r-${version.replace(/\./g, '-')}`,
    ver: `v${version}`,
    name,
    date: siteDate(at),
    at,
    tag: meta.get('tag') ?? 'Released',
    menu: `Release ${version} - ${meta.get('short') ?? name}`,
    items,
  };
}

/** Parses release files and lists them latest first (date, then version). Unreadable files are skipped. */
export function loadReleases(files: Record<string, string>): Release[] {
  return Object.values(files)
    .map(parseRelease)
    .filter((r): r is Release => r !== null)
    .sort((a, b) => b.at - a.at || b.ver.localeCompare(a.ver, undefined, { numeric: true }));
}

/** Build-time release notes: `src/content/releases/*.md`, no API. */
const FILES = import.meta.glob('/src/content/releases/*.md', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

export const RELEASES: Release[] = loadReleases(FILES);
