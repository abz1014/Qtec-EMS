import type { HTMLAttributes, ReactNode } from 'react';

export interface PanelProps extends Omit<HTMLAttributes<HTMLElement>, 'title'> {
  title?: ReactNode;
  actions?: ReactNode;
}

export function Panel({ title, actions, children, className = '', ...rest }: PanelProps) {
  return (
    <section className={`q-panel ${className}`.trim()} {...rest}>
      {(title || actions) && (
        <header className="q-panel-h">
          <h2>{title}</h2>
          {actions}
        </header>
      )}
      <div className="q-panel-b">{children}</div>
    </section>
  );
}
