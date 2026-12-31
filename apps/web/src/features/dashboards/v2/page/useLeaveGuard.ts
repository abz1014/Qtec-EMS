import { useCallback, useEffect, useRef } from 'react';
import { useBlocker, type BlockerFunction } from 'react-router-dom';

export const DISCARD_TEXT = 'Discard your unsaved changes?';
export const SAVING_TEXT = 'Saving is still running. Leave anyway? The change may still be saved.';

/**
 * Asks `question` before the editor is left while there is one (an unsaved draft, a running Save): any in-app
 * move that would drop or hide it, and a browser reload or tab close. `onLeave` runs on OK. Not asked for
 * /login (the session is over) or after the open item was deleted (LibraryV2 says so in the navigation
 * state). Returns `release`, to call before a move that must not ask.
 */
export function useLeaveGuard(question: string | null, itemId: string, onLeave: () => void) {
  const questionRef = useRef(question);
  questionRef.current = question;
  const leaveRef = useRef(onLeave);
  leaveRef.current = onLeave;
  const shouldBlock = useCallback<BlockerFunction>(
    ({ currentLocation, nextLocation }) => {
      if (!questionRef.current || nextLocation.pathname === '/login') return false;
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
    const ask = questionRef.current;
    if (ask && !window.confirm(ask)) return blocker.reset();
    leaveRef.current();
    blocker.proceed();
  }, [blocker]);
  const warns = question !== null;
  useEffect(() => {
    if (!warns) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [warns]);
  return useCallback(() => {
    questionRef.current = null;
  }, []);
}
