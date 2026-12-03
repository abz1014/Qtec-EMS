/**
 * Quality rules (ported from shared/lib/quality.ts, plain-language wording).
 * 0 good, 1 stale, 2 comm fail, 3 bad value (out of range), 4 config error / not measured.
 */
import type { ShapeKind } from '../primitives/shapes';

export type QualityCode = 0 | 1 | 2 | 3 | 4;

export interface QualityMeta {
  code: QualityCode;
  label: string;
  /** Plain-language reason shown where a number would be. */
  reason: string;
  shape: ShapeKind;
}

export const QUALITY_META: Record<QualityCode, QualityMeta> = {
  0: { code: 0, label: 'Good', reason: 'Fresh reading', shape: 'ok' },
  1: { code: 1, label: 'Stale', reason: 'Last reading is older than expected', shape: 'warn' },
  2: { code: 2, label: 'No communication', reason: 'No communication', shape: 'bad' },
  3: {
    code: 3,
    label: 'Out of range',
    reason: 'Reading out of range — check meter',
    shape: 'bad',
  },
  4: {
    code: 4,
    label: 'Not measured',
    reason: 'Not measured by this meter',
    shape: 'nd',
  },
};

/** Unknown / missing quality is treated as comm fail (never as good). */
export function qualityMeta(q: number | null | undefined): QualityMeta {
  return QUALITY_META[(q ?? 2) as QualityCode] ?? QUALITY_META[2];
}

/** A number may be shown only when quality is good or stale and the value is finite. */
export function isDisplayable(q: number | null | undefined, value: number | null | undefined) {
  return (q === 0 || q === 1) && value !== null && value !== undefined && Number.isFinite(value);
}

/** "Last reading N min ago" for stale values. */
export function staleText(minutes?: number | null): string {
  if (minutes === null || minutes === undefined || !Number.isFinite(minutes)) return 'Stale';
  const m = Math.max(0, Math.round(minutes));
  return `Last reading ${m} min ago`;
}
