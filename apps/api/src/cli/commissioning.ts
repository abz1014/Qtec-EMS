import {
  accessSync,
  constants,
  copyFileSync,
  existsSync,
  readFileSync,
  renameSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join, resolve } from 'node:path';
import {
  commissioningModel,
  parseCommissioningReport,
} from '../reports/commissioning/commissioning-model';
import { renderPdf } from '../reports/render/pdf';
import { renderXlsx } from '../reports/render/xlsx';
import type { CliIo } from './run';

export const COMMISSIONING_USAGE = `  commissioning render <report.json> [--pdf <file.pdf>] [--xlsx <file.xlsx>] [--force]

commissioning render makes the client's PDF and the Excel data file from the JSON that
"collector commission -json" wrote. It reads no database and talks to no meter. It refuses to
overwrite an existing file unless --force is given, and it never writes into the bin, config,
secrets, data or logs folder of an installed site.`;

/** The same file, also when only the letter case differs (Windows file names are not case sensitive). */
function samePath(a: string, b: string): boolean {
  const x = resolve(a);
  const y = resolve(b);
  return process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y;
}

const PROTECTED = new Set(['bin', 'config', 'secrets', 'data', 'logs']);

const isFolder = (path: string): boolean => existsSync(path) && statSync(path).isDirectory();

/** The path with "..", links, junctions, short names and letter case resolved, also for a new file. */
function realPath(path: string): string {
  let head = resolve(path);
  const tail: string[] = [];
  while (!existsSync(head) && dirname(head) !== head) {
    tail.unshift(basename(head));
    head = dirname(head);
  }
  return join(existsSync(head) ? realpathSync.native(head) : head, ...tail);
}

/**
 * True when the path is inside the program, config, secret, data or log folder of an install (a folder that
 * holds both `bin` and `secrets`): the service's settings, password and unsent readings are there.
 */
function inInstalledProgram(path: string): boolean {
  for (let p = realPath(path); dirname(p) !== p; p = dirname(p)) {
    const root = dirname(p);
    if (
      PROTECTED.has(basename(p).toLowerCase()) &&
      isFolder(join(root, 'bin')) &&
      isFolder(join(root, 'secrets'))
    )
      return true;
  }
  return false;
}

/** `commissioning render <file> [--pdf f] [--xlsx f] [--force]`; returns the exit code. */
export async function commissioningCommand(args: string[], io: CliIo): Promise<number> {
  let input: string | undefined;
  let pdf: string | undefined;
  let xlsx: string | undefined;
  let force = false;
  const rest = args.slice(1); // after "render"
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i] as string;
    // Flag names are not case sensitive (--PDF is --pdf); file names are left as typed.
    const a = arg.startsWith('--') ? arg.toLowerCase() : arg;
    if (a === '--force') force = true;
    else if (a === '--pdf' || a === '--xlsx') {
      const v = rest[++i];
      if (v === undefined || v.startsWith('--')) {
        io.err(`${a} needs a file name\n${COMMISSIONING_USAGE}`);
        return 2;
      }
      if (a === '--pdf') pdf = v;
      else xlsx = v;
    } else if (!a.startsWith('--') && input === undefined) input = a;
    else {
      io.err(`unexpected argument ${a}\n${COMMISSIONING_USAGE}`);
      return 2;
    }
  }
  if (args[0] !== 'render' || !input || (!pdf && !xlsx)) {
    io.err(COMMISSIONING_USAGE);
    return 2;
  }
  if (pdf && xlsx && samePath(pdf, xlsx)) {
    io.err('--pdf and --xlsx are the same file');
    return 2;
  }
  for (const out of [pdf, xlsx]) {
    // Never allowed, not even with --force: the report would be destroyed.
    if (out && samePath(out, input)) {
      io.err(`${out} is the input file; give the output a different name`);
      return 2;
    }
    if (out && inInstalledProgram(out)) {
      io.err(
        `${out} is inside the installed program's folders (bin, config, secrets, data, logs); save the report somewhere else`,
      );
      return 1;
    }
    // Never another kind of file: --force must not replace a template or a settings file.
    const end = out === pdf ? '.pdf' : '.xlsx';
    if (out && !out.toLowerCase().endsWith(end)) {
      io.err(`${out} does not end in ${end}`);
      return 2;
    }
    if (out && existsSync(out) && !force) {
      io.err(`${out} already exists; use --force to overwrite it`);
      return 1;
    }
  }
  const outputs: Output[] = [];
  try {
    for (const out of [pdf, xlsx]) if (out) assertReplaceable(out);
    const model = commissioningModel(parseCommissioningReport(readFileSync(input, 'utf8')));
    // Render everything first: a failed render then leaves no file at all.
    if (pdf) outputs.push({ path: pdf, bytes: await renderPdf(model) });
    if (xlsx) outputs.push({ path: xlsx, bytes: await renderXlsx(model) });
    writeAll(outputs);
  } catch (err) {
    io.err((err as Error).message);
    return 1;
  }
  if (pdf) io.out(`PDF written to ${pdf}`);
  if (xlsx) io.out(`Excel written to ${xlsx}`);
  return 0;
}

interface Output {
  path: string;
  bytes: Buffer;
}

/** Refuses a folder or a read-only file before anything is written. */
function assertReplaceable(path: string): void {
  if (!existsSync(path)) return;
  if (statSync(path).isDirectory())
    throw new Error(`${path} is a folder, not a file. Nothing was changed.`);
  try {
    accessSync(path, constants.W_OK);
  } catch {
    throw new Error(`${path} is read-only. Nothing was changed.`);
  }
}

/** Removes a file this run made; a failure here never hides the real error. */
function drop(path: string): void {
  try {
    rmSync(path, { force: true });
  } catch {
    // left behind: it is only a temporary file of this run
  }
}

/**
 * All files or the old state: each is written to a temporary file next to it, and only then renamed into
 * place, keeping a copy of the file it replaces until all are in. A file that was there before is never
 * deleted; if a later rename fails, the earlier ones are put back.
 */
function writeAll(outputs: Output[]): void {
  const id = randomUUID().slice(0, 8);
  const tmp = (o: Output): string => `${o.path}.tmp-${id}`;
  const old = (o: Output): string => `${o.path}.old-${id}`;
  const done: { out: Output; existed: boolean }[] = [];
  let current = '';
  try {
    for (const o of outputs) {
      current = o.path;
      writeFileSync(tmp(o), o.bytes, { flag: 'wx' });
    }
    for (const o of outputs) {
      current = o.path;
      const existed = existsSync(o.path);
      if (existed) copyFileSync(o.path, old(o), constants.COPYFILE_EXCL);
      renameSync(tmp(o), o.path);
      done.push({ out: o, existed });
    }
  } catch (err) {
    const stuck: string[] = [];
    for (const { out, existed } of done) {
      try {
        if (existed) renameSync(old(out), out.path);
        else rmSync(out.path);
      } catch {
        stuck.push(
          existed
            ? `${out.path} was replaced; the old file is kept as ${old(out)}`
            : `${out.path} was written and could not be removed`,
        );
      }
    }
    // A kept old copy is the only copy of a stuck file: it stays.
    for (const o of outputs) {
      drop(tmp(o));
      if (!stuck.some((s) => s.endsWith(old(o)))) drop(old(o));
    }
    const state = stuck.length ? stuck.join('; ') : 'No file was changed';
    throw new Error(
      `Could not write ${current} (is it open in another program?): ${(err as Error).message}. ${state}.`,
      { cause: err },
    );
  }
  for (const o of outputs) drop(old(o));
}
