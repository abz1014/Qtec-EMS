// Rail collapse persistence; split out so the shell can read it without loading the panel code.
const KEY = 'ems.lib.collapsed';

/** Phones (below 768 px): with no saved choice the panel starts as the rail, so the page keeps the width. */
const phone = (): boolean =>
  typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 767px)').matches;

export const readCollapsed = (): boolean => {
  try {
    const saved = localStorage.getItem(KEY);
    return saved === null ? phone() : saved === '1';
  } catch {
    return false;
  }
};
export const writeCollapsed = (c: boolean) => {
  try {
    localStorage.setItem(KEY, c ? '1' : '0');
  } catch {
    /* storage unavailable */
  }
};
