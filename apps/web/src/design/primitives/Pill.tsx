import type { HTMLAttributes } from 'react';
import { Shape, type ShapeKind } from './shapes';

export interface PillProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: ShapeKind;
  /** Show the status shape before the text. */
  shape?: boolean;
}

export function Pill({ tone, shape = false, className = '', children, ...rest }: PillProps) {
  return (
    <span className={`q-pill ${tone ?? ''} ${className}`.trim()} {...rest}>
      {shape && tone && <Shape kind={tone} />}
      {children}
    </span>
  );
}
