import { AUDIT_ACTION_LABELS, toSiteIso, type AuditAction } from '@qtech-ems/contracts';
import type { AuditFilter, AuditRecord, AuditRepository } from '../app-db/app.repositories';

export const AUDIT_CSV_HEADER = [
  'id',
  'time_utc',
  'time_pkt',
  'actor',
  'action',
  'action_label',
  'target_type',
  'target_id',
  'ip',
  'detail',
] as const;

/** Neutralise spreadsheet formulas: a cell starting with = + - @ (or tab / CR) gets a leading apostrophe. */
export function csvCell(value: unknown): string {
  let s = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Detail JSON as `a.b=1; list.0=x` (paths with dots, one pair per leaf). */
export function flattenDetail(detail: unknown): string {
  const out: string[] = [];
  const walk = (v: unknown, path: string, depth: number): void => {
    if (v !== null && typeof v === 'object' && depth < 6) {
      const entries = Object.entries(v as Record<string, unknown>);
      if (entries.length === 0 && path) out.push(`${path}=`);
      for (const [k, child] of entries) walk(child, path ? `${path}.${k}` : k, depth + 1);
    } else {
      out.push(
        `${path}=${v !== null && typeof v === 'object' ? JSON.stringify(v) : String(v ?? '')}`,
      );
    }
  };
  if (detail !== null && detail !== undefined) walk(detail, '', 0);
  return out.join('; ');
}

export function auditCsvRow(r: AuditRecord): string {
  const labels: Record<string, string> = AUDIT_ACTION_LABELS;
  return (
    [
      r.id,
      r.time.toISOString(),
      toSiteIso(r.time.getTime()),
      r.actorName,
      r.action,
      labels[r.action as AuditAction] ?? r.action,
      r.targetType,
      r.targetId,
      r.ip,
      flattenDetail(r.detail),
    ]
      .map(csvCell)
      .join(',') + '\r\n'
  );
}

/** UTF-8 BOM + header, then the rows newest first in pages of 1000, stopping after `maxRows` rows. */
export async function* auditCsvChunks(
  repo: Pick<AuditRepository, 'list'>,
  filter: (before: string | undefined, limit: number) => AuditFilter,
  maxRows: number,
  pageSize = 1000,
): AsyncGenerator<string> {
  yield '\uFEFF' + AUDIT_CSV_HEADER.join(',') + '\r\n';
  let before: string | undefined;
  let sent = 0;
  while (sent < maxRows) {
    const batch = await repo.list(filter(before, Math.min(pageSize, maxRows - sent)));
    if (batch.length === 0) return;
    yield batch.map(auditCsvRow).join('');
    sent += batch.length;
    before = batch[batch.length - 1].id;
    if (batch.length < pageSize && sent < maxRows) return;
  }
  // Cap reached: say so when more rows exist (a trailing comment row; the header cannot be set before streaming).
  const more = await repo.list(filter(before, 1));
  if (more.length > 0) yield `# truncated at ${maxRows} rows\r\n`;
}
