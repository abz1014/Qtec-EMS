import type { QueryClient, QueryKey } from '@tanstack/react-query';

interface Run {
  dirty: boolean;
  done: Promise<void>;
}
const running = new Map<string, Run>();

/**
 * Mark the queries under `queryKey` stale and refetch the active ones WITHOUT cancelling a request that is
 * already in flight (the default `invalidateQueries` aborts it, which shows up as a failed request: an
 * acknowledge, a saved view and an alarm frame often land within milliseconds of a poll, X3Q-P3-03/-04).
 *
 * An in-flight request may have started before the change that asked for this refresh, so once it has
 * finished the queries are refetched one more time; calls that arrive meanwhile share that pass. The list
 * therefore always ends on data read after the last call, with no request aborted on the way.
 */
export function refreshQueries(qc: QueryClient, queryKey: QueryKey): Promise<void> {
  const id = JSON.stringify(queryKey);
  const active = running.get(id);
  if (active) {
    active.dirty = true;
    return active.done;
  }
  const invalidate = () => qc.invalidateQueries({ queryKey }, { cancelRefetch: false });
  if (qc.isFetching({ queryKey }) === 0) return invalidate();
  const run: Run = { dirty: false, done: Promise.resolve() };
  run.done = (async () => {
    try {
      await invalidate(); // joins the request in flight and waits for it
      do {
        run.dirty = false;
        await invalidate(); // a fresh read, started after every call so far
      } while (run.dirty);
    } finally {
      running.delete(id);
    }
  })();
  running.set(id, run);
  return run.done;
}
