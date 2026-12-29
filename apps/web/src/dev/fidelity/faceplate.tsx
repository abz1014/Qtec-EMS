import {
  MeterFaceplateSvg,
  statusProps,
  type MeterFaceplateProps,
  type PlateSize,
} from '@/design/faceplate';

type Plate = Omit<MeterFaceplateProps, 'size' | 'ghostId'>;

const NOW = new Date('2026-12-29T09:30:00Z'); // 14:30 at the site
const TODAY = '2026-12-29T08:47:00Z';
const OLDER = '2026-12-28T08:47:00Z';

const values = { kw: 412.36, amps: 639.42, kwh: 2884.15, energyLabel: 'This shift' };
const live: Plate = {
  ...values,
  name: 'Spinning',
  state: 'live',
  ...statusProps({ state: 'live' }),
};
const overcurrent = { message: 'Average current high', highCurrent: { value: 848.2, limit: 800 } };
const alarm = (over: Partial<Plate>): Plate => ({
  ...live,
  state: 'alarm',
  priority: 'high',
  alarmRow: 'i',
  kw: 546.5,
  amps: 848.2,
  ...statusProps({ state: 'alarm', alarm: overcurrent }),
  ...over,
});
const lost = (over: Partial<Plate>): Plate => ({
  ...live,
  state: 'lost',
  ...statusProps({ state: 'lost', since: TODAY, now: NOW }),
  ...over,
});

/** Every row of the state table of the faceplate plan, and the edge cases of the digits. */
const STATES: [string, Plate][] = [
  ['Live', live],
  ['Late', { ...live, state: 'late', ...statusProps({ state: 'late' }) }],
  ['Bad value', { ...live, amps: null, notes: 'Current: bad value' }],
  ['No data', lost({})],
  ['No data since yesterday', lost({ ...statusProps({ state: 'lost', since: OLDER, now: NOW }) })],
  ['Never read', { ...live, state: 'never', ...statusProps({ state: 'never' }) }],
  ['Screen not updating', lost({ ...statusProps({ state: 'lost', screenStale: true }) })],
  ['Alarm high', alarm({})],
  [
    'Alarm medium',
    alarm({
      priority: 'medium',
      alarmRow: 'p',
      ...statusProps({ state: 'alarm', alarm: { message: 'Demand above limit' } }),
    }),
  ],
  [
    'Alarm low',
    alarm({
      priority: 'low',
      alarmRow: null,
      ...statusProps({ state: 'alarm', alarm: { message: 'Power factor low' } }),
    }),
  ],
  [
    'Several alarms',
    alarm({ ...statusProps({ state: 'alarm', alarm: { ...overcurrent, others: 2 } }) }),
  ],
  [
    'Acknowledged',
    alarm({
      ...statusProps({ state: 'alarm', alarm: { ...overcurrent, acknowledged: true } }),
    }),
  ],
  [
    'Ended, not acknowledged',
    alarm({
      alarmRow: null,
      ...statusProps({ state: 'alarm', alarm: { ...overcurrent, ended: true } }),
    }),
  ],
  ['Shelved', { ...live, notes: '1 alarm shelved' }],
  ['No data and alarm', lost({ priority: 'high' })],
  ['Retired', { ...live, state: 'retired', ...statusProps({ state: 'retired' }) }],
  [
    'Energy partial',
    { ...live, energyLabel: 'Shift, partial', notes: 'Data for 82 % of this shift' },
  ],
  [
    'Long name and text',
    alarm({ name: 'Ring frame department, north hall, feeder panel number three' }),
  ],
  [
    'Long name, seen +2',
    alarm({
      name: 'Compressor house 2',
      ...statusProps({ state: 'alarm', alarm: { ...overcurrent, acknowledged: true, others: 2 } }),
    }),
  ],
  [
    'Long name, older day',
    lost({ name: 'Compressor house 2', ...statusProps({ state: 'lost', since: OLDER, now: NOW }) }),
  ],
  [
    'Long name, ended',
    alarm({
      name: 'Compressor house 2',
      ...statusProps({ state: 'alarm', alarm: { ...overcurrent, ended: true } }),
    }),
  ],
  ['Chinese and emoji', { ...live, name: '纺纱车间第三号馈电柜西侧总开关' }],
  ['Emoji', { ...live, name: 'Line 🏭🏭🏭👨‍🔧🏭🏭🏭🏭🏭🏭' }],
  ['No name', { ...live, name: '' }],
  ['Negative and very large', { ...live, kw: -546.5, amps: 999999999.9, kwh: 99999999.9 }],
];

const SHOWN: { size: PlateSize; title: string; width: number }[] = [
  { size: 'full', title: 'Full size, 400 px', width: 400 },
  { size: 'diagram', title: 'Diagram size, 240 px', width: 240 },
  { size: 'compact', title: 'Compact size, 149 px (the smallest)', width: 149 },
];

/** Practice page of the meter faceplate: `/__fidelity/faceplate` (mock builds only). */
export default function FaceplatePage() {
  return (
    <div style={{ height: '100%', overflow: 'auto', padding: 16, background: '#fff' }}>
      {SHOWN.map(({ size, title, width }) => (
        <section key={size} data-testid={`fp-${size}`} style={{ marginBottom: 24 }}>
          <h2 style={{ margin: '0 0 8px', fontSize: 16 }}>{title}</h2>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
            {STATES.map(([label, plate]) => (
              <figure key={label} style={{ margin: 0, width }}>
                <MeterFaceplateSvg {...plate} size={size} width={width} />
                <figcaption style={{ fontSize: 11 }}>{label}</figcaption>
              </figure>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
