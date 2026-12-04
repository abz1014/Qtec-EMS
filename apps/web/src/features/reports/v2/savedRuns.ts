import { useSyncExternalStore } from 'react';
import { z } from 'zod';
import { rangeText } from './periods';
import {
  REPORT_TEMPLATE_IDS,
  EnergyUsageReportDocSchema,
  type EnergyUsageReportDoc,
} from '@qtech-ems/contracts';

/**
 * A saved run of a Preview template. Preview bodies are a fixed sample (DEV-012), so only the parameters are
 * kept; the API stores Energy Usage runs only. Runs of this kind live in memory until the page is reloaded
 * (the mockup's behaviour) and are listed beside the stored runs with the Preview badge.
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
  { kind: 'energy'; doc: EnergyUsageReportDoc } | { kind: 'preview'; doc: PreviewRunDoc };

/** Reads a stored document as a run; null when it is neither shape (deleted, or saved by a newer version). */
export function parseRunDoc(doc: unknown): RunDoc | null {
  const e = EnergyUsageReportDocSchema.safeParse(doc);
  if (e.success) return { kind: 'energy', doc: e.data };
  const p = PreviewRunDocSchema.safeParse(doc);
  return p.success ? { kind: 'preview', doc: p.data } : null;
}

export interface MemoryRun {
  id: string;
  name: string;
  ownerName: string;
  createdAt: string;
  doc: PreviewRunDoc;
}

let runs: MemoryRun[] = [];
let counter = 1;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function addMemoryRun(r: Omit<MemoryRun, 'id'>): MemoryRun {
  const run = { ...r, id: `preview-${counter++}` };
  runs = [run, ...runs];
  emit();
  return run;
}
export const memoryRuns = (): readonly MemoryRun[] => runs;
export const memoryRun = (id: string): MemoryRun | undefined => runs.find((r) => r.id === id);
export const resetMemoryRuns = () => {
  runs = [];
  counter = 1;
  emit();
};
const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => listeners.delete(cb);
};
export const useMemoryRuns = (): readonly MemoryRun[] =>
  useSyncExternalStore(subscribe, memoryRuns);

/** The Period column of a stored or in-memory run; "—" when its document is not (or cannot be) read. */
export function periodCell(doc: unknown): string {
  const run = doc === undefined ? null : parseRunDoc(doc);
  if (!run) return '—';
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
