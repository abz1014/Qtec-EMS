import { createContext, useContext, useEffect, type ReactNode } from 'react';

/** The app is light only (owner decision 2026-12-03). The dark token blocks stay until the Wave 4 retire PRs. */
export type Theme = 'light';
const LEGACY_KEY = 'qtech-theme';

/** Always light. Any stored choice is ignored and the legacy key is cleared once. */
export function initialTheme(): Theme {
  try {
    localStorage.removeItem(LEGACY_KEY);
  } catch {
    /* storage unavailable */
  }
  return 'light';
}

const Ctx = createContext<{ theme: Theme }>({ theme: 'light' });

export function ThemeProvider({ children }: { children: ReactNode }) {
  useEffect(() => {
    initialTheme();
    document.documentElement.dataset.theme = 'light';
  }, []);
  return <Ctx.Provider value={{ theme: 'light' }}>{children}</Ctx.Provider>;
}

export const useTheme = () => useContext(Ctx);
