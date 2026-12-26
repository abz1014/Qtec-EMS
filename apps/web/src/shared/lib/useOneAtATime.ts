import { useCallback, useRef, useState } from 'react';

/**
 * Runs a write only while no write of the same key is running, so a double click or a double Enter cannot send it
 * twice. A `disabled` button is not enough: the pending state of a mutation reaches the screen a moment later.
 * Nothing is queued: a second press while the first is running does nothing. Where one screen writes different
 * things (several alarms), the key keeps a slow one from swallowing the others.
 */
export function useOneAtATime() {
  const running = useRef(new Set<string>());
  return useCallback(async (write: () => Promise<unknown>, key = ''): Promise<void> => {
    if (running.current.has(key)) return;
    running.current.add(key);
    try {
      await write();
    } finally {
      running.current.delete(key);
    }
  }, []);
}

/** As `useOneAtATime`, and says which keys are running, for a button that belongs to one of them. */
export function useOneAtATimeByKey() {
  const once = useOneAtATime();
  const [running, setRunning] = useState<ReadonlySet<string>>(new Set());
  const mark = useCallback((key: string, on: boolean) => {
    setRunning((keys) => {
      const next = new Set(keys);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
  }, []);
  const run = useCallback(
    (write: () => Promise<unknown>, key: string) =>
      once(async () => {
        mark(key, true);
        try {
          await write();
        } finally {
          mark(key, false);
        }
      }, key),
    [once, mark],
  );
  return [run, (key: string) => running.has(key)] as const;
}
