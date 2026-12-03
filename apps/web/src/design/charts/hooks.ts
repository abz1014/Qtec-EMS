import { useEffect, useState } from 'react';
import { prefersReducedMotion } from './motion';
import { buildPalette, observeTheme, type ChartPalette } from './theme';

/** Palette that refreshes when <html data-theme> changes, so option builders get current colours. */
export function useChartPalette(): ChartPalette {
  const [palette, setPalette] = useState(() => buildPalette());
  useEffect(() => observeTheme(() => setPalette(buildPalette())), []);
  return palette;
}

export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(prefersReducedMotion);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const on = () => setReduced(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return reduced;
}
