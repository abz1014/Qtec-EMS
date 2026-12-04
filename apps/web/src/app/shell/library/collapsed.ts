// Rail collapse persistence; split out so the shell can read it without loading the panel code.
const KEY = 'ems.lib.collapsed';

export const readCollapsed = (): boolean => {
  try {
    return localStorage.getItem(KEY) === '1';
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
