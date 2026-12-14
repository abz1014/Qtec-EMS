import type { ReactNode, Ref } from 'react';
import './tariff/setupCard.css';

/**
 * The h1 row of a setup or account page. In the v2 frame it uses the K2 header classes (as the Tariff page);
 * in v1 (`?ui=v1`) it keeps the legacy Tailwind look. `extra` is the site name or an action button.
 */
export function PageHead({
  v2 = false,
  title,
  extra,
  legacyRow,
  headingRef,
}: {
  v2?: boolean;
  title: string;
  extra?: ReactNode;
  /** Class of the legacy row wrapper (v1 only). */
  legacyRow?: string;
  /** Makes the h1 focusable by the page (focus lands on it after a delete). */
  headingRef?: Ref<HTMLHeadingElement>;
}) {
  if (v2)
    return (
      <div className="k2-head su-head">
        <h1 ref={headingRef} tabIndex={headingRef ? -1 : undefined} className="k2-title">
          {title}
        </h1>
        {extra}
      </div>
    );
  return (
    <div className={legacyRow}>
      <h1
        ref={headingRef}
        tabIndex={headingRef ? -1 : undefined}
        className="text-2xl font-semibold tracking-tight"
      >
        {title}
      </h1>
      {extra}
    </div>
  );
}
