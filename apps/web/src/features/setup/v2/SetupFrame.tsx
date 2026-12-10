import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import './setupV2.css';

/** Content width of the framed page: hierarchy is `wide` (tree + details), users and account `medium`, settings `narrow`. */
export type SetupFrameSize = 'wide' | 'medium' | 'narrow';

/**
 * The v2 setup frame (X4.5a): the page area of a setup page with a breadcrumb above it. The page keeps its
 * own h1. `root` is the crumb before the page name; `rootTo` makes it a link (Setup home). `root={null}`
 * drops it (My account is not under Setup).
 */
export function SetupFrame({
  page,
  root = 'Setup',
  rootTo = '/setup',
  size = 'medium',
  children,
}: {
  page: string;
  root?: string | null;
  rootTo?: string;
  size?: SetupFrameSize;
  children: ReactNode;
}) {
  return (
    <div className="rep-view su-frame">
      <div className="rep-page">
        <div className={`rep-card su-${size}`}>
          <nav className="su-crumb" aria-label="Breadcrumb">
            <ol>
              {root && (
                <li>
                  <Link to={rootTo}>{root}</Link>
                </li>
              )}
              <li>
                <b aria-current="page">{page}</b>
              </li>
            </ol>
          </nav>
          {children}
        </div>
      </div>
    </div>
  );
}
