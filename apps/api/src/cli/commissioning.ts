import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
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
overwrite an existing file unless --force is given.`;

/** The same file, also when only the letter case differs (Windows file names are not case sensitive). */
function samePath(a: string, b: string): boolean {
  const x = resolve(a);
  const y = resolve(b);
  return process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y;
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
    if (out && existsSync(out) && !force) {
      io.err(`${out} already exists; use --force to overwrite it`);
      return 1;
    }
  }
  const written: string[] = [];
  try {
    const model = commissioningModel(parseCommissioningReport(readFileSync(input, 'utf8')));
    // Render everything first: a failed render then leaves no file at all.
    const pdfBytes = pdf ? await renderPdf(model) : undefined;
    const xlsxBytes = xlsx ? await renderXlsx(model) : undefined;
    if (pdf && pdfBytes) {
      written.push(pdf);
      writeFileSync(pdf, pdfBytes);
    }
    if (xlsx && xlsxBytes) {
      written.push(xlsx);
      writeFileSync(xlsx, xlsxBytes);
    }
    if (pdf) io.out(`PDF written to ${pdf}`);
    if (xlsx) io.out(`Excel written to ${xlsx}`);
    return 0;
  } catch (err) {
    // A failed write must not leave a half-finished set of files (or a partial file) behind.
    for (const f of written) rmSync(f, { force: true });
    io.err((err as Error).message);
    return 1;
  }
}
