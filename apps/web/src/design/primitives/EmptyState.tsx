import type { ReactNode } from 'react';

export interface EmptyStateProps {
  title: string;
  description?: string;
  action?: ReactNode;
  /** Heading element; use h2 directly under a page h1 so heading levels never skip. */
  as?: 'h1' | 'h2' | 'h3';
}

export function EmptyState({ title, description, action, as: Heading = 'h3' }: EmptyStateProps) {
  return (
    <div className="q-empty">
      <Heading>{title}</Heading>
      {description && <p>{description}</p>}
      {action}
    </div>
  );
}
