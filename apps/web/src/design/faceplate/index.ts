/** Meter faceplate. Imported by the pages that draw it (`@/design/faceplate`), never by `design/index.ts`. */
export {
  FaceplateDefs,
  MeterFaceplate,
  MeterFaceplateSvg,
  type MeterFaceplateProps,
} from './MeterFaceplate';
export { CELLS, PLACES, PLATE_BOX, PLATE_COLOURS, PLATE_MEASURES, ROW, STATUS_INK } from './look';
export {
  alarmRowOf,
  ariaLabel,
  fitStatus,
  statusColour,
  formatRow,
  sizeForWidth,
  statusProps,
  statusText,
  type PlateAlarm,
  type PlatePriority,
  type PlateRow,
  type PlateSize,
  type PlateState,
  type StatusInput,
} from './text';
export {
  SMALL_PLATES,
  SmallFaceplate,
  SmallFaceplateDefs,
  type SmallFaceplateProps,
  type SmallPlateSize,
} from './SmallFaceplate';
export { OWNER_METER, OwnerMeter, OwnerMeterDefs, type OwnerMeterProps } from './OwnerMeter';
