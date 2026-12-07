import { Link } from 'react-router-dom';
import type { HeaderCounts } from './headerCounts';
import { HEADER_PRIORITIES, countsSentence, priorityHref, worstPriority } from './priorities';

/**
 * Phone-width replacement for the three counters (shown by annunciator.css below 720 px): one chip with
 * the worst active priority and its count, or a grey 0 when nothing is active.
 */
export function MobileStatusChip({ counts }: { counts: HeaderCounts | null }) {
  const worst = worstPriority(counts);
  const meta = worst ? HEADER_PRIORITIES.find(([k]) => k === worst.key)! : null;
  const text = meta ? `${meta[1]} ${worst!.n}` : counts ? '0' : '—';
  return (
    <Link
      to={worst ? priorityHref(worst.key) : '/alarms/active'}
      className={`chip tb-alarm-chip ${meta ? `p-${meta[1]}` : 'p-0'}`}
      // WCAG 2.5.3: the accessible name starts with the visible text.
      aria-label={`${text}: ${countsSentence(counts)}`}
      title={countsSentence(counts)}
      data-testid="alarm-chip-mobile"
    >
      {meta ? `${meta[1]} ${worst!.n}` : counts ? '0' : '—'}
    </Link>
  );
}
