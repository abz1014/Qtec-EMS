/**
 * What may still change in the look, in one place: the number of digit places, the colours of the case and the
 * height of the rows.
 */

/** digit places a row shows */
export const PLACES = 6;
/** and the most it takes when its value needs them */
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

/**
 * Digits of the 400 x 270 drawing, as wide as in the picture of Version A (owner, 2026-12-29), for a plate whose
 * rows need at most six places.
 */
export const FULL_DIGITS: DigitGeometry = { right: 380, w: 26, h: 44, t: 5.4, pitch: 36 };
/** The one large row of the compact plate (240 x 162). */
export const COMPACT_DIGITS: DigitGeometry = { right: 226, w: 24, h: 44, t: 4.8, pitch: 33 };
/**
 * When a row of the plate needs seven to nine places, all its rows take these: nine places still fit the dark
 * panel, and the ink of the last digit ends where the wide digits end.
 */
export const NARROW_FULL_DIGITS: DigitGeometry = {
  ...FULL_DIGITS,
  right: 377.6,
  w: 22,
  pitch: 27.2,
};
export const NARROW_COMPACT_DIGITS: DigitGeometry = {
  ...COMPACT_DIGITS,
  right: 223.8,
  w: 19,
  pitch: 23.6,
};

/** The three rows of the full drawing: top of the first panel, height of a panel, space between panels. */
export const ROW = { first: 58, height: 62, gap: 2, digitInset: 9 } as const;
/** The dark field of the compact plate and the top of its digits. */
export const COMPACT_ROW = { panelY: 82, height: 68, digitTop: 94 } as const;

/** Box of the plate in the units of the page that places it. */
export const PLATE_BOX = {
  full: { width: 400, height: 270 },
  diagram: { width: 240, height: 162 },
  compact: { width: 240, height: 162 },
} as const;

/** What a diagram needs to place the plate and the status it writes outside it (units of the 240 wide plate). */
export const PLATE_MEASURES = {
  width: PLATE_BOX.diagram.width,
  height: PLATE_BOX.diagram.height,
  /** status under the plate, centred: baseline below the plate's bottom edge */
  statusBelow: 19,
  /** status beside the plate (the incomer): space right of the plate, baseline below its middle */
  statusBeside: 12,
  statusBesideDrop: 4,
} as const;

/** Colour of the status written outside the plate, on a light page. */
export const STATUS_INK = {
  normal: '#5F6B7D',
  lost: '#5F6874',
  high: '#C62828',
  medium: '#8A5A00',
  low: '#2459A8',
} as const;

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
