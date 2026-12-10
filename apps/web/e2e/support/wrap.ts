import type { Page } from '@playwright/test';

/**
 * Top-bar tab labels that do not sit on one line: more than one text line (Range client rects), or text wider
 * than its box. A label that wraps or is squeezed makes the bar look broken, but may keep a normal box height,
 * so the old "box taller than 40 px" check could never fail.
 */
export async function wrappedTabs(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('#topbar .tab')]
      .filter((a) => {
        const r = document.createRange();
        r.selectNodeContents(a);
        return r.getClientRects().length !== 1 || a.scrollWidth > a.clientWidth;
      })
      .map((a) => a.textContent ?? ''),
  );
}

/** Force the failure the check must catch: labels that may wrap in a 20 px box. */
export const FORCE_WRAP_CSS =
  '#topbar .tab { white-space: normal !important; width: 20px !important; }';
