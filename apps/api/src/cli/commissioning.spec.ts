import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { report } from '../reports/commissioning/commissioning.fixtures';
import { runCli, type CliIo } from './run';

describe('commissioning render', () => {
  let dir: string;
  let out: string[];
  let err: string[];
  const io: CliIo = {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    readPassword: () => Promise.reject(new Error('no password')),
  };
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'commissioning-'));
    out = [];
    err = [];
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('writes the PDF and the Excel file, then refuses to overwrite them without --force', async () => {
    const json = join(dir, 'r.json');
    writeFileSync(json, JSON.stringify(report()));
    const pdf = join(dir, 'r.pdf');
    const xlsx = join(dir, 'r.xlsx');
    expect(
      await runCli(['commissioning', 'render', json, '--pdf', pdf, '--xlsx', xlsx], {}, io),
    ).toBe(0);
    expect(readFileSync(pdf).subarray(0, 5).toString()).toBe('%PDF-');
    expect(readFileSync(xlsx).subarray(0, 2).toString()).toBe('PK');

    err = [];
    expect(await runCli(['commissioning', 'render', json, '--pdf', pdf], {}, io)).toBe(1);
    expect(err.join('\n')).toContain('already exists; use --force');
    expect(await runCli(['commissioning', 'render', json, '--pdf', pdf, '--force'], {}, io)).toBe(
      0,
    );
  });

  it('refuses a file that is not a commissioning report, and writes nothing', async () => {
    const json = join(dir, 'bad.json');
    writeFileSync(json, '{"schemaVersion":1}');
    const pdf = join(dir, 'x.pdf');
    expect(await runCli(['commissioning', 'render', json, '--pdf', pdf], {}, io)).toBe(1);
    expect(existsSync(pdf)).toBe(false);
    expect(err.join('\n')).toContain('not a commissioning report');
  });

  it('does not take the next flag as a file name, and refuses one file for both outputs', async () => {
    const json = join(dir, 'r.json');
    writeFileSync(json, JSON.stringify(report()));
    expect(
      await runCli(['commissioning', 'render', json, '--xlsx', '--pdf', 'x.pdf'], {}, io),
    ).toBe(2);
    expect(err.join('\n')).toContain('--xlsx needs a file name');
    expect(existsSync(join(process.cwd(), '--pdf'))).toBe(false);
    const same = join(dir, 'same.bin');
    expect(
      await runCli(['commissioning', 'render', json, '--pdf', same, '--xlsx', same], {}, io),
    ).toBe(2);
    expect(existsSync(same)).toBe(false);
  });

  it('needs an input and an output', async () => {
    expect(await runCli(['commissioning', 'render'], {}, io)).toBe(2);
    expect(await runCli(['commissioning', 'render', 'a.json'], {}, io)).toBe(2);
  });
});
