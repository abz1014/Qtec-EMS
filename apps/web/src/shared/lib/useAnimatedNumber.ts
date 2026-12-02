import { useEffect, useRef, useState } from 'react';

/** Eases the displayed number toward `target`. Respects prefers-reduced-motion. null passes through. */
export function useAnimatedNumber(target: number | null, ms = 650): number | null {
  const [shown, setShown] = useState<number | null>(target);
  const from = useRef<number | null>(target);
  const raf = useRef(0);

  useEffect(() => {
    const reduce =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (
      target === null ||
      from.current === null ||
      reduce ||
      typeof requestAnimationFrame === 'undefined'
    ) {
      from.current = target;
      setShown(target);
      return;
    }
    const start = from.current;
    const t0 = performance.now();
    const step = (now: number) => {
      const p = Math.min(1, (now - t0) / ms);
      const eased = 1 - Math.pow(1 - p, 3);
      const cur = start + (target - start) * eased;
      from.current = cur;
      setShown(cur);
      if (p < 1) raf.current = requestAnimationFrame(step);
    };
    raf.current = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf.current);
  }, [target, ms]);

  return shown;
}
