import fs, {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  symlinkSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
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

  it('takes the flag names in any letter case', async () => {
    const json = join(dir, 'r.json');
    writeFileSync(json, JSON.stringify(report()));
    const pdf = join(dir, 'case.pdf');
    const xlsx = join(dir, 'case.xlsx');
    expect(
      await runCli(['commissioning', 'render', json, '--PDF', pdf, '--Xlsx', xlsx], {}, io),
    ).toBe(0);
    expect(existsSync(pdf)).toBe(true);
    expect(existsSync(xlsx)).toBe(true);
    expect(await runCli(['commissioning', 'render', json, '--PDF', pdf, '--FORCE'], {}, io)).toBe(
      0,
    );
    expect(err.join('\n')).toBe('');
  });

  it('never overwrites its input, not even with --force', async () => {
    const json = join(dir, 'r.json');
    const text = JSON.stringify(report());
    writeFileSync(json, text);
    expect(await runCli(['commissioning', 'render', json, '--pdf', json, '--force'], {}, io)).toBe(
      2,
    );
    expect(
      await runCli(
        ['commissioning', 'render', json, '--xlsx', join(dir, '.', 'r.json'), '--force'],
        {},
        io,
      ),
    ).toBe(2);
    expect(err.join('\n')).toContain('is the input file');
    expect(readFileSync(json, 'utf8')).toBe(text);
  });

  it('treats file names that differ only in letter case as one file on Windows', async () => {
    if (process.platform !== 'win32') return;
    const json = join(dir, 'r.json');
    const text = JSON.stringify(report());
    writeFileSync(json, text);
    expect(
      await runCli(
        ['commissioning', 'render', json, '--pdf', join(dir, 'R.JSON'), '--force'],
        {},
        io,
      ),
    ).toBe(2);
    expect(
      await runCli(
        [
          'commissioning',
          'render',
          json,
          '--pdf',
          join(dir, 'a.bin'),
          '--xlsx',
          join(dir, 'A.BIN'),
        ],
        {},
        io,
      ),
    ).toBe(2);
    expect(readFileSync(json, 'utf8')).toBe(text);
  });

  it('leaves no partial output when the second file cannot be written', async () => {
    const json = join(dir, 'r.json');
    writeFileSync(json, JSON.stringify(report()));
    const pdf = join(dir, 'first.pdf');
    const xlsx = join(dir, 'no-such-folder', 'second.xlsx');
    expect(
      await runCli(['commissioning', 'render', json, '--pdf', pdf, '--xlsx', xlsx], {}, io),
    ).toBe(1);
    expect(existsSync(pdf)).toBe(false);
    expect(existsSync(xlsx)).toBe(false);
    expect(out.join('\n')).not.toContain('written');
  });

  describe('never writes into the installed program', () => {
    const install = (): { root: string; json: string } => {
      const root = join(dir, 'install');
      for (const f of ['bin', 'config', 'secrets', 'data', 'logs'])
        mkdirSync(join(root, f, 'sub'), { recursive: true });
      writeFileSync(join(root, 'secrets', 'db-password.txt'), 'keep');
      writeFileSync(join(root, 'data', 'buffer.db'), 'keep');
      const json = join(dir, 'r.json');
      writeFileSync(json, JSON.stringify(report()));
      return { root, json };
    };
    const to = (json: string, pdf: string): Promise<number> =>
      runCli(['commissioning', 'render', json, '--pdf', pdf, '--force'], {}, io);

    it('refuses the program, config, secret, data and log folders, also by another name', async () => {
      const { root, json } = install();
      // A junction on Windows, a symlink elsewhere.
      symlinkSync(join(root, 'data', 'sub'), join(dir, 'j-sub'), 'junction');
      symlinkSync(root, join(dir, 'j-root'), 'junction');
      const outs = [
        join(root, 'secrets', 'db-password.txt'),
        join(root, 'data', 'buffer.db'),
        join(root, 'config', 'new.pdf'),
        join(root, 'bin', 'sub', 'new.pdf'),
        join(root, 'logs', 'not-yet', 'new.pdf'),
        `${root}/templates/../secrets/db-password.txt`,
        join(dir, 'j-sub', 'new.pdf'),
        join(dir, 'j-root', 'secrets', 'db-password.txt'),
      ];
      if (process.platform === 'win32') outs.push(join(root, 'data', 'buffer.db').toUpperCase());
      for (const out of outs) {
        err.length = 0;
        expect([out, await to(json, out)]).toEqual([out, 1]);
        expect(err.join('\n')).toContain('installed program');
      }
      expect(readFileSync(join(root, 'secrets', 'db-password.txt'), 'utf8')).toBe('keep');
      expect(readFileSync(join(root, 'data', 'buffer.db'), 'utf8')).toBe('keep');
      expect(existsSync(join(root, 'config', 'new.pdf'))).toBe(false);
    });

    it('refuses the Excel file there too', async () => {
      const { root, json } = install();
      const xlsx = join(root, 'data', 'new.xlsx');
      const args = ['commissioning', 'render', json, '--xlsx', xlsx, '--force'];
      expect(await runCli(args, {}, io)).toBe(1);
      expect(existsSync(xlsx)).toBe(false);
    });

    it('writes only .pdf and .xlsx files, also with --force', async () => {
      const { root, json } = install();
      mkdirSync(join(root, 'templates'));
      const template = join(root, 'templates', 't.yaml');
      writeFileSync(template, 'keep');
      for (const flag of ['--pdf', '--xlsx']) {
        const args = ['commissioning', 'render', json, flag, template, '--force'];
        expect(await runCli(args, {}, io)).toBe(2);
      }
      expect(readFileSync(template, 'utf8')).toBe('keep');
      // Each flag takes its own kind of file only.
      for (const [flag, file] of [
        ['--pdf', 'swapped.xlsx'],
        ['--xlsx', 'swapped.pdf'],
      ] as const) {
        const args = ['commissioning', 'render', json, flag, join(dir, file)];
        expect(await runCli(args, {}, io)).toBe(2);
        expect(existsSync(join(dir, file))).toBe(false);
      }
      expect(await to(json, join(dir, 'R.PDF'))).toBe(0);
    });

    it('allows a folder with only bin and data: it is not an install', async () => {
      const { json } = install();
      mkdirSync(join(dir, 'other', 'bin'), { recursive: true });
      mkdirSync(join(dir, 'other', 'data'), { recursive: true });
      expect(await to(json, join(dir, 'other', 'data', 'report.pdf'))).toBe(0);
    });

    it('allows a folder beside them, and data folders that are not an install', async () => {
      const { root, json } = install();
      expect(await to(json, join(root, 'report.pdf'))).toBe(0);
      mkdirSync(join(dir, 'project', 'data'), { recursive: true });
      expect(await to(json, join(dir, 'project', 'data', 'report.pdf'))).toBe(0);
    });
  });

  describe('--force never loses an old report', () => {
    const setUp = (): { json: string; pdf: string; xlsx: string } => {
      const json = join(dir, 'r.json');
      writeFileSync(json, JSON.stringify(report()));
      const pdf = join(dir, 'old.pdf');
      writeFileSync(pdf, 'old pdf');
      return { json, pdf, xlsx: join(dir, 'old.xlsx') };
    };
    const render = (a: { json: string; pdf: string; xlsx: string }): Promise<number> =>
      runCli(
        ['commissioning', 'render', a.json, '--pdf', a.pdf, '--xlsx', a.xlsx, '--force'],
        {},
        io,
      );

    it('keeps both when the Excel output is a folder', async () => {
      const a = setUp();
      mkdirSync(a.xlsx);
      writeFileSync(join(a.xlsx, 'keep.txt'), 'x');
      expect(await render(a)).toBe(1);
      expect(readFileSync(a.pdf, 'utf8')).toBe('old pdf');
      expect(readFileSync(join(a.xlsx, 'keep.txt'), 'utf8')).toBe('x');
      expect(err.join('\n')).toContain('is a folder');
      expect(out).toEqual([]);
    });

    it('keeps both when the Excel file is read-only', async () => {
      const a = setUp();
      writeFileSync(a.xlsx, 'old xlsx');
      chmodSync(a.xlsx, 0o444);
      try {
        expect(await render(a)).toBe(1);
        expect(readFileSync(a.pdf, 'utf8')).toBe('old pdf');
        expect(readFileSync(a.xlsx, 'utf8')).toBe('old xlsx');
        expect(err.join('\n')).toContain('is read-only');
        expect(readdirSync(dir).sort()).toEqual(['old.pdf', 'old.xlsx', 'r.json']);
      } finally {
        chmodSync(a.xlsx, 0o644);
      }
    });

    /** The Excel file cannot be replaced, as when it is open in Excel. */
    const lockExcel = (path: string): jest.SpyInstance[] => {
      const locked = (to: fs.PathLike): void => {
        if (to === path) throw new Error('EBUSY: resource busy or locked');
      };
      const rename = fs.renameSync;
      const write = fs.writeFileSync;
      return [
        jest.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
          locked(to);
          rename(from, to);
        }),
        jest.spyOn(fs, 'writeFileSync').mockImplementation((to, data, o) => {
          locked(to as fs.PathLike);
          write(to, data, o);
        }),
      ];
    };

    it('puts the first file back when the second cannot be replaced', async () => {
      const a = setUp();
      writeFileSync(a.xlsx, 'old xlsx');
      const spies = lockExcel(a.xlsx);
      try {
        expect(await render(a)).toBe(1);
      } finally {
        spies.forEach((s) => s.mockRestore());
      }
      expect(readFileSync(a.pdf, 'utf8')).toBe('old pdf');
      expect(readFileSync(a.xlsx, 'utf8')).toBe('old xlsx');
      expect(err.join('\n')).toContain('No file was changed');
      expect(readdirSync(dir).sort()).toEqual(['old.pdf', 'old.xlsx', 'r.json']);
    });

    it('keeps the old copy when putting it back fails: it is the only one', async () => {
      const a = setUp();
      writeFileSync(a.xlsx, 'old xlsx');
      const rename = fs.renameSync;
      const spy = jest.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
        if (to === a.xlsx || String(from).startsWith(`${a.pdf}.old-`)) throw new Error('EBUSY');
        rename(from, to);
      });
      try {
        expect(await render(a)).toBe(1);
      } finally {
        spy.mockRestore();
      }
      const kept = readdirSync(dir).filter((f) => f.startsWith('old.pdf.old-'));
      expect(kept).toHaveLength(1);
      expect(readFileSync(join(dir, kept[0]!), 'utf8')).toBe('old pdf');
      expect(err.join('\n')).toContain(`the old file is kept as ${join(dir, kept[0]!)}`);
      expect(readFileSync(a.xlsx, 'utf8')).toBe('old xlsx');
    });

    it('removes a first file that was not there before', async () => {
      const a = setUp();
      rmSync(a.pdf);
      writeFileSync(a.xlsx, 'old xlsx');
      const spies = lockExcel(a.xlsx);
      try {
        expect(await render(a)).toBe(1);
      } finally {
        spies.forEach((s) => s.mockRestore());
      }
      expect(existsSync(a.pdf)).toBe(false);
      expect(readFileSync(a.xlsx, 'utf8')).toBe('old xlsx');
    });

    it('replaces both and leaves no other file', async () => {
      const a = setUp();
      writeFileSync(a.xlsx, 'old xlsx');
      expect(await render(a)).toBe(0);
      expect(readFileSync(a.pdf).subarray(0, 5).toString()).toBe('%PDF-');
      expect(readFileSync(a.xlsx).subarray(0, 2).toString()).toBe('PK');
      expect(readdirSync(dir).sort()).toEqual(['old.pdf', 'old.xlsx', 'r.json']);
    });
  });

  it('needs an input and an output', async () => {
    expect(await runCli(['commissioning', 'render'], {}, io)).toBe(2);
    expect(await runCli(['commissioning', 'render', 'a.json'], {}, io)).toBe(2);
  });
});
