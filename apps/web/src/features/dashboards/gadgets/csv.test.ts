import { afterEach, describe, expect, it, vi } from 'vitest';
import { csvFileName, downloadCsv, toCsv } from './csv';

describe('toCsv', () => {
  it('writes header and rows with CRLF and quotes commas, quotes and newlines', () => {
    const out = toCsv({
      header: ['Time', 'Device', 'kWh'],
      rows: [
        ['2026-12-02 10:00', 'Feeder, north', 12.5],
        ['2026-12-02 11:00', 'He said "hi"\nbye', 0],
      ],
    });
    expect(out).toBe(
      'Time,Device,kWh\r\n2026-12-02 10:00,"Feeder, north",12.5\r\n2026-12-02 11:00,"He said ""hi""\nbye",0\r\n',
    );
  });

  it('writes missing values as empty cells, never zero', () => {
    expect(toCsv({ header: ['a', 'b', 'c'], rows: [[null, undefined, NaN]] })).toBe(
      'a,b,c\r\n,,\r\n',
    );
  });

  it('keeps negative numbers but neutralises formula-looking text', () => {
    expect(toCsv({ header: ['x'], rows: [[-4.2], ['=SUM(A1)'], ['@cmd'], ['+1']] })).toBe(
      "x\r\n-4.2\r\n'=SUM(A1)\r\n'@cmd\r\n'+1\r\n",
    );
  });

  it('prefixes every formula trigger (= + - @ tab CR), in headers too, and keeps quoting', () => {
    const out = toCsv({
      header: ['=h', 'ok'],
      rows: [
        ['-cmd', '\tx'],
        ['\rx', '=a,b'],
        ['safe', 'a-b'],
      ],
    });
    expect(out).toBe("'=h,ok\r\n'-cmd,'\tx\r\n\"'\rx\",\"'=a,b\"\r\nsafe,a-b\r\n");
  });
});

describe('csvFileName', () => {
  it('slugs the title and appends the date', () => {
    expect(csvFileName('Energy: this week / last week', new Date('2026-12-02T10:00:00Z'))).toBe(
      'energy-this-week-last-week-2026-12-02.csv',
    );
    expect(csvFileName('***', new Date('2026-12-02T10:00:00Z'))).toBe('gadget-2026-12-02.csv');
  });
});

describe('downloadCsv', () => {
  afterEach(() => vi.restoreAllMocks());

  it('creates a UTF-8 blob and clicks a temporary download link', async () => {
    let blob: Blob | undefined;
    URL.createObjectURL = vi.fn((b: Blob) => ((blob = b), 'blob:x'));
    URL.revokeObjectURL = vi.fn();
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      expect(this.download).toBe('a.csv');
      expect(this.href).toBe('blob:x');
    });
    downloadCsv('a.csv', 'h\r\n1\r\n');
    expect(click).toHaveBeenCalledOnce();
    expect(blob?.type).toContain('text/csv');
    const text = await new Promise<string>((res) => {
      const r = new FileReader();
      r.onload = () => res(String(r.result));
      r.readAsText(blob!);
    });
    expect(text.replace(String.fromCharCode(0xfeff), '')).toBe('h\r\n1\r\n');
    expect(blob?.size).toBe(3 + 6); // BOM (3 bytes) + payload
    expect(document.querySelector('a[download]')).toBeNull();
  });
});
