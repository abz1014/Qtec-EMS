import type { Formatted } from '../lib/format';
import { useAnimatedNumber } from '../lib/useAnimatedNumber';

export interface AnimatedNumberProps {
  value: number | null;
  /** e.g. fmtKw. Receives the in-flight value; null renders an em dash. */
  format: (v: number | null) => Formatted;
  className?: string;
  unitClassName?: string;
}

export function AnimatedNumber({ value, format, className, unitClassName }: AnimatedNumberProps) {
  const shown = useAnimatedNumber(value);
  const f = format(shown);
  return (
    <>
      <span className={className}>{f.text}</span>
      {f.unit && <span className={unitClassName}> {f.unit}</span>}
    </>
  );
}
