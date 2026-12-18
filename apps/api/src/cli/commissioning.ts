import { existsSync, readFileSync, writeFileSync } from 'node:fs';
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

/** `commissioning render <file> [--pdf f] [--xlsx f] [--force]`; returns the exit code. */
export async function commissioningCommand(args: string[], io: CliIo): Promise<number> {
  let input: string | undefined;
  let pdf: string | undefined;
  let xlsx: string | undefined;
  let force = false;
  const rest = args.slice(1); // after "render"
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i] as string;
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
  if (pdf && xlsx && resolve(pdf) === resolve(xlsx)) {
    io.err('--pdf and --xlsx are the same file');
    return 2;
  }
  for (const out of [pdf, xlsx]) {
    if (out && existsSync(out) && !force) {
      io.err(`${out} already exists; use --force to overwrite it`);
      return 1;
    }
  }
  try {
    const model = commissioningModel(parseCommissioningReport(readFileSync(input, 'utf8')));
    if (pdf) {
      writeFileSync(pdf, await renderPdf(model));
      io.out(`PDF written to ${pdf}`);
    }
    if (xlsx) {
      writeFileSync(xlsx, await renderXlsx(model));
      io.out(`Excel written to ${xlsx}`);
    }
    return 0;
  } catch (err) {
    io.err((err as Error).message);
    return 1;
  }
}
