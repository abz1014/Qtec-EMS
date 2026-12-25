import { useCallback, useRef } from 'react';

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
