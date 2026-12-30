/**
 * The words for an alarm under a plate, where there is little room: the status in full first, then shorter ones made
 * only from stored fields. The full text stays in the alarm box, on hover and for the screen reader.
 */
import { ENERGY_HELD_TEXT } from '@qtech-ems/contracts';
import { outsideWidth, statusForms, type PlateAlarm } from '@/design/faceplate/text';
import { fmtNumber } from '@/shared/lib/format';
import type { LeadingAlarm } from './model';

export type NoteLead = Pick<
  LeadingAlarm,
  | 'message'
  | 'priority'
  | 'ruleType'
  | 'tagKey'
  | 'direction'
  | 'threshold'
  | 'state'
  | 'acknowledged'
> & {
  /** `detail.phase` as stored; without it, and none in the message, the phase is taken from the tag */
  phase?: string | null;
  /** how many counted alarms the meter has */
  count?: number;
  /** a live current above the limit of a current alarm (`plateAlarm`) */
  highCurrent?: PlateAlarm['highCurrent'];
};

const PHASES: Record<string, string> = {
  a: 'L1',
  b: 'L2',
  c: 'L3',
  an: 'L1',
  bn: 'L2',
  cn: 'L3',
  ab: 'L1-L2',
  bc: 'L2-L3',
  ca: 'L3-L1',
};

/** What a tag measures; null for a tag not listed here (nothing is guessed). */
function quantityOf(tag: string | null): string | null {
  if (!tag) return null;
  if (tag === '~v_unbalance') return 'Voltage unbalance';
  if (tag === '~i_unbalance') return 'Current unbalance';
  if (tag.startsWith('thd_v')) return 'Voltage THD';
  if (tag.startsWith('thd_i')) return 'Current THD';
  if (/^v_(an|bn|cn|ab|bc|ca|ln_avg|ll_avg)$/.test(tag)) return 'Voltage';
  if (tag === 'i_n') return 'Neutral current';
  if (/^i_(a|b|c|avg)$/.test(tag)) return 'Current';
  if (/^p_dmd/.test(tag)) return 'Demand';
  if (/^p_(total|a|b|c)$/.test(tag)) return 'Power';
  if (tag === 'q_total') return 'Reactive power';
  if (tag === 's_total') return 'Apparent power';
  if (tag === 'pf_total') return 'Power factor';
  if (tag === 'freq') return 'Frequency';
  return null;
}

/**
 * The phase as the Alarms page has it: the one in the message it shows, else the stored one, else that of the tag.
 * "N" and "avg" are written only by the phase-voltage text there; elsewhere they give no phase, and the tag does not
 * speak against them.
 */
function phaseOf(lead: NoteLead): string {
  const said = /\(phase (L[123]|N|avg)\)/.exec(lead.message)?.[1] ?? lead.phase;
  if (said) return /^L[123]$/.test(said) || lead.ruleType === 'voltage_ln' ? ` ${said}` : '';
  const tag = /^[vi]_([abc]n?|ab|bc|ca)$/.exec(lead.tagKey ?? '')?.[1];
  return tag ? ` ${PHASES[tag]}` : '';
}

/** Short words for what the alarm is about, the fullest first. */
function subjects(lead: NoteLead): string[] {
  const way = lead.direction === 'low' || lead.direction === 'high' ? lead.direction : null;
  // the level of a two-level limit, as the message ends with it
  const level = / \((?:warning|alarm)\)$/.exec(lead.message)?.[0] ?? '';
  const crossed = (what: string, phase = '') => {
    const w = way ? `${what} ${way}` : `${what} alarm`;
    return [`${w}${phase}${level}`, `${w}${phase}`, w];
  };
  switch (lead.ruleType) {
    case 'voltage_ln':
      return crossed('Voltage', phaseOf(lead));
    case 'frequency':
      return crossed('Frequency');
    case 'power_factor':
    case 'pf_min': {
      if (way !== 'low') return crossed('Power factor');
      const below = lead.threshold === null ? [] : [`PF below ${fmtNumber(lead.threshold, 2)}`];
      return ['Power factor low', ...below, 'PF low'];
    }
    case 'demand_mdi':
      return crossed('Demand');
    case 'comm_loss':
      return ['No response'];
    case 'stale':
      return ['Stale data'];
    case 'data_health':
      return ['Data health'];
    case 'counter_reset':
      return ['Counter reset'];
    case 'system':
      // the server adds how many readings wait to the text
      return [lead.message.startsWith(ENERGY_HELD_TEXT) ? 'Energy held' : 'System alarm'];
    default: {
      const what = quantityOf(lead.tagKey);
      if (lead.ruleType === 'rate_of_change')
        return what ? crossed(`${what} rate`, phaseOf(lead)) : ['Rate alarm'];
      return what ? crossed(what, phaseOf(lead)) : crossed('Limit');
    }
  }
}

/**
 * Everything that may be written for this alarm, the widest first. The last one fits the smallest room under any
 * plate; ", seen" and "+2" are dropped only where nothing else fits.
 */
export function alarmNotes(lead: NoteLead): string[] {
  const ended = lead.state !== 'active';
  const others = (lead.count ?? 1) - 1;
  const forms: string[] = statusForms({
    state: 'live',
    alarm: {
      message: lead.message,
      priority: lead.priority,
      acknowledged: lead.acknowledged,
      ended,
      others,
      ...(lead.highCurrent ? { highCurrent: lead.highCurrent } : {}),
    },
  });
  if (!ended) {
    const seen = lead.acknowledged ? ', seen' : '';
    const more = others > 0 ? ` +${others}` : '';
    for (const s of subjects(lead)) forms.push(`${s}${seen}${more}`, `${s}${more}`);
    // no priority word: "Low alarm" would read as a direction, and the badge already shows H, M or L
    forms.push(`Alarm${seen}${more}`, `Alarm${more}`, 'Alarm');
  }
  return narrowing(forms);
}

/**
 * How many lists of words are remembered before the memory is emptied. One list per distinct wording on screen, so far
 * more than the meters of a plant; at about 1 kB each it holds about 1 MB at most.
 */
export const NOTES_KEPT = 1000;
const kept = new Map<string, string[]>();

/**
 * Only what is narrower than the one before can ever be chosen. Measuring costs, and every live update asks again
 * for every meter with an alarm: the answer is remembered by the words measured themselves, which are all it
 * depends on, so it cannot be out of date.
 */
function narrowing(forms: string[]): string[] {
  const key = JSON.stringify(forms);
  let notes = kept.get(key);
  if (!notes) {
    let least = Infinity;
    notes = forms.filter((f, i) => {
      const w = outsideWidth(f, 12);
      if (i > 0 && w >= least) return false;
      least = w;
      return true;
    });
    if (kept.size >= NOTES_KEPT) kept.clear();
    kept.set(key, notes);
  }
  return [...notes];
}
