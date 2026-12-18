import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPORT_MAX_RUN_ROWS } from '@qtech-ems/contracts';
import { bigModel, mockupModel } from '../report.fixtures';
import { YIELD_EVERY_ROWS } from '../report.model';
import { renderCsv } from './csv';

describe('CSV renderer', () => {
  it('is byte-equal to the golden file for a mockup-shaped model', async () => {
    const golden = JSON.parse(readFileSync(join(__dirname, 'csv.golden.json'), 'utf8')) as {
      lines: string[];
    };
    const want = Buffer.from('﻿' + golden.lines.map((l) => l + '\r\n').join(''), 'utf8');
    const got = await renderCsv(mockupModel());
    expect(got.equals(want)).toBe(true);
    expect([...got.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  });

  it('puts a leading apostrophe on a text cell that starts like a formula', async () => {
    const m = mockupModel();
    m.table.rows = [['=HYPERLINK("http://x")', '+1', '-2', '@x', '\tx', '\rx', 'a=b']];
    const text = (await renderCsv(m)).toString('utf8');
    const row = text.split('\r\n')[1]!;
    expect(row.startsWith(`"'=HYPERLINK(""http://x"")",'+1,'-2,'@x,'\tx,"'\rx",a=b`)).toBe(true);
  });

  it('leaves numbers untouched (a negative number gets no apostrophe) and writes null as an empty cell', async () => {
    const m = mockupModel();
    m.table.headers = ['a', 'b', 'c'];
    m.table.rows = [[-5, null, 0]];
    delete m.table.totalRow;
    expect((await renderCsv(m)).toString('utf8')).toBe('﻿a,b,c\r\n-5,,0\r\n');
  });

  it('writes NaN and infinite numbers as empty cells', async () => {
    const m = mockupModel();
    m.table.headers = ['a', 'b', 'c'];
    m.table.rows = [[Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]];
    delete m.table.totalRow;
    expect((await renderCsv(m)).toString('utf8')).toBe('﻿a,b,c\r\n,,\r\n');
  });

  it('gives the event loop a turn every 500 rows', async () => {
    const yields = jest.fn(() => Promise.resolve());
    await renderCsv(bigModel(YIELD_EVERY_ROWS * 3 + 1), { yieldToLoop: yields });
    expect(yields).toHaveBeenCalledTimes(3);
  });

  it('stops when the run is aborted', async () => {
    const ac = new AbortController();
    const yields = (): Promise<void> => {
      ac.abort(new Error('stopped'));
      return Promise.resolve();
    };
    await expect(
      renderCsv(bigModel(REPORT_MAX_RUN_ROWS), { signal: ac.signal, yieldToLoop: yields }),
    ).rejects.toThrow('stopped');
  });
});

describe('CSV numbers (owner answer 14)', () => {
  it('writes up to 4 decimals with no display rounding, no trailing zeros and no "-0"', async () => {
    const m = mockupModel();
    m.table.headers = ['a', 'b', 'c', 'd', 'e'];
    m.table.rows = [[33.333333, 1234.5, -0.00001, 0.1 + 0.2, 12]];
    delete m.table.totalRow;
    expect((await renderCsv(m)).toString('utf8')).toBe('﻿a,b,c,d,e\r\n33.3333,1234.5,0,0.3,12\r\n');
  });
});
