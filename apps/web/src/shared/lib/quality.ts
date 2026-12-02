import type { Quality } from '../api/types';

export type Tone = 'good' | 'warn' | 'bad' | 'info';

export interface QualityInfo {
  code: Quality;
  label: string;
  reason: string;
  tone: Tone;
  /** Short glyph so quality never depends on colour alone. */
  glyph: string;
}

export const QUALITY: Record<Quality, QualityInfo> = {
  0: { code: 0, label: 'Good', reason: 'Fresh reading', tone: 'good', glyph: '●' },
  1: {
    code: 1,
    label: 'Stale',
    reason: 'Reading is older than expected',
    tone: 'warn',
    glyph: '◔',
  },
  2: { code: 2, label: 'Comm fail', reason: 'Meter is not responding', tone: 'bad', glyph: '✕' },
  3: {
    code: 3,
    label: 'Bad value',
    reason: 'Meter returned an invalid value',
    tone: 'bad',
    glyph: '!',
  },
  4: {
    code: 4,
    label: 'Config error',
    reason: 'Tag configuration problem',
    tone: 'bad',
    glyph: '⚙',
  },
};

export function qualityInfo(q: number | null | undefined): QualityInfo {
  return QUALITY[(q ?? 2) as Quality] ?? QUALITY[2];
}

/** A value may be shown as a number only when good or stale. Bad/missing never becomes 0. */
export function isDisplayable(q: number | null | undefined, value: number | null | undefined) {
  return (q === 0 || q === 1) && value !== null && value !== undefined && Number.isFinite(value);
}
