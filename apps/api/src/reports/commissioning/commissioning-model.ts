import {
  CommissioningReportSchema,
  type CommissioningReport,
  type ReportModel,
} from '@qtech-ems/contracts';

type Cell = string | number | null;
type Result = CommissioningReport['points'][number]['result'];

const RESULT_TEXT: Record<Result, string> = {
  pass: 'PASS',
  fail: 'FAIL',
  impossible: 'IMPOSSIBLE VALUE',
  not_checked: 'NOT CHECKED',
  not_verified: 'NOT VERIFIED',
  not_applicable: 'NOT APPLICABLE',
  warn: 'WARNING',
  info: 'INFO',
};

type Overall = CommissioningReport['overall'];
type ReportCheck = CommissioningReport['checks'][number];

/** The required checks of the owner's list (answer 11), by the collector's names. */
const REQUIRED_CHECKS = [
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
];

/**
 * The kWh line of an older collector that passed what the owner's rules of 25 December do not: a counter
 * read only once (number 60), or not judged because the total kW was zero while the phases were not looked
 * at (number 58). Such a line is not verified.
 */
function kwhLowered(r: CommissioningReport): ReportCheck[] {
  return r.checks.map((c) => {
    if (c.name !== 'kWh and total kW values' || c.result !== 'pass') return c;
    const detail =
      r.samples < 2
        ? 'one reading only: a pass needs at least two; read again with -samples 2 -interval 60s under load'
        : c.detail.includes('zero or negative')
          ? 'an older collector did not look at the phases; run the check again with the current one'
          : '';
    return detail ? { ...c, result: 'not_verified', detail } : c;
  });
}

/**
 * A file that says PASS while its own content says otherwise (an older collector, or an edited file) is
 * never printed as PASS: every required check must be exactly `pass`, with points, identity values and
 * blocks that were all read. The result is only ever lowered.
 */
function checkedResult(r: CommissioningReport): { overall: Overall; checks: ReportCheck[] } {
  const lowered = kwhLowered(r);
  if (r.overall !== 'pass') return { overall: r.overall, checks: lowered };
  // The list above decides what is required, not a flag in the file.
  const own = lowered.map((c) =>
    REQUIRED_CHECKS.includes(c.name) ? { ...c, optional: false } : c,
  );
  const absent: ReportCheck[] = REQUIRED_CHECKS.filter(
    (name) => !own.some((c) => c.name === name),
  ).map((name) => ({
    name,
    limit: '',
    result: 'not_checked',
    detail: 'this report file does not hold the check',
    optional: false,
  }));
  const checks = [...own, ...absent];
  const required = checks.filter((c) => !c.optional);
  const rows = [...r.points, ...r.identity];
  const failed =
    !r.readsOk ||
    r.stoppedEarly ||
    r.reasons.length > 0 ||
    r.blocks.some((b) => b.read !== 'ok') ||
    rows.some(
      (p) =>
        p.read !== 'ok' ||
        p.result === 'fail' ||
        p.result === 'impossible' ||
        p.okSamples < p.samples,
    ) ||
    required.some((c) => c.result === 'fail' || c.result === 'impossible');
  if (failed) return { overall: 'fail', checks };
  const open =
    r.missingRegisters.length > 0 ||
    required.some((c) => c.result !== 'pass') ||
    [r.points, r.identity, r.blocks].some((list) => list.length === 0) ||
    rows.some((p) => p.samples < 1) ||
    r.identity.some((p) => p.quality !== 'good' || (p.value === null && !p.valueText));
  return { overall: open ? 'incomplete' : 'pass', checks };
}

/** "N points gave no value: ..." cut to the length a note may have, or nothing. */
function noValueNote(r: CommissioningReport): string[] {
  // A file from an older collector has no list: a read that worked and holds no value is one.
  const keys =
    r.noValue ?? r.points.filter((p) => p.read === 'ok' && p.value === null).map((p) => p.key);
  if (keys.length === 0) return [];
  const head =
    keys.length === 1 ? '1 point gave no value: ' : `${keys.length} points gave no value: `;
  const all = head + keys.join(', ');
  return [all.length <= 500 ? all : `${all.slice(0, 480)}... (see the table)`];
}

/** The identity rows the engineer fills in by hand when there is no register (answer 132). */
const IDENTITY_WRITE_INS: [key: string, label: string][] = [
  ['serial_number', 'Serial number'],
  ['ct_primary', 'CT primary'],
  ['ct_secondary', 'CT secondary'],
  ['vt_primary', 'VT/PT primary'],
  ['vt_secondary', 'VT/PT secondary'],
  ['wiring_mode', 'Wiring mode'],
  ['', 'Meter model (exact, from the label)'],
  ['', 'Firmware version'],
];

/** Reads the collector's commissioning JSON; throws a message the engineer can act on. */
export function parseCommissioningReport(text: string): CommissioningReport {
  let raw: unknown;
  try {
    raw = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    throw new Error('The file is not JSON. Use the file written by "collector commission -json".');
  }
  const r = CommissioningReportSchema.safeParse(raw);
  if (!r.success) {
    const i = r.error.issues[0];
    throw new Error(
      `This is not a commissioning report of this version (${i?.path.join('.') ?? ''}: ${i?.message ?? 'invalid'}).`,
    );
  }
  return r.data;
}

const signRole = (label: string, role: string): string =>
  role.trim() ? `${label}: ${role.trim()}` : label;

const utc = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
};

/**
 * The commissioning report as a report model, so the existing PDF and Excel renderers make the files.
 * Every limit and result comes from the collector's JSON; nothing is judged here. The column "Value on
 * meter screen" is empty for the engineer to fill in by hand, and the sign-off table has empty cells for
 * the signatures and dates.
 */
export function commissioningModel(r: CommissioningReport): ReportModel {
  const { overall, checks } = checkedResult(r);
  const failed = r.points.filter((p) => p.result === 'fail' || p.result === 'impossible').length;
  const required = checks.filter((c) => !c.optional);
  const notRun = required.filter(
    (c) => c.result === 'not_checked' || c.result === 'not_verified',
  ).length;
  const notes: string[] = noValueNote(r);
  if (overall !== r.overall)
    notes.push(
      `The file says PASS, but what it holds is not a full pass (a required check, a point, an identity value or a read), so the result here is ${overall.toUpperCase()}.`,
    );
  for (const why of r.reasons) notes.push(`Failed: ${why}`);
  if (r.stoppedEarly)
    notes.push(`The run stopped early because the meter stopped answering: ${r.stopReason}`);
  if (overall === 'incomplete')
    notes.push(
      'Result INCOMPLETE: nothing failed, but at least one required check was not checked or not verified. It is not a pass.',
    );
  for (const c of checks) {
    if (c.result === 'not_checked') notes.push(`Not checked: ${c.name}. ${c.detail}`);
    if (c.result === 'not_verified') notes.push(`Not verified: ${c.name}. ${c.detail}`);
    if (c.result === 'warn') notes.push(`Warning: ${c.name}. ${c.detail}`);
    if (c.result === 'not_applicable') notes.push(`Not applicable: ${c.name}. ${c.detail}`);
  }
  notes.push(
    'Limits applied: voltage within +/-10% of nominal, phases within 2%, frequency 49.5 to 50.5 Hz, per-phase kW not negative on an importing feeder, per-phase PF within about 0.1.',
    'Whether the serial number, CT/PT ratios and wiring mode are correct is for the engineer to confirm against the meter screen and the site drawing.',
    "These can pass every check, so look for them by hand: a kWh counter that stands still, has the wrong scale, or counts in 'received' instead of 'delivered' (compare it with the meter screen, twice, under load); all three CTs moved by one phase; a kW scale 1000 times too high; a total kW that does not fit the phases; a current far above the CT primary; a very small kW; a wiring mode code that is not in the maker's list.",
    'A 3-wire meter that gives no phase-to-neutral values can never reach PASS.',
    'Read-only: only Modbus read function codes 3 and 4 were sent. Nothing was written to the meter.',
  );

  const withScreen = (p: CommissioningReport['points'][number], extra: Cell[]): Cell[] => [
    p.label || p.key,
    String(p.register), // text: a register number is not a quantity (no thousands separator)
    p.value,
    p.unit,
    '',
    ...extra,
  ];

  // A PASS line that carries a remark is easy to miss: say it in the notes too.
  const kwh = checks.find((c) => c.name === 'kWh and total kW values');
  if (kwh?.result === 'pass' && kwh.detail) notes.push(`kWh counter: ${kwh.detail}.`);

  const model: ReportModel = {
    title: `Commissioning report: ${r.device.id}`,
    ...(r.missingRegisters.length > 0
      ? {
          banner: `INCOMPLETE: register numbers not configured for: ${r.missingRegisters.join(', ')}`,
        }
      : {}),
    subtitle: `${r.template.vendor} ${r.template.model}, template ${r.template.name}. Site: ${r.device.siteName || '____________'}. Result: ${overall.toUpperCase()}.`,
    generatedAt: r.finishedAt,
    generatedBy: r.signoff.engineer || 'collector commission',
    meta: {
      siteName: r.device.name ? `${r.device.id} (${r.device.name})` : r.device.id,
      sourcesText: `Unit ${r.device.unitId}, ${r.device.connectionType} ${r.device.endpoint}`,
      periodText: `${utc(r.startedAt)} to ${utc(r.finishedAt)}`,
      rollupText: `${r.samples} read(s) per point`,
    },
    metaLabels: { site: 'Meter', sources: 'Connection', period: 'Run', rollup: 'Samples' },
    kpis: [
      { label: 'Result', value: overall.toUpperCase(), unit: '' },
      { label: 'Points failed', value: String(failed), unit: `of ${r.points.length}` },
      {
        label: 'Checks not checked or not verified',
        value: String(notRun),
        unit: `of ${required.length}`,
      },
      { label: 'All reads worked', value: r.readsOk ? 'Yes' : 'No', unit: '' },
    ],
    chart: { kind: 'hbar', categories: [], values: [], unit: '' },
    table: {
      headers: [
        'Point',
        'Register',
        'Value',
        'Unit',
        'Value on meter screen',
        'Result',
        'Limit and detail',
        'Reads OK',
      ],
      rows: r.points.map((p) =>
        withScreen(p, [
          RESULT_TEXT[p.result],
          // The reason first: a PDF cell is one line, and its end is cut.
          [p.detail, p.limit].filter(Boolean).join(' | ') || null,
          `${p.okSamples}/${p.samples}`,
        ]),
      ),
    },
    subTables: [
      {
        title: 'Pass/fail checks',
        headers: ['Check', 'Counts', 'Limit', 'Result', 'Detail'],
        rows: checks.map((c) => [
          c.name,
          c.optional ? 'optional' : 'required',
          c.limit,
          RESULT_TEXT[c.result],
          c.detail || null,
        ]),
      },
    ],
    notes,
  };
  const identity = r.identity.map((p) => {
    const row = withScreen(p, [p.read]);
    // A serial number is a name, not a quantity: text, so it gets no thousands separators.
    // An older collector wrote large serial numbers as "1.234567e+06": print the number then.
    if (p.key === 'serial_number' && p.value !== null)
      row[2] =
        p.valueText && !/^-?\d(\.\d+)?e\+\d{2}$/.test(p.valueText) ? p.valueText : String(p.value);
    return row;
  });
  for (const [key, label] of IDENTITY_WRITE_INS)
    if (!r.identity.some((p) => p.key === key)) identity.push([label, '', null, '', '', '']);
  model.subTables.push({
    title: 'Meter identity: serial number, CT/PT ratios, wiring mode, model, firmware',
    headers: ['Item', 'Register', 'Value', 'Unit', 'Value on meter screen', 'Read'],
    rows: identity,
  });
  if (r.identity.length === 0)
    notes.push(
      'This meter template lists no serial number, CT/PT ratio or wiring mode register, so none was read. Write them from the meter screen in the meter identity table.',
    );
  model.subTables.push({
    title: 'Sign-off',
    headers: ['Role', 'Name', 'Signature', 'Date'],
    writeIn: true,
    rows: [
      // This tool reads no database, so the engineer writes the setting in before signing.
      ['Max kW set in the EMS: ____________ kW', '(required before signing)', '', ''],
      [signRole('Engineer', r.signoff.engineerRole), r.signoff.engineer, '', ''],
      [signRole('Client representative', r.signoff.clientRepRole), r.signoff.clientRep, '', ''],
    ],
  });
  return model;
}
