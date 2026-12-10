import { useEffect, useState } from 'react';
import { prefersReducedMotion } from './motion';
import { buildPalette, type ChartPalette } from './theme';

/** Chart palette read from the CSS variables (light only). */
export function useChartPalette(): ChartPalette {
  const [palette] = useState(() => buildPalette());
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
