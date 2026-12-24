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
  info: '-',
};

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
  const failed = r.points.filter((p) => p.result === 'fail' || p.result === 'impossible').length;
  const required = r.checks.filter((c) => !c.optional);
  const notRun = required.filter(
    (c) => c.result === 'not_checked' || c.result === 'not_verified',
  ).length;
  const notes: string[] = [];
  for (const why of r.reasons) notes.push(`Failed: ${why}`);
  if (r.stoppedEarly)
    notes.push(`The run stopped early because the meter stopped answering: ${r.stopReason}`);
  if (r.overall === 'incomplete')
    notes.push(
      'Result INCOMPLETE: nothing failed, but at least one required check was not checked or not verified. It is not a pass.',
    );
  for (const c of r.checks) {
    if (c.result === 'not_checked') notes.push(`Not checked: ${c.name}. ${c.detail}`);
    if (c.result === 'not_verified') notes.push(`Not verified: ${c.name}. ${c.detail}`);
    if (c.result === 'warn') notes.push(`Warning: ${c.name}. ${c.detail}`);
    if (c.result === 'not_applicable') notes.push(`Not applicable: ${c.name}. ${c.detail}`);
  }
  notes.push(
    'Limits applied: voltage within +/-10% of nominal, phases within 2%, frequency 49.5 to 50.5 Hz, per-phase kW not negative on an importing feeder, per-phase PF within about 0.1.',
    'Whether CT/PT ratios and wiring mode are correct is for the engineer to confirm against the meter screen and the site drawing.',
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

  const model: ReportModel = {
    title: `Commissioning report: ${r.device.id}`,
    ...(r.missingRegisters.length > 0
      ? {
          banner: `INCOMPLETE: register numbers not configured for: ${r.missingRegisters.join(', ')}`,
        }
      : {}),
    subtitle: `${r.template.vendor} ${r.template.model}, template ${r.template.name}. Result: ${r.overall.toUpperCase()}.`,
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
      { label: 'Result', value: r.overall.toUpperCase(), unit: '' },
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
          [p.limit, p.detail].filter(Boolean).join(' | ') || null,
          `${p.okSamples}/${p.samples}`,
        ]),
      ),
    },
    subTables: [
      {
        title: 'Pass/fail checks',
        headers: ['Check', 'Counts', 'Limit', 'Result', 'Detail'],
        rows: r.checks.map((c) => [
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
  if (r.identity.length > 0)
    model.subTables.push({
      title: 'Meter identity: serial number, CT/PT ratios, wiring mode',
      headers: ['Item', 'Register', 'Value', 'Unit', 'Value on meter screen', 'Read'],
      rows: r.identity.map((p) => withScreen(p, [p.read])),
    });
  else
    notes.push(
      'This meter template lists no serial number, CT/PT ratio or wiring mode register, so none was read. Write them from the meter screen on the sign-off sheet.',
    );
  model.subTables.push({
    title: 'Sign-off',
    headers: ['Role', 'Name', 'Signature', 'Date'],
    rows: [
      [signRole('Engineer', r.signoff.engineerRole), r.signoff.engineer, '', ''],
      [signRole('Client representative', r.signoff.clientRepRole), r.signoff.clientRep, '', ''],
    ],
  });
  return model;
}
