import { useCallback, useRef } from 'react';

/**
 * Runs a write only while no write of this lock is running, so a double click or a double Enter cannot send it
 * twice. A `disabled` button is not enough: the pending state of a mutation reaches the screen a moment later.
 * Nothing is queued: a second press while the first is running does nothing.
 */
export function useOneAtATime() {
  const running = useRef(false);
  return useCallback(async (write: () => Promise<unknown>): Promise<void> => {
    if (running.current) return;
    running.current = true;
    try {
      await write();
    } finally {
      running.current = false;
    }
  }, []);
}
