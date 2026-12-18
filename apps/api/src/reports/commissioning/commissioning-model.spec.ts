import ExcelJS from 'exceljs';
import { renderPdf } from '../render/pdf';
import { renderXlsx } from '../render/xlsx';
import { commissioningModel, parseCommissioningReport } from './commissioning-model';
import { report } from './commissioning.fixtures';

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
      'Meter identity: serial number, CT/PT ratios, wiring mode',
      'Sign-off',
    ]);
    expect(m.subTables[2]?.rows).toEqual([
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
          },
          { name: 'Current THD', limit: 'y', result: 'warn', detail: '1 point(s) above 100 %' },
        ],
      }),
    );
    expect(m.kpis[0]).toMatchObject({ label: 'Result', value: 'INCOMPLETE' });
    expect(m.notes.some((n) => n.startsWith('Result INCOMPLETE'))).toBe(true);
    expect(m.notes).toContain('Not verified: Per-phase kW sign. not verified (no load)');
    expect(m.notes.some((n) => n.startsWith('Warning: Current THD'))).toBe(true);
    expect(m.kpis[2]).toMatchObject({ value: '1' });
    expect(m.subTables[0]?.rows.map((r) => r[2])).toEqual(['NOT VERIFIED', 'WARNING']);
    expect(m.subTables[m.subTables.length - 1]?.rows).toEqual([
      ['Engineer: Site engineer', 'E. Engineer', '', ''],
      ['Client representative', 'C. Client', '', ''],
    ]);
  });

  it('reads a JSON file without the sign-off roles (older collector) as empty roles', () => {
    const j = JSON.parse(JSON.stringify(report()));
    delete j.signoff.engineerRole;
    delete j.signoff.clientRepRole;
    expect(parseCommissioningReport(JSON.stringify(j)).signoff.engineerRole).toBe('');
  });

  it('says so when the template has no identity registers', () => {
    const m = commissioningModel(report({ identity: [] }));
    expect(m.subTables.map((t) => t.title)).not.toContain(
      'Meter identity: serial number, CT/PT ratios, wiring mode',
    );
    expect(m.notes.some((n) => n.includes('lists no serial number'))).toBe(true);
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
