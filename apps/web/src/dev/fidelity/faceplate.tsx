import {
  fitStatus,
  MeterFaceplateSvg,
  statusProps,
  type MeterFaceplateProps,
  type PlateAlarm,
  type PlateSize,
  type StatusInput,
} from '@/design/faceplate';

type Plate = Omit<MeterFaceplateProps, 'size' | 'ghostId'> & { statusColour?: string };

const NOW = new Date('2026-12-29T09:30:00Z'); // 14:30 at the site
const TODAY = '2026-12-29T08:47:00Z';
const OLDER = '2026-12-28T08:47:00Z';

const values = { kw: 412.36, amps: 639.42, kwh: 2884.15, energyLabel: 'This shift' };
const HIGH_CURRENT: PlateAlarm = {
  message: 'Average current high',
  highCurrent: { value: 848.2, limit: 800 },
  priority: 'high',
  tagKey: 'i_avg',
};
const DEMAND: PlateAlarm = { message: 'Demand above limit', priority: 'medium', tagKey: 'p_total' };
const PF: PlateAlarm = { message: 'Power factor low', priority: 'low', tagKey: 'pf_total' };

/** A plate from the status input, as the diagrams will build it. */
const plate = (input: StatusInput, over: Partial<Plate> = {}): Plate => ({
  ...values,
  name: 'Spinning',
  icon: 'motor',
  ...statusProps({ now: NOW, ...input }),
  ...over,
});
const live = plate({ state: 'live' });
const alarm = (a: Partial<PlateAlarm> = {}, over: Partial<Plate> = {}): Plate =>
  plate({ state: 'alarm', alarm: { ...HIGH_CURRENT, ...a } }, { kw: 546.5, amps: 848.2, ...over });
const other = (a: PlateAlarm): Plate =>
  plate({ state: 'alarm', alarm: a }, { kw: 546.5, amps: 848.2 });
const lost = (input: Partial<StatusInput> = {}, over: Partial<Plate> = {}): Plate =>
  plate({ state: 'lost', since: TODAY, ...input }, over);

/** Every row of the state table of the faceplate plan, and the edge cases of names and digits. */
const STATES: [string, Plate][] = [
  ['Live', live],
  ['Late', plate({ state: 'late' })],
  ['Late with alarm', plate({ state: 'late', alarm: HIGH_CURRENT }, { amps: 848.2 })],
  ['Bad value', { ...live, amps: null, notes: 'Current: bad value' }],
  ['No data', lost()],
  ['No data since yesterday', lost({ since: OLDER })],
  ['No data since last year', lost({ since: '2025-12-28T08:47:00Z' })],
  ['Never read', plate({ state: 'never' })],
  ['Screen not updating', lost({ screenStale: true })],
  ['Alarm high', alarm()],
  ['Alarm medium', other(DEMAND)],
  ['Alarm low', other(PF)],
  ['Several alarms', alarm({ others: 2 })],
  ['Acknowledged', alarm({ acknowledged: true })],
  ['Ended, not acknowledged', alarm({ ended: true })],
  ['Shelved', { ...live, notes: '1 alarm shelved' }],
  ['No data and alarm', lost({ alarm: HIGH_CURRENT })],
  ['Retired', plate({ state: 'retired' })],
  [
    'Energy partial',
    { ...live, energyLabel: 'Shift, partial', notes: 'Data for 82 % of this shift' },
  ],
  ['Long name and text', alarm({}, { name: 'Ring frame department, north hall, feeder no. 12' })],
  ['Long name, seen +2', alarm({ acknowledged: true, others: 2 }, { name: 'Compressor house 2' })],
  ['Long name, older day', lost({ since: OLDER }, { name: 'Compressor house 2' })],
  ['Long name, ended', alarm({ ended: true }, { name: 'Compressor house 2' })],
  ['Panel number', { ...live, name: 'LT-PANEL-01-INCOMER-A' }],
  ['Underscores', { ...live, name: 'Compressor_House_Feeder_2' }],
  ['Arabic script', { ...live, name: 'کمپریسر ہاؤس نمبر دو مغربی جانب فیڈر' }],
  ['Chinese', { ...live, name: '纺纱车间第三号馈电柜西侧总开关' }],
  ['Emoji', { ...live, name: 'Line 🏭🏭🏭👨‍🔧🏭🏭🏭🏭🏭🏭' }],
  ['No name', { ...live, name: '' }],
  ['Seven places', { ...live, icon: 'pump', kw: 123456.7, amps: -12345.6 }],
  ['Nine places', { ...live, icon: 'fan', kw: 99999999.9, amps: 99999999.9, kwh: 99999999.9 }],
  ['Six places', { ...live, kw: 99999.9 }],
  ['Eight places', { ...live, kw: 1234567.8 }],
  ['Seven places, energy only', { ...live, kwh: 123456.7 }],
  ['Negative and very large', { ...live, kw: -546.5, amps: 999999999.9, kwh: 99999999.9 }],
];

const SHOWN: {
  id: string;
  size: PlateSize;
  title: string;
  width: number;
  statusInHeader?: boolean;
}[] = [
  {
    id: 'full',
    size: 'full',
    title: 'Full size, 400 px, status in the header',
    width: 400,
    statusInHeader: true,
  },
  { id: 'diagram', size: 'diagram', title: 'Diagram size, 240 px, status outside', width: 240 },
  {
    id: 'diagram-200',
    size: 'diagram',
    title: 'Diagram size, 200 px, status outside',
    width: 200,
  },
  {
    id: 'compact',
    size: 'compact',
    title: 'Compact size, 149 px (the smallest), status outside',
    width: 149,
  },
];

/** Practice page of the meter faceplate: `/__fidelity/faceplate` (mock builds only). */
export default function FaceplatePage() {
  return (
    <div style={{ height: '100%', overflow: 'auto', padding: 16, background: '#fff' }}>
      {SHOWN.map(({ id, size, title, width, statusInHeader }) => (
        <section key={id} data-testid={`fp-${id}`} style={{ marginBottom: 24 }}>
          <h2 style={{ margin: '0 0 8px', fontSize: 16 }}>{title}</h2>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14 }}>
            {STATES.map(([label, shown]) => (
              <figure key={label} style={{ margin: 0, width }}>
                <MeterFaceplateSvg
                  {...shown}
                  size={size}
                  width={width}
                  statusInHeader={statusInHeader}
                />
                {!statusInHeader && shown.status !== 'Live' && (
                  <div
                    data-part="outside-status"
                    style={{
                      color: shown.statusColour,
                      // the font fitStatus() measures
                      font: "600 11px 'Segoe UI', Arial, sans-serif",
                      textAlign: 'center',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {fitStatus(shown.status, shown.statusShort, 11, width)}
                  </div>
                )}
                <figcaption style={{ fontSize: 10, color: '#8a929c' }}>{label}</figcaption>
              </figure>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
