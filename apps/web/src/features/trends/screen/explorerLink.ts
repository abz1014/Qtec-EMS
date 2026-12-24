/**
 * Links of the earlier Trends explorer: `/trends/new?n=<tree ids>&p=<preset>&t=<tags>`. They open the same selection;
 * whatever cannot be read is dropped, so the worst case is the route's own question.
 */
import type { Line, View } from './view';

const PRESET_TAGS: Record<string, string[]> = {
  'site-load': ['p_total'],
  'demand-mdi': ['@demand'],
  'energy-meter': ['e_act_del'],
  load: ['p_total'],
  'v-ln': ['v_an', 'v_bn', 'v_cn'],
  'v-ll': ['v_ab', 'v_bc', 'v_ca'],
  current: ['i_a', 'i_b', 'i_c', 'i_n'],
  'pf-reactive': ['pf_total', 'q_total'],
  demand: ['p_dmd_present', 'p_dmd_peak'],
  energy: ['e_act_del'],
  frequency: ['freq'],
};

/** Tags that are one quantity of the sentence. */
export const QUANTITY_OF_TAG: Record<string, string> = {
  p_total: 'power',
  e_act_del: 'energy',
  pf_total: 'pf',
  v_ln_avg: 'voltage',
  i_avg: 'current',
  freq: 'frequency',
};

/** Tag sets that are "each phase of" a quantity. */
const PHASE_SETS: ReadonlyArray<readonly [string, readonly string[]]> = [
  ['voltage', ['v_an', 'v_bn', 'v_cn']],
  ['current', ['i_a', 'i_b', 'i_c', 'i_n']],
  ['current', ['i_a', 'i_b', 'i_c']],
  ['power', ['p_a', 'p_b', 'p_c']],
];

const list = (v: string | null): string[] => [
  ...new Set(
    (v ?? '')
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean),
  ),
];
const SRC = /^[A-Za-z0-9_.-]{1,64}$/;
const TAG = /^~?[A-Za-z0-9_.-]{1,64}$/;

const srcOf = (id: string): string | null => {
  const unplaced = id.startsWith('unassigned:');
  const bare = unplaced ? id.slice('unassigned:'.length) : id;
  if (!SRC.test(bare)) return null;
  return unplaced ? `dev:${bare}` : bare;
};

export const isExplorerLink = (q: URLSearchParams): boolean =>
  q.has('n') || q.has('p') || q.has('t');

/** The parts of a view an explorer link sets. `view` already holds the route's own question. */
export function fromExplorerLink(q: URLSearchParams, view: View): Partial<View> {
  const preset = q.get('p');
  const tags = q.has('t')
    ? list(q.get('t')).filter((t) => TAG.test(t))
    : preset && Object.hasOwn(PRESET_TAGS, preset)
      ? PRESET_TAGS[preset]!
      : [];
  const sources = list(q.get('n')).flatMap((id) => srcOf(id) ?? []);
  const srcs = sources.length ? sources : [view.src];

  let quantity = view.q;
  let phases = view.phases;
  let lineTags: string[] = [''];
  const phaseSet = PHASE_SETS.find(
    ([, set]) => set.length === tags.length && set.every((t) => tags.includes(t)),
  );
  if (preset === 'demand-mdi' && tags.every((t) => t === 'p_total' || t === '@demand')) {
    quantity = 'demand';
  } else if (phaseSet) {
    quantity = phaseSet[0];
    phases = true;
  } else if (tags.length) {
    const named = tags.map((t) => (t === '@demand' ? 'demand' : (QUANTITY_OF_TAG[t] ?? t)));
    quantity = named[0]!;
    lineTags = ['', ...named.slice(1)];
    phases = false;
  }

  const [first, ...others] = srcs;
  const more: Line[] = [];
  for (const src of [first!, ...others])
    for (const [i, t] of lineTags.entries()) {
      if (src === first && i === 0) continue;
      more.push({ src, q: t });
    }
  return {
    src: first!,
    q: quantity,
    phases,
    more: q.has('n') || tags.length ? more.slice(0, 11) : view.more,
    fallback: true,
  };
}
