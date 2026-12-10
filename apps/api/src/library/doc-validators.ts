import { BadRequestException } from '@nestjs/common';
import {
  AlarmViewDocSchema,
  ALARM_VIEW_SCHEMA_VERSION,
  DASHBOARD_SCHEMA_VERSION,
  DashboardDocSchema,
  EnergyUsageReportDocSchema,
  REPORT_SCHEMA_VERSION,
  ServerReportDocSchema,
  TREND_SCHEMA_VERSION,
  TrendDocSchema,
  type LibraryKind,
} from '@qtech-ems/contracts';
import { formatIssues } from '../common/zod';

interface DocValidator {
  schemaVersion: number;
  parse(
    doc: unknown,
  ):
    | { success: true; data: unknown }
    | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } };
}

/**
 * A saved report run is an Energy Usage document, or a server run of templates 2 to 6 (`ServerReportDoc`).
 * `template` tells them apart, so a junk document reports the issues of the shape it claims to be.
 */
function parseReportDoc(d: unknown): ReturnType<DocValidator['parse']> {
  const server = (d as { template?: unknown } | null)?.template !== 'energy_usage';
  const r = server ? ServerReportDocSchema.safeParse(d) : EnergyUsageReportDocSchema.safeParse(d);
  return r.success ? { success: true, data: r.data } : { success: false, error: r.error };
}

/**
 * One validator per library kind; the Record type makes a new kind fail to compile until it is registered.
 * Updates restamp the stored schemaVersion from here, so a future v2 must make `parse` accept or migrate v1 docs.
 */
export const DOC_VALIDATORS: Record<LibraryKind, DocValidator> = {
  dashboard: {
    schemaVersion: DASHBOARD_SCHEMA_VERSION,
    parse: (d) => DashboardDocSchema.safeParse(d),
  },
  report: {
    schemaVersion: REPORT_SCHEMA_VERSION,
    parse: parseReportDoc,
  },
  trend: { schemaVersion: TREND_SCHEMA_VERSION, parse: (d) => TrendDocSchema.safeParse(d) },
  alarm_view: {
    schemaVersion: ALARM_VIEW_SCHEMA_VERSION,
    parse: (d) => AlarmViewDocSchema.safeParse(d),
  },
};

/** The stored schema version for a kind. */
export const docSchemaVersion = (kind: LibraryKind): number => DOC_VALIDATORS[kind].schemaVersion;

/** The parsed document, or 400 `doc: <path>: <message>; ...` (never the offending values). */
export function validateLibraryDoc(kind: LibraryKind, doc: unknown): unknown {
  const r = DOC_VALIDATORS[kind].parse(doc);
  if (!r.success) throw new BadRequestException(`doc: ${formatIssues(r.error)}`);
  return r.data;
}
