import type { HTMLAttributes } from 'react';

/** Hatched block marking a region with no data (pattern + label, never colour only). */
export function NoDataHatch({
  label = 'No data',
  className = '',
  ...rest
}: HTMLAttributes<HTMLDivElement> & { label?: string }) {
  return (
    <div role="img" aria-label={label} className={`q-nd-hatch ${className}`.trim()} {...rest} />
  );
}
