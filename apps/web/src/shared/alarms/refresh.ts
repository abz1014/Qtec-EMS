import type { QueryClient, QueryKey } from '@tanstack/react-query';

interface Run {
  dirty: boolean;
  done: Promise<void>;
}
/** One table per QueryClient, so two clients (tests, a second app) never share a run. */
const runs = new WeakMap<QueryClient, Map<string, Run>>();
/** A request that hangs must not hold a refresh run open: after this long the run ends and later calls go ahead. */
export const REFRESH_MAX_WAIT_MS = 15_000;

const within = (p: Promise<unknown>, ms: number) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    void p.then(
      () => (clearTimeout(t), resolve()),
      () => (clearTimeout(t), resolve()),
    );
  });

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
  let running = runs.get(qc);
  if (!running) runs.set(qc, (running = new Map()));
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
      await within(invalidate(), REFRESH_MAX_WAIT_MS); // joins the request in flight and waits for it
      do {
        run.dirty = false;
        await within(invalidate(), REFRESH_MAX_WAIT_MS); // a fresh read, started after every call so far
      } while (run.dirty);
    } finally {
      running!.delete(id);
    }
  })();
  running.set(id, run);
  return run.done;
}
