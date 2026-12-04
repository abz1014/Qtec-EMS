import { useEffect, useRef, useState } from 'react';

/** Screen-reader announcements change at most once per `ms` (the visual counters update at once). */
export const ANNOUNCE_THROTTLE_MS = 5000;

export function useThrottledText(text: string, ms = ANNOUNCE_THROTTLE_MS): string {
  const [shown, setShown] = useState(text);
  // null until the first change, which shows at once (the initial text is only a placeholder).
  const last = useRef<number | null>(null);
  useEffect(() => {
    if (text === shown) return;
    const wait = last.current === null ? 0 : Math.max(0, last.current + ms - Date.now());
    const id = setTimeout(() => {
      last.current = Date.now();
      setShown(text);
    }, wait);
    return () => clearTimeout(id);
  }, [text, shown, ms]);
  return shown;
}
