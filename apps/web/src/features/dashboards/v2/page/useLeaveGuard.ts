import { useCallback, useEffect, useRef } from 'react';
import { useBlocker, type BlockerFunction } from 'react-router-dom';

export const DISCARD_TEXT = 'Discard your unsaved changes?';

/**
 * Asks before an unsaved draft is left: any in-app move that would drop or hide it, and a browser reload or
 * tab close. Not asked for /login (the session is over) or after the open item was deleted (LibraryV2 says
 * so in the navigation state). Returns `release`, to call before a move that must not ask.
 */
export function useLeaveGuard(dirty: boolean, itemId: string) {
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const shouldBlock = useCallback<BlockerFunction>(
    ({ currentLocation, nextLocation }) => {
      if (!dirtyRef.current || nextLocation.pathname === '/login') return false;
      if ((nextLocation.state as { deletedItem?: string } | null)?.deletedItem === itemId)
        return false;
      // the same page still in edit mode keeps the draft on screen
      return !(
        nextLocation.pathname === currentLocation.pathname &&
        new URLSearchParams(nextLocation.search).get('edit') === '1'
      );
    },
    [itemId],
  );
  const blocker = useBlocker(shouldBlock);
  useEffect(() => {
    if (blocker.state !== 'blocked') return;
    if (window.confirm(DISCARD_TEXT)) blocker.proceed();
    else blocker.reset();
  }, [blocker]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  return useCallback(() => {
    dirtyRef.current = false;
  }, []);
}
