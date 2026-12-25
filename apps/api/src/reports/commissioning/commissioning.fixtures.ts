import type { CommissioningReport } from '@qtech-ems/contracts';

const point = (over: Partial<CommissioningReport['points'][number]> = {}) => ({
  key: 'v_an',
  label: '',
  register: 3028,
  rawHex: '4366 0000',
  value: 230,
  valueText: '230',
  unit: 'V',
  read: 'ok',
  quality: 'good',
  okSamples: 1,
  samples: 1,
  result: 'pass' as const,
  limit: '207..253 V',
  detail: '',
  verify: true,
  counter: false,
  ...over,
});

export function report(over: Partial<CommissioningReport> = {}): CommissioningReport {
  return {
    schemaVersion: 1,
    device: {
      id: 'mtr-1',
      name: 'Main incomer',
      unitId: 10,
      connection: 'c1',
      connectionType: 'modbus_tcp',
      endpoint: 'host:502',
    },
    template: {
      name: 'schneider_pm5500',
      vendor: 'Schneider Electric',
      model: 'PM5500',
      wordOrder: 'big_endian',
      addressing: 'one_based',
    },
    collector: { version: 'dev', platform: 'x/y' },
    startedAt: '2026-12-18T08:00:00Z',
    finishedAt: '2026-12-18T08:01:00Z',
    samples: 2, // a pass needs two readings of the kWh counter
    overall: 'fail',
    reasons: ['Frequency: 50.6 Hz'],
    missingRegisters: [],
    readsOk: true,
    stoppedEarly: false,
    stopReason: '',
    signoff: {
      engineer: 'E. Engineer',
      engineerRole: '',
      clientRep: 'C. Client',
      clientRepRole: '',
    },
    limits: { nominalVoltageLN: 230, nominalVoltageLL: null, feeder: '' },
    checks: [
      {
        name: 'Frequency',
        limit: '49.5..50.5 Hz',
        result: 'fail',
        detail: '50.6 Hz',
        optional: false,
      },
      {
        name: 'Per-phase kW sign',
        limit: 'x',
        result: 'not_checked',
        detail: 'feeder not given',
        optional: false,
      },
    ],
    identity: [
      point({
        key: 'serial_number',
        label: 'Serial number',
        register: 130,
        unit: '',
        result: 'info',
      }),
    ],
    points: [
      point(),
      point({
        key: 'freq',
        register: 3110,
        value: 50.6,
        unit: 'Hz',
        result: 'fail',
        detail: '50.6 Hz is outside the limit',
      }),
    ],
    blocks: [{ name: 'basic', function: 3, start: 3000, count: 112, read: 'ok' }],
    ...over,
  };
}

/** Every required check of the collector, all passed: what a real PASS file holds. */
export const passedChecks = (): CommissioningReport['checks'] =>
  [
    'Serial number',
    'CT/PT ratio',
    'Wiring mode',
    'Voltage L-N against nominal',
    'Voltage L-L against nominal',
    'Voltage balance L-N',
    'Voltage balance L-L',
    'Frequency',
    'Per-phase kW sign',
    'Per-phase power factor',
    'kWh and total kW values',
  ].map((name) => ({ name, limit: 'x', result: 'pass', detail: '', optional: false }));

/** A file of a run where everything passed. */
export const passed = (over: Partial<CommissioningReport> = {}): CommissioningReport =>
  report({
    overall: 'pass',
    reasons: [],
    checks: passedChecks(),
    points: [point()],
    ...over,
  });
