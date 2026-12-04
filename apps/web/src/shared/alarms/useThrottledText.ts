import { useEffect, useRef, useState } from 'react';

/** Screen-reader announcements change at most once per `ms` (the visual counters update at once). */
export const ANNOUNCE_THROTTLE_MS = 5000;

export function useThrottledText(text: string, ms = ANNOUNCE_THROTTLE_MS): string {
  const [shown, setShown] = useState(text);
  const last = useRef(Date.now());
  useEffect(() => {
    if (text === shown) return;
    const wait = Math.max(0, last.current + ms - Date.now());
    const id = setTimeout(() => {
      last.current = Date.now();
      setShown(text);
    }, wait);
    return () => clearTimeout(id);
  }, [text, shown, ms]);
  return shown;
}
