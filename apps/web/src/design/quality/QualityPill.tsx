import { Pill } from '../primitives/Pill';
import { qualityMeta } from './quality';

export interface QualityPillProps {
  quality: number | null | undefined;
  /** Hide the pill when quality is good. */
  hideGood?: boolean;
}

/** Shape + colour + text. circle ok, triangle warn, square fault, hollow hatched no-data. */
export function QualityPill({ quality, hideGood = false }: QualityPillProps) {
  const m = qualityMeta(quality);
  if (hideGood && m.code === 0) return null;
  const tone = m.shape === 'nd' ? 'nd' : m.shape;
  return (
    <Pill tone={tone} shape title={m.reason}>
      {m.label}
    </Pill>
  );
}
