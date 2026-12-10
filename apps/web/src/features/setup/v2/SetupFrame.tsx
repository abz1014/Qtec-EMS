import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import './setupV2.css';

/**
 * The v2 setup frame (X4.5a): the page area of a setup page with a breadcrumb above it. The page keeps its
 * own h1. `root` is the crumb before the page name; `rootTo` makes it a link (Setup home).
 */
export function SetupFrame({
  page,
  root = 'Setup',
  rootTo = '/setup',
  children,
}: {
  page: string;
  root?: string;
  rootTo?: string | null;
  children: ReactNode;
}) {
  return (
    <div className="rep-view su-frame">
      <div className="rep-page">
        <div className="rep-card rep-card-wide">
          <nav className="su-crumb" aria-label="Breadcrumb">
            {rootTo ? <Link to={rootTo}>{root}</Link> : <span>{root}</span>}
            <span aria-hidden="true">›</span>
            <b aria-current="page">{page}</b>
          </nav>
          {children}
        </div>
      </div>
    </div>
  );
}
