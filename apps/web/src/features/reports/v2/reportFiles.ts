import type { ReportFormat, ReportRunDto } from '@qtech-ems/contracts';
import { ApiError } from '@/shared/api/client';

/** The status poll asks every 2 s and gives up after 90 s. */
export const POLL_EVERY_MS = 2000;
export const POLL_MAX_MS = 90_000;

export const FORMAT_LABEL: Record<ReportFormat, string> = {
  pdf: 'PDF (A4)',
  xlsx: 'Excel (.xlsx)',
  csv: 'CSV',
};
/** Short names for the status line and the Format column. */
export const FORMAT_SHORT: Record<ReportFormat, string> = { pdf: 'PDF', xlsx: 'Excel', csv: 'CSV' };

export const POLL_TIMEOUT_TEXT =
  'The file is taking longer than expected. It will appear in Recent files when it is ready.';
export const FILE_FAILED_TEXT = 'The report file could not be made.';

export type PollResult =
  { kind: 'done'; run: ReportRunDto } | { kind: 'failed'; run: ReportRunDto } | { kind: 'timeout' };

export interface PollOptions {
  everyMs?: number;
  maxMs?: number;
  /** Tests inject a fake clock; the page uses the real one. */
  sleep?: (ms: number) => Promise<void>;
  signal?: AbortSignal;
}

/**
 * Asks for the run until it is done or failed (or cancelled, shown as failed), then stops. Gives up when
 * `maxMs` of waiting has passed. The clock is the sum of the waits, so a fake `sleep` drives it in tests.
 */
export async function pollRun(
  get: () => Promise<ReportRunDto>,
  opts: PollOptions = {},
): Promise<PollResult> {
  const every = opts.everyMs ?? POLL_EVERY_MS;
  const max = opts.maxMs ?? POLL_MAX_MS;
  const sleep =
    opts.sleep ??
    ((ms: number) =>
      new Promise<void>((resolve, reject) => {
        if (opts.signal?.aborted) return reject(new DOMException('Aborted', 'AbortError'));
        const t = setTimeout(resolve, ms);
        opts.signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(t);
            reject(new DOMException('Aborted', 'AbortError'));
          },
          { once: true },
        );
      }));
  let waited = 0;
  for (;;) {
    const run = await get();
    if (run.status === 'done') return { kind: 'done', run };
    if (run.status === 'failed' || run.status === 'cancelled') return { kind: 'failed', run };
    if (waited >= max) return { kind: 'timeout' };
    await sleep(every);
    waited += every;
  }
}

/** Saves bytes under a name through the browser's download. */
export function saveBlob(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** What the page says for a refused or failed file request: the server's own words when it gave them. */
export function fileErrorText(e: unknown): string {
  if (e instanceof ApiError && [403, 404, 409, 422, 429].includes(e.status) && e.body?.message) {
    const m = e.body.message;
    if (typeof m === 'string') return m;
  }
  return FILE_FAILED_TEXT;
}

export function sizeText(bytes: number | null): string {
  if (bytes === null) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
