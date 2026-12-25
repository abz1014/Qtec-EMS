import ExcelJS from 'exceljs';
import { renderPdf } from '../render/pdf';
import { renderXlsx } from '../render/xlsx';
import { commissioningModel, parseCommissioningReport } from './commissioning-model';
import { passed, passedChecks, report } from './commissioning.fixtures';
import { pdfText } from '../../../test/pdf-text';

const pdfOf = async (m: ReturnType<typeof commissioningModel>): Promise<string> =>
  pdfText(await renderPdf(m, { compress: false })).pages.join('');

const sheetOf = async (m: ReturnType<typeof commissioningModel>): Promise<unknown[][]> => {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load((await renderXlsx(m)) as unknown as ExcelJS.Buffer);
  const rows: unknown[][] = [];
  wb.getWorksheet('Report')!.eachRow((row) => rows.push((row.values as unknown[]).slice(1)));
  return rows;
};

describe('commissioning report', () => {
  it('parses what the collector writes and refuses anything else', () => {
    expect(parseCommissioningReport(JSON.stringify(report())).device.id).toBe('mtr-1');
    expect(() => parseCommissioningReport('not json')).toThrow(/not JSON/);
    expect(() => parseCommissioningReport(JSON.stringify({ schemaVersion: 2 }))).toThrow(
      /not a commissioning report/,
    );
  });

  it('has the meter-screen column empty, the results, the checks and the sign-off', () => {
    const m = commissioningModel(report());
    expect(m.table.headers).toContain('Value on meter screen');
    const screen = m.table.headers.indexOf('Value on meter screen');
    expect(m.table.rows.every((r) => r[screen] === '')).toBe(true);
    expect(m.table.rows[1]?.[m.table.headers.indexOf('Result')]).toBe('FAIL');
    expect(m.subTables.map((t) => t.title)).toEqual([
      'Pass/fail checks',
      'Meter identity: serial number, CT/PT ratios, wiring mode, model, firmware',
      'Sign-off',
    ]);
    expect(m.subTables[2]?.rows).toEqual([
      ['Max kW set in the EMS: ____________ kW', '(required before signing)', '', ''],
      ['Engineer', 'E. Engineer', '', ''],
      ['Client representative', 'C. Client', '', ''],
    ]);
    expect(m.kpis[0]).toMatchObject({ label: 'Result', value: 'FAIL' });
    expect(m.notes.some((n) => n.startsWith('Not checked: Per-phase kW sign'))).toBe(true);
    expect(m.metaLabels).toMatchObject({ site: 'Meter', period: 'Run' });
    expect(m.table.rows[0]?.[1]).toBe('3028');
  });

  it('shows INCOMPLETE, not-verified and warning results, and the sign-off roles', () => {
    const m = commissioningModel(
      report({
        overall: 'incomplete',
        reasons: [],
        signoff: {
          engineer: 'E. Engineer',
          engineerRole: 'Site engineer',
          clientRep: 'C. Client',
          clientRepRole: '',
        },
        checks: [
          {
            name: 'Per-phase kW sign',
            limit: 'x',
            result: 'not_verified',
            detail: 'not verified (no load)',
            optional: false,
          },
          {
            name: 'Current THD',
            limit: 'y',
            result: 'warn',
            detail: '1 point(s) above 100 %',
            optional: true,
          },
        ],
      }),
    );
    expect(m.kpis[0]).toMatchObject({ label: 'Result', value: 'INCOMPLETE' });
    expect(m.notes.some((n) => n.startsWith('Result INCOMPLETE'))).toBe(true);
    expect(m.notes).toContain('Not verified: Per-phase kW sign. not verified (no load)');
    expect(m.notes.some((n) => n.startsWith('Warning: Current THD'))).toBe(true);
    expect(m.kpis[2]).toMatchObject({ value: '1' });
    expect(m.subTables[0]?.rows.map((r) => r[3])).toEqual(['NOT VERIFIED', 'WARNING']);
    expect(m.subTables[m.subTables.length - 1]?.rows).toEqual([
      ['Max kW set in the EMS: ____________ kW', '(required before signing)', '', ''],
      ['Engineer: Site engineer', 'E. Engineer', '', ''],
      ['Client representative', 'C. Client', '', ''],
    ]);
  });

  it('does not count optional checks as not run, and shows THD at light load as not applicable', () => {
    const m = commissioningModel(
      report({
        overall: 'pass',
        reasons: [],
        points: [report().points[0]!],
        checks: [
          {
            name: 'Current THD',
            limit: 'y',
            result: 'not_applicable',
            detail: 'not applicable (light load)',
            optional: true,
          },
          {
            name: 'Voltage THD level',
            limit: 'no limit',
            result: 'not_checked',
            detail: '',
            optional: true,
          },
          ...passedChecks(),
        ],
      }),
    );
    expect(m.kpis[0]).toMatchObject({ value: 'PASS' });
    expect(m.kpis[2]).toMatchObject({ value: '0', unit: 'of 11' });
    expect(m.notes).toContain('Not applicable: Current THD. not applicable (light load)');
    expect(m.subTables[0]?.rows.slice(0, 3).map((r) => [r[1], r[3]])).toEqual([
      ['optional', 'NOT APPLICABLE'],
      ['optional', 'NOT CHECKED'],
      ['required', 'PASS'],
    ]);
  });

  it('has the missing-register line at the top only when registers are missing', async () => {
    expect(commissioningModel(report()).banner).toBeUndefined();
    const m = commissioningModel(report({ missingRegisters: ['serial number', 'wiring mode'] }));
    const line = 'INCOMPLETE: register numbers not configured for: serial number, wiring mode';
    expect(m.banner).toBe(line);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await renderXlsx(m)) as unknown as ExcelJS.Buffer);
    const ws = wb.getWorksheet('Report') as ExcelJS.Worksheet;
    expect(ws.getRow(2).getCell(1).value).toBe(line);
    expect((await renderPdf(m)).subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('reads a JSON file without the sign-off roles (older collector) as empty roles', () => {
    const j = JSON.parse(JSON.stringify(report()));
    delete j.signoff.engineerRole;
    delete j.signoff.clientRepRole;
    expect(parseCommissioningReport(JSON.stringify(j)).signoff.engineerRole).toBe('');
  });

  it('says so when the template has no identity registers', () => {
    const m = commissioningModel(report({ identity: [] }));
    expect(m.subTables.map((t) => t.title)).toContain(
      'Meter identity: serial number, CT/PT ratios, wiring mode, model, firmware',
    );
    expect(m.notes.some((n) => n.includes('lists no serial number'))).toBe(true);
    expect(m.notes.join(' ')).toContain(
      'Write them from the meter screen in the meter identity table.',
    );
  });

  it('renders a PDF and an Excel file; a formula-like name stays text', async () => {
    const r = report();
    r.device.name = '=HYPERLINK("http://x")';
    const m = commissioningModel(r);
    const pdf = await renderPdf(m);
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await renderXlsx(m)) as unknown as ExcelJS.Buffer);
    const ws = wb.getWorksheet('Report') as ExcelJS.Worksheet;
    const labels: unknown[] = [];
    ws.eachRow((row) => labels.push(row.getCell(1).value));
    expect(labels).toContain('Run');
    expect(labels).toContain('Sign-off');
    expect(labels).toContain('Client representative');
  });
});

describe('a file that says PASS is checked before PASS is printed', () => {
  const result = (r: ReturnType<typeof report>): unknown => commissioningModel(r).kpis[0]?.value;
  const withCheck = (result: 'not_checked' | 'not_verified' | 'fail') =>
    passedChecks().map((c) => (c.name === 'Frequency' ? { ...c, result } : c));
  const base = passed().points[0]!;

  it('keeps a real PASS', () => {
    const m = commissioningModel(passed());
    expect(m.kpis[0]?.value).toBe('PASS');
    expect(m.notes.join(' ')).not.toContain('The file says PASS');
  });

  it('shows INCOMPLETE for a required check not checked or not verified, or absent', async () => {
    expect(result(passed({ checks: withCheck('not_checked') }))).toBe('INCOMPLETE');
    expect(result(passed({ checks: withCheck('not_verified') }))).toBe('INCOMPLETE');
    expect(result(passed({ missingRegisters: ['wiring mode'] }))).toBe('INCOMPLETE');
    // An older collector (same schema version 1) had no identity checks at all.
    const old = passed({
      checks: passedChecks().filter((c) => !/Serial|ratio|Wiring/.test(c.name)),
    });
    const m = commissioningModel(old);
    expect(m.kpis[0]?.value).toBe('INCOMPLETE');
    expect(m.subtitle).toContain('Result: INCOMPLETE');
    expect(m.kpis[2]).toMatchObject({ value: '3', unit: 'of 11' });
    expect(m.notes.join(' ')).toContain('The file says PASS');
    expect(m.notes.some((n) => n.startsWith('Not checked: Wiring mode'))).toBe(true);
    expect(await pdfOf(m)).not.toMatch(/Result: PASS/);
  });

  it('shows FAIL for a failed check, a failed point or failed reads', () => {
    expect(result(passed({ checks: withCheck('fail') }))).toBe('FAIL');
    expect(result(passed({ points: [{ ...base, result: 'fail' }] }))).toBe('FAIL');
    expect(result(passed({ points: [{ ...base, result: 'impossible' }] }))).toBe('FAIL');
    expect(result(passed({ points: [{ ...base, okSamples: 0 }] }))).toBe('FAIL');
    expect(result(passed({ readsOk: false }))).toBe('FAIL');
    expect(result(passed({ stoppedEarly: true }))).toBe('FAIL');
    const block = { ...passed().blocks[0]!, read: 'timeout' };
    expect(result(passed({ blocks: [block] }))).toBe('FAIL');
  });
});

describe('only a full pass is printed as PASS', () => {
  const result = (over: Partial<ReturnType<typeof report>>): unknown =>
    commissioningModel(passed(over)).kpis[0]?.value;
  const freq = (over: object) =>
    passedChecks().map((c) => (c.name === 'Frequency' ? { ...c, ...over } : c));
  const id = passed().identity[0]!;

  it('needs every required check to be exactly pass', () => {
    for (const r of ['warn', 'info', 'not_applicable'] as const)
      expect(result({ checks: freq({ result: r }) })).toBe('INCOMPLETE');
    expect(
      result({
        checks: [
          ...passedChecks(),
          { name: 'Communication', limit: '', result: 'info', detail: '', optional: false },
        ],
      }),
    ).toBe('INCOMPLETE');
  });

  it('does not let the file mark a required check optional', () => {
    expect(result({ checks: freq({ optional: true, result: 'fail' }) })).toBe('FAIL');
    expect(result({ checks: freq({ optional: true, result: 'not_verified' }) })).toBe('INCOMPLETE');
  });

  it('needs points, blocks and identity values, all read', () => {
    expect(result({ points: [] })).toBe('INCOMPLETE');
    expect(result({ blocks: [] })).toBe('INCOMPLETE');
    expect(result({ identity: [] })).toBe('INCOMPLETE');
    const p = passed().points[0]!;
    expect(result({ points: [{ ...p, okSamples: 0, samples: 0 }] })).toBe('INCOMPLETE');
    expect(result({ points: [{ ...p, read: 'timeout' }] })).toBe('FAIL');
    expect(result({ identity: [{ ...id, read: 'timeout' }] })).toBe('FAIL');
    expect(result({ identity: [{ ...id, result: 'fail' }] })).toBe('FAIL');
    expect(result({ identity: [{ ...id, quality: 'bad_value' }] })).toBe('INCOMPLETE');
    expect(result({ identity: [{ ...id, value: null, valueText: '' }] })).toBe('INCOMPLETE');
    expect(result({ reasons: ['Frequency: 60 Hz'] })).toBe('FAIL');
    expect(result({ stoppedEarly: true, stopReason: 'no answer' })).toBe('FAIL');
  });

  it('counts a not-verified required check among the checks not run', () => {
    const m = commissioningModel(
      report({
        overall: 'incomplete',
        reasons: [],
        checks: freq({ result: 'not_verified', detail: 'no load' }),
      }),
    );
    expect(m.kpis[2]).toMatchObject({ value: '1', unit: 'of 11' });
    expect(m.notes).toContain('Not verified: Frequency. no load');
  });

  it('says first which points gave no value', () => {
    const p = passed().points[0]!;
    const none = { ...p, key: 'e_act_del', value: null, valueText: '' };
    expect(commissioningModel(passed({ noValue: ['e_act_del', 'p_total'] })).notes[0]).toBe(
      '2 points gave no value: e_act_del, p_total',
    );
    // A file from an older collector has no list.
    expect(commissioningModel(passed({ points: [p, none] })).notes[0]).toBe(
      '1 point gave no value: e_act_del',
    );
    expect(commissioningModel(passed()).notes.join(' ')).not.toContain('gave no value');
    const many = Array.from({ length: 60 }, (_, i) => `point_number_${i}`);
    expect(commissioningModel(passed({ noValue: many })).notes[0]!.length).toBeLessThanOrEqual(500);
  });

  it('prints an exponent serial number of an older file as the number', () => {
    const id = passed().identity[0]!;
    const serial = (value: number, valueText: string): unknown =>
      commissioningModel(passed({ identity: [{ ...id, value, valueText }] })).subTables.find((t) =>
        t.title.startsWith('Meter identity'),
      )?.rows[0]?.[2];
    expect(serial(1234567, '1.234567e+06')).toBe('1234567');
    expect(serial(1234567, '1234567')).toBe('1234567');
    expect(serial(5, 'SN-5e2')).toBe('SN-5e2');
    expect(serial(500, '5e2')).toBe('5e2');
  });

  it('says that a 3-wire meter can never pass', () => {
    expect(commissioningModel(passed()).notes).toContain(
      'A 3-wire meter that gives no phase-to-neutral values can never reach PASS.',
    );
  });

  it('puts the warnings an engineer acts on into the PDF and Excel files', async () => {
    const m = commissioningModel(report({ overall: 'incomplete', reasons: [] }));
    const wanted = [
      'frequency 49.5 to 50.5 Hz',
      'It is not a pass.',
      'is for the engineer to confirm',
      'a kWh counter that stands still',
      'all three CTs moved by one phase',
    ];
    const pdf = (await pdfOf(m)).replace(/\s+/g, ' '); // long notes wrap
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await renderXlsx(m)) as unknown as ExcelJS.Buffer);
    const excel: unknown[] = []; // the notes have a sheet of their own
    wb.getWorksheet('Notes')!.eachRow((row) => excel.push(...(row.values as unknown[])));
    for (const text of [pdf, excel.join(' ')])
      for (const want of wanted) expect(text).toContain(want);
  });

  it('always has a place for the identity, model and firmware', () => {
    for (const identity of [[], passed().identity]) {
      const t = commissioningModel(passed({ identity })).subTables.find((x) =>
        x.title.startsWith('Meter identity'),
      )!;
      const items = t.rows.map((r) => r[0]);
      expect(items).toEqual(
        expect.arrayContaining(['CT primary', 'Wiring mode', 'Firmware version']),
      );
      expect(items.filter((i) => i === 'Serial number')).toHaveLength(1);
    }
  });

  it('names the site', () => {
    const device = { ...passed().device, siteName: 'Plant A' };
    expect(commissioningModel(passed({ device })).subtitle).toContain('Site: Plant A.');
    expect(commissioningModel(passed()).subtitle).toContain('Site: ____________.');
  });

  const maxKw = 'Max kW set in the EMS: ____________ kW';
  const required = '(required before signing)';

  it('has the Max kW row in the sign-off table, in the PDF and on the Excel sheet', async () => {
    const m = commissioningModel(passed());
    const pdf = (await pdfOf(m)).replace(/\s+/g, ' ');
    const sheet = (await sheetOf(m)).flat().join('\n');
    for (const text of [pdf, sheet]) {
      expect(text).toContain(maxKw);
      expect(text.indexOf(maxKw)).toBeGreaterThan(text.indexOf('Sign-off'));
      expect(text.indexOf(maxKw)).toBeLessThan(text.indexOf('Client representative'));
      expect(text).toContain(required);
    }
  });

  it('cuts no word of the Max kW row beside a 72-character name', async () => {
    const name = 'Muhammad Abdul-Rahman Siddiqui-Qureshi of the Northern Commissioning Co.';
    expect(name).toHaveLength(72);
    const r = passed();
    r.signoff = {
      engineer: name,
      engineerRole: 'Senior commissioning engineer',
      clientRep: name,
      clientRepRole: 'Plant electrical maintenance manager',
    };
    const pdf = await pdfOf(commissioningModel(r));
    expect(pdf).toContain(maxKw);
    expect(pdf).toContain(required);
  });

  it('gives the rows written in by hand a height of 30 points in Excel', async () => {
    const wb = new ExcelJS.Workbook();
    const buf = await renderXlsx(commissioningModel(passed()));
    await wb.xlsx.load(buf as unknown as ExcelJS.Buffer);
    const heights: (number | undefined)[] = [];
    wb.getWorksheet('Report')!.eachRow((row) => {
      const first = String(row.getCell(1).value);
      if (/^(Max kW|Engineer|Client representative)/.test(first)) heights.push(row.height);
    });
    expect(heights).toEqual([30, 30, 30]);
  });

  it('keeps the whole sign-off on one page, whatever stands before it', async () => {
    // The PM5500 template (43 points) with the identity and per-phase PF points, up to 60 more.
    const p = passed().points[0]!;
    const id = passed().identity[0]!;
    const identity = ['serial_number', 'ct_primary', 'ct_secondary', 'vt_primary'].map((key) => ({
      ...id,
      key,
    }));
    const split: string[] = [];
    for (let n = 46; n <= 106; n++) {
      const points = Array.from({ length: n }, (_, i) => ({ ...p, key: `p${i}` }));
      // A line above the tables moves everything by other than whole rows.
      for (const lines of [0, 1, 2]) {
        const m = commissioningModel(passed({ points, identity }));
        if (lines) m.meta.periodNote = Array(lines).fill('A line.').join('\n');
        const pdf = await renderPdf(m, { compress: false });
        const page = pdfText(pdf).pages.find((t) => t.includes(maxKw));
        if (!page?.includes('Sign-off') || !page.includes('Client representative'))
          split.push(`${n} points, ${lines} lines`);
      }
    }
    expect(split).toEqual([]);
  }, 150_000);

  it('never splits a table that is written in by hand, however many rows it has', async () => {
    const p = passed().points[0]!;
    const split: number[] = [];
    for (let n = 1; n <= 40; n++) {
      const m = commissioningModel(passed({ points: Array.from({ length: n }, () => p) }));
      const sign = m.subTables.at(-1)!;
      sign.rows = Array.from({ length: 6 }, (_, i) => [`row-${i}`, '', '', '']);
      const pages = pdfText(await renderPdf(m, { compress: false })).pages;
      if (!pages.some((t) => t.includes('row-0') && t.includes('row-5'))) split.push(n);
    }
    expect(split).toEqual([]);
  }, 60_000);

  it('repeats in the notes what a passing kWh line could not check', () => {
    const detail = 'counter movement not checked: total kW and every phase kW read zero';
    const checks = passedChecks().map((c) =>
      c.name === 'kWh and total kW values' ? { ...c, detail } : c,
    );
    expect(commissioningModel(passed({ checks })).notes).toContain(`kWh counter: ${detail}.`);
    expect(commissioningModel(passed()).notes.join(' ')).not.toContain('kWh counter: counter');
  });

  // Old report files hold a PASS kWh line that the owner's rules 58 and 60 do not allow.
  it.each([
    ['one reading', { samples: 1 }, '', 'one reading only'],
    [
      'a total kW of zero',
      {},
      'counter movement not checked: total kW was zero or negative in reading 1; compare it with the three phases and the meter screen',
      'an older collector did not look at the phases',
    ],
  ])('does not print PASS for an old file with %s', async (_, over, detail, why) => {
    const checks = passedChecks().map((c) =>
      c.name === 'kWh and total kW values' ? { ...c, detail } : c,
    );
    for (const overall of ['pass', 'incomplete'] as const) {
      const m = commissioningModel(passed({ ...over, checks, overall }));
      expect(m.subtitle).toContain('Result: INCOMPLETE');
      const line = m.subTables[0]!.rows.find((r) => r[0] === 'kWh and total kW values');
      expect(line?.[3]).toBe('NOT VERIFIED');
      expect(line?.[4]).toContain(why);
    }
    expect(await pdfOf(commissioningModel(passed({ ...over, checks })))).toContain('INCOMPLETE');
  });

  it('does not print PASS for an old PASS file without the kWh check', () => {
    const old = passedChecks().filter((c) => c.name !== 'kWh and total kW values');
    const m = commissioningModel(passed({ checks: old }));
    expect(m.kpis[0]).toMatchObject({ value: 'INCOMPLETE' });
  });

  it('lists the faults that can pass every check', () => {
    expect(commissioningModel(passed()).notes.join(' ')).toContain(
      'all three CTs moved by one phase',
    );
  });
});

describe('what the report says', () => {
  it('says "All reads worked" No when a read failed', () => {
    expect(commissioningModel(report()).kpis[3]).toMatchObject({ value: 'Yes' });
    expect(commissioningModel(report({ readsOk: false })).kpis[3]).toMatchObject({
      label: 'All reads worked',
      value: 'No',
    });
  });

  it('notes why a run stopped early', () => {
    const m = commissioningModel(report({ stoppedEarly: true, stopReason: 'timeout' }));
    expect(m.notes).toContain('The run stopped early because the meter stopped answering: timeout');
  });

  it('prints the point detail, before the limit, and the low-load reason is readable in the PDF', async () => {
    const reason =
      'not verified (low load): current below 5% of the CT primary; CT polarity and phase order can only be proven under load';
    const p = {
      ...report().points[0]!,
      key: 'p_a',
      result: 'not_verified' as const,
      limit: 'per-phase kW not negative on an importing feeder',
      detail: reason,
    };
    const m = commissioningModel(report({ points: [p] }));
    expect(m.table.rows[0]?.[6]).toBe(`${reason} | ${p.limit}`);
    const text = pdfText(await renderPdf(m, { compress: false })).pages.join('');
    expect(text).toContain('not verified (low load): current below 5%');
  });

  it('prints a serial number without thousands separators, in PDF and Excel', async () => {
    const id = {
      ...report().identity[0]!,
      value: 1234567,
      valueText: '1234567',
    };
    const m = commissioningModel(report({ identity: [id] }));
    const text = await pdfOf(m);
    expect(text).toContain('1234567');
    expect(text).not.toContain('1,234,567');
    const row = (await sheetOf(m)).find((r) => r[0] === 'Serial number');
    expect(row?.[2]).toBe('1234567');
  });

  it('uses the same words as the collector for INFO, WARNING and IMPOSSIBLE VALUE', () => {
    const base = report().points[0]!;
    const m = commissioningModel(
      report({
        points: (['info', 'warn', 'impossible'] as const).map((result) => ({ ...base, result })),
      }),
    );
    expect(m.table.rows.map((r) => r[5])).toEqual(['INFO', 'WARNING', 'IMPOSSIBLE VALUE']);
  });

  it('moves the PDF text down for the banner line, so nothing is printed over it', async () => {
    /** The height on page 1 (from the bottom) of the line that starts with `start`. */
    const yOf = async (m: ReturnType<typeof commissioningModel>, start: string) => {
      const { raw, pages } = pdfText(await renderPdf(m, { compress: false }));
      const i = pages[0]!.split('\n').findIndex((l) => l.startsWith(start));
      const at = [...raw.matchAll(/1 0 0 1 [\d.]+ ([\d.]+) Tm/g)][i];
      return Number(at?.[1]);
    };
    const plain = commissioningModel(report());
    const banner = commissioningModel(report({ missingRegisters: ['wiring mode'] }));
    const below = await yOf(banner, 'Schneider Electric');
    expect((await yOf(banner, 'INCOMPLETE: register')) - below).toBeGreaterThan(10);
    expect((await yOf(plain, 'Schneider Electric')) - below).toBeGreaterThan(10);
  });
});
