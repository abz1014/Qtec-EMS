import type { HeaderCounts } from './headerCounts';

export const HEADER_PRIORITIES = [
  ['high', 'H', 'High'],
  ['medium', 'M', 'Medium'],
  ['low', 'L', 'Low'],
] as const;

export type HeaderPriority = (typeof HEADER_PRIORITIES)[number][0];

/** Link target of a counter: Active alarms filtered to that priority. */
export const priorityHref = (p: HeaderPriority) => `/alarms/active?priority=${p}`;

/** Most severe priority that has an active alarm, with its count; null when there is none. */
export function worstPriority(c: HeaderCounts | null): { key: HeaderPriority; n: number } | null {
  if (!c) return null;
  for (const [key] of HEADER_PRIORITIES) if (c[key] > 0) return { key, n: c[key] };
  return null;
}

/** Sentence for assistive tech. */
export function countsSentence(c: HeaderCounts | null): string {
  if (!c) return 'Active alarms unknown';
  if (c.high + c.medium + c.low === 0) return 'No active alarms';
  return `Active alarms: ${c.high} high, ${c.medium} medium, ${c.low} low`;
}
