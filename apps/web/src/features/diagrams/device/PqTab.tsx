import { Panel } from '@/design';
import { Val } from './Kpi';
import { TAG_LABELS, phaseBalance, usable, type Readings } from './readings';

interface PqGroup {
  id: string;
  title: string;
  /** Candidate tag keys; only those the meter's template provides are shown. */
  keys: string[];
  digits: number;
  unit: string;
}

/** Power-quality tags a template may provide. Meter-agnostic: absent tags are reported, never faked. */
export const PQ_GROUPS: PqGroup[] = [
  {
    id: 'thd',
    title: 'Harmonic distortion (THD)',
    keys: [
      'thd_v_an',
      'thd_v_bn',
      'thd_v_cn',
      'thd_v_avg',
      'thd_i_a',
      'thd_i_b',
      'thd_i_c',
      'thd_i_avg',
    ],
    digits: 1,
    unit: '%',
  },
  {
    id: 'unbalance',
    title: 'Unbalance',
    keys: ['v_unbalance', 'i_unbalance'],
    digits: 1,
    unit: '%',
  },
  {
    id: 'pf',
    title: 'Power factor and displacement',
    keys: ['pf_total', 'pf_a', 'pf_b', 'pf_c', 'pf_disp', 'dpf_total'],
    digits: 3,
    unit: '',
  },
  { id: 'freq', title: 'Frequency', keys: ['freq'], digits: 2, unit: 'Hz' },
];

const LABELS: Record<string, string> = {
  ...TAG_LABELS,
  thd_v_an: 'Voltage THD L1',
  thd_v_bn: 'Voltage THD L2',
  thd_v_cn: 'Voltage THD L3',
  thd_v_avg: 'Voltage THD average',
  thd_i_a: 'Current THD L1',
  thd_i_b: 'Current THD L2',
  thd_i_c: 'Current THD L3',
  thd_i_avg: 'Current THD average',
  v_unbalance: 'Voltage unbalance',
  i_unbalance: 'Current unbalance',
  pf_a: 'Power factor L1',
  pf_b: 'Power factor L2',
  pf_c: 'Power factor L3',
  pf_disp: 'Displacement power factor',
  dpf_total: 'Displacement power factor',
};

export function PqTab({ readings, offline }: { readings: Readings; offline: boolean }) {
  const phases = (keys: string[], labels: string[]) =>
    phaseBalance(keys.map((key, i) => ({ key, label: labels[i]!, reading: readings[key] })));
  const vBal = phases(['v_an', 'v_bn', 'v_cn'], ['L1', 'L2', 'L3']);
  const iBal = phases(['i_a', 'i_b', 'i_c'], ['L1', 'L2', 'L3']);
  const calc = (b: ReturnType<typeof phases>) =>
    b.unbalancePct !== null && !offline ? b.unbalancePct : null;

  return (
    <div className="mt-3 grid gap-4 md:grid-cols-2">
      {PQ_GROUPS.map((g) => {
        const present = g.keys.filter((k) => k in readings);
        const extra =
          g.id === 'unbalance'
            ? (
                [
                  ['v_unbalance', 'Voltage unbalance (calculated from phase voltages)', calc(vBal)],
                  ['i_unbalance', 'Current unbalance (calculated from phase currents)', calc(iBal)],
                ] as const
              ).filter(([k, , v]) => !present.includes(k) && v !== null)
            : [];
        const empty = present.length === 0 && extra.length === 0;
        return (
          <Panel key={g.id} title={g.title} data-testid={`pq-${g.id}`}>
            {empty ? (
              <p className="text-sm text-[var(--muted)]">
                Not measured by this meter&apos;s template.
              </p>
            ) : (
              <dl className="space-y-2 text-sm">
                {present.map((k) => {
                  const r = readings[k]!;
                  const unit = g.unit || r.unit || '';
                  return (
                    <div key={k} className="flex items-baseline justify-between gap-3">
                      <dt className="text-[var(--muted)]">{LABELS[k] ?? k}</dt>
                      <dd className="font-semibold">
                        <Val
                          value={usable(r)}
                          quality={r.quality}
                          digits={g.digits}
                          unit={unit}
                          offline={offline}
                        />
                      </dd>
                    </div>
                  );
                })}
                {extra.map(([k, label, v]) => (
                  <div key={k} className="flex items-baseline justify-between gap-3">
                    <dt className="text-[var(--muted)]">{label}</dt>
                    <dd className="font-semibold">
                      <Val value={v} quality={0} digits={g.digits} unit={g.unit} />
                    </dd>
                  </div>
                ))}
              </dl>
            )}
          </Panel>
        );
      })}
    </div>
  );
}
