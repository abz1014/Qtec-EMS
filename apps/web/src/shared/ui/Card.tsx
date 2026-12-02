import type { ElementType, HTMLAttributes } from 'react';

export interface CardProps extends HTMLAttributes<HTMLElement> {
  /** Rendered element, default "section". */
  as?: ElementType;
  /** Dim the card (e.g. offline meter). */
  dimmed?: boolean;
}

/** Glass surface. Use for every grouped block of content. */
export function Card({ as: Tag = 'section', dimmed, className = '', ...rest }: CardProps) {
  return (
    <Tag
      className={`glass rounded-2xl ${dimmed ? 'opacity-60 saturate-50' : ''} ${className}`}
      {...rest}
    />
  );
}
