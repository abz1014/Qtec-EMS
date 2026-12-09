import {
  REPORT_TEMPLATE_SLUGS,
  resolvePeriod,
  toSiteIso,
  type ReportFormat,
  type ReportParams,
  type ReportTemplateId,
} from '@qtech-ems/contracts';

export const REPORT_FILE_NAME = /^[a-z0-9.-]+$/;

export const REPORT_EXTENSIONS: Record<ReportFormat, string> = {
  pdf: 'pdf',
  xlsx: 'xlsx',
  csv: 'csv',
};

export const REPORT_CONTENT_TYPES: Record<ReportFormat, string> = {
  pdf: 'application/pdf',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv; charset=utf-8',
};

/** Start of the report period (epoch ms): the custom `from`, or the preset resolved at `now`. */
export function reportPeriodStart(params: ReportParams, now: number): number {
  if (params.period === 'custom') return Date.parse(params.from ?? '');
  return resolvePeriod(params.period, now).current.from;
}

/**
 * The file name, made by the server only: `<template slug>-<period start yyyy-mm-dd, site date>.<ext>`. No
 * user text (template label, node or meter name) can reach it, and it always matches `^[a-z0-9.-]+$`.
 */
export function reportFileName(
  template: ReportTemplateId,
  periodStartMs: number,
  format: ReportFormat,
): string {
  const day = Number.isFinite(periodStartMs) ? toSiteIso(periodStartMs).slice(0, 10) : 'unknown';
  const name = `${REPORT_TEMPLATE_SLUGS[template]}-${day}.${REPORT_EXTENSIONS[format]}`;
  if (!REPORT_FILE_NAME.test(name)) throw new Error(`Report file name is not safe: ${name}`);
  return name;
}
