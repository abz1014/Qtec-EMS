import { pdfText } from '../../../test/pdf-text';
import { mockupModel } from '../report.fixtures';

// svg-to-pdfkit throws: the chart is dropped with a note and the file is still made.
jest.mock('svg-to-pdfkit', () => ({
  __esModule: true,
  default: () => {
    throw new Error('boom');
  },
}));

import { renderPdf } from './pdf';

describe('pdf when the chart fails', () => {
  it('still makes the file, with the table, and a note that the chart was dropped', async () => {
    const buf = await renderPdf(mockupModel(), { compress: false });
    expect(buf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    const lines = pdfText(buf).pages.join('\n').split('\n');
    expect(lines).toContain('Total');
    expect(lines).toContain('Meter B had a gap on 2 Dec.');
    expect(lines).toContain('The chart could not be drawn; the table has the same data.');
  });
});
