/**
 * What may still change in the look, in one place: the number of digit places, the colours of the case and the
 * height of the rows.
 */

/** digit places of a value row */
export const CELLS = 9;

export interface DigitGeometry {
  /** right edge of the last cell */
  right: number;
  w: number;
  h: number;
  /** segment thickness */
  t: number;
  pitch: number;
}

/** The design's 400 x 270 drawing. */
export const FULL_DIGITS: DigitGeometry = { right: 380, w: 19, h: 38, t: 4.6, pitch: 25.6 };
/** The one large row of the compact plate (240 x 162). */
export const COMPACT_DIGITS: DigitGeometry = { right: 226, w: 17, h: 34, t: 4.1, pitch: 23 };

/** The three rows of the full drawing: top of the first panel, height of a panel, space between panels. */
export const ROW = { first: 58, height: 62, gap: 2, digitInset: 12 } as const;

/** Colours of the design; `med` and `lo` of the alarm frame are --p-med and --p-lo of tokens.css. */
export const PLATE_COLOURS = {
  case: '#29323A',
  rim: '#4C5963',
  frame: '#12181C',
  name: '#FFFFFF',
  status: '#DCE3E7',
  teal: '#14B8B0',
  labelPanel: '#E8ECEE',
  digitPanel: '#0E1517',
  unlit: '#1A2426',
  label: '#18212A',
  unit: '#43505A',
  green: '#5BF07A',
  amber: '#FFB23E',
  red: '#FF6B5E',
  med: '#E6A423',
  lo: '#4F86D9',
  lampOff: '#8C989F',
  dashes: '#7C8B8F',
  badgeInk: '#12181C',
} as const;
