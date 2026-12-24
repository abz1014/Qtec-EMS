import {
  DEFAULT_CALENDAR_RULE,
  REPORT_FORMATS,
  REPORT_TEMPLATE_IDS,
  type ReportParams,
} from '@qtech-ems/contracts';
import { REPORT_FILE_NAME, reportFileName, reportPeriodStart } from './report-files';

const START = Date.parse('2026-12-01T00:00:00+05:00');

describe('report file names', () => {
  it('are <slug>-<site date>.<ext> for every template and format', () => {
    for (const t of REPORT_TEMPLATE_IDS)
      for (const f of REPORT_FORMATS) {
        const n = reportFileName(t, START, f);
        expect(n).toMatch(REPORT_FILE_NAME);
        expect(n).toMatch(new RegExp(`-2026-12-01\\.${f}$`));
      }
    expect(reportFileName('energy_usage', START, 'csv')).toBe('energy-usage-2026-12-01.csv');
  });

  it('use the site date, not the UTC date', () => {
    // 2026-11-30 20:00 UTC is 2026-12-01 01:00 in Pakistan
    expect(reportFileName('co2', Date.parse('2026-11-30T20:00:00Z'), 'pdf')).toBe(
      'co2-2026-12-01.pdf',
    );
  });

  it('cannot carry user text: a node named ../x "y".pdf never reaches the name', () => {
    // The only inputs are the template id, the period start and the format.
    const params = {
      template: 'energy_usage',
      sources: [{ kind: 'node', id: '../x "y".pdf' }],
      period: 'custom',
      from: '2026-12-01T00:00:00+05:00',
      to: '2026-12-02T00:00:00+05:00',
      rollup: 'day',
      compare: false,
      includeQuality: false,
      options: { name: '../x "y".pdf' },
    } as ReportParams;
    const n = reportFileName(params.template, reportPeriodStart(params, 0), 'pdf');
    expect(n).toMatch(REPORT_FILE_NAME);
    expect(n).toBe('energy-usage-2026-12-01.pdf');
  });

  it('resolves a preset against the clock', () => {
    const p = { period: 'today' } as ReportParams;
    expect(reportPeriodStart(p, Date.parse('2026-12-09T10:00:00+05:00'))).toBe(
      Date.parse('2026-12-09T00:00:00+05:00'),
    );
  });

  it('names a preset by the production day it starts on (F-1c)', () => {
    const cut = { rules: [DEFAULT_CALENDAR_RULE], timeZone: 'Asia/Karachi' };
    // 03:00 on 10 Dec is still the production day that started on 9 Dec at 06:00
    const at = Date.parse('2026-12-10T03:00:00+05:00');
    const p = { template: 'energy_usage', period: 'today' } as ReportParams;
    expect(reportPeriodStart(p, at, cut)).toBe(Date.parse('2026-12-09T06:00:00+05:00'));
    expect(reportFileName('energy_usage', reportPeriodStart(p, at, cut), 'csv')).toBe(
      'energy-usage-2026-12-09.csv',
    );
    // the Demand report keeps midnight
    const mdi = { template: 'demand_mdi', period: 'today' } as ReportParams;
    expect(reportPeriodStart(mdi, at, cut)).toBe(Date.parse('2026-12-10T00:00:00+05:00'));
  });
});
