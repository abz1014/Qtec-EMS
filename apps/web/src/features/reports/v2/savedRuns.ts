import { z } from 'zod';
import { rangeText } from './periods';
import {
  REPORT_TEMPLATE_IDS,
  EnergyUsageReportDocSchema,
  ServerReportDocSchema,
  type EnergyUsageReportDoc,
  type ServerReportDoc,
} from '@qtech-ems/contracts';

/**
 * A run of a Preview template saved before the server engine (B5.6a). Its body was a fixed sample (DEV-012), so
 * only the parameters were kept. It is only read now (the mockup's seeded runs are of this kind): the document
 * is drawn from the same sample and says so. New runs of templates 2 to 6 are `ServerReportDoc`s.
 */
export const PreviewRunDocSchema = z.object({
  schemaVersion: z.literal(1),
  template: z.enum(REPORT_TEMPLATE_IDS).exclude(['energy_usage']),
  preview: z.literal(true),
  preset: z.string().max(32),
  /** Site ISO instants; `to` exclusive. */
  from: z.string(),
  to: z.string(),
  rollup: z.enum(['hour', 'day', 'month']),
  sourcesText: z.string().max(500),
  generatedAt: z.string(),
  generatedBy: z.string().max(200),
});
export type PreviewRunDoc = z.infer<typeof PreviewRunDocSchema>;

export type RunDoc =
  | { kind: 'energy'; doc: EnergyUsageReportDoc }
  | { kind: 'server'; doc: ServerReportDoc }
  | { kind: 'preview'; doc: PreviewRunDoc };

/** Reads a stored document as a run; null when it is neither shape (deleted, or saved by a newer version). */
export function parseRunDoc(doc: unknown): RunDoc | null {
  const e = EnergyUsageReportDocSchema.safeParse(doc);
  if (e.success) return { kind: 'energy', doc: e.data };
  const v = ServerReportDocSchema.safeParse(doc);
  if (v.success) return { kind: 'server', doc: v.data };
  const p = PreviewRunDocSchema.safeParse(doc);
  return p.success ? { kind: 'preview', doc: p.data } : null;
}

/**
 * Why a stored run gets no grand total, or null when its source totals may be added: one source, or sources recorded
 * as not overlapping when the run was made. A meter is never added together with the meters below it, and today's
 * plant tree is not asked, because it may have changed since.
 */
export function savedTotalBlock(doc: EnergyUsageReportDoc): string | null {
  if (doc.sources.length < 2 || doc.sourcesDisjoint) return null;
  return doc.notes.some((n) => n.startsWith('Some sources overlap'))
    ? 'No grand total: some sources include the same meters.'
    : 'No total: this older report may count the same energy twice. Generate it again to see a total.';
}

/** The Period column of a stored run; "—" when its document is not (or cannot be) read. */
export function periodCell(doc: unknown): string {
  const run = doc === undefined ? null : parseRunDoc(doc);
  if (!run) return '—';
  if (run.kind === 'server') {
    const { period, from, to } = run.doc.params;
    return period === 'custom' && from && to
      ? rangeText(Date.parse(from), Date.parse(to))
      : run.doc.model.meta.periodText.replace(/ \(Pakistan Time\)$/, '');
  }
  return rangeText(
    Date.parse(run.kind === 'energy' ? run.doc.period.from : run.doc.from),
    Date.parse(run.kind === 'energy' ? run.doc.period.to : run.doc.to),
  );
}

/** Loads every id with `load`; resolves with the ids that failed (never rejects). */
export async function loadDocs(
  ids: readonly string[],
  load: (id: string) => Promise<unknown>,
): Promise<string[]> {
  const done = await Promise.allSettled(ids.map((id) => load(id)));
  return ids.filter((_, i) => done[i]!.status === 'rejected');
}
