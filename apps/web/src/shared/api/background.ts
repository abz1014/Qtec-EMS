import { QueryClient, type QueryClientConfig } from '@tanstack/react-query';

/**
 * Background requests. The API slides a session's idle timer on every authenticated call, so an
 * auto-refreshing dashboard would keep a login alive for ever. Requests that a timer (not a person) starts
 * are marked `X-Background: 1`; the API still checks them but does not count them as activity.
 *
 * One place does the marking: `createAppQueryClient` wraps the queryFn of every query that polls
 * (`refetchInterval`), unless a person touched the page in the last few seconds (a range change on a live
 * chart is the person's doing, so it counts).
 */
export const BACKGROUND_HEADER = 'X-Background';

/** Input newer than this makes a poll's fetch count as the person's activity. */
export const USER_ACTIVE_MS = 5000;

let depth = 0;
let lastInput = Number.NEGATIVE_INFINITY;

/** True while a polling query's function is starting its request. Read by `request()` only. */
export const inBackgroundRequest = (): boolean => depth > 0;

/** Record a real user input at `at` (the page does this itself; exported for tests). */
export function noteUserInput(at = Date.now()): void {
  lastInput = at;
}

if (typeof window !== 'undefined') {
  for (const e of ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const) {
    window.addEventListener(e, () => noteUserInput(), { passive: true, capture: true });
  }
}

const WRAPPED = Symbol('qtech.background');

type AnyFn = (...args: never[]) => unknown;

/** Run `fn` so any request it starts synchronously is marked background (when nobody is using the page). */
function asBackground<R>(fn: () => R): R {
  if (Date.now() - lastInput < USER_ACTIVE_MS) return fn();
  depth += 1;
  try {
    return fn();
  } finally {
    depth -= 1;
  }
}

/** A QueryClient whose polling queries send their requests as background (see the file comment). */
export function createAppQueryClient(config?: QueryClientConfig): QueryClient {
  const client = new QueryClient(config);
  const base = client.defaultQueryOptions.bind(client);
  client.defaultQueryOptions = ((options: unknown) => {
    const o = base(options as never) as { refetchInterval?: unknown; queryFn?: unknown };
    if (o.refetchInterval && typeof o.queryFn === 'function' && !(o.queryFn as never)[WRAPPED]) {
      const inner = o.queryFn as AnyFn;
      const wrapped = ((...args: never[]) => asBackground(() => inner(...args))) as AnyFn;
      (wrapped as unknown as Record<symbol, boolean>)[WRAPPED] = true;
      o.queryFn = wrapped;
    }
    return o;
  }) as typeof client.defaultQueryOptions;
  return client;
}
