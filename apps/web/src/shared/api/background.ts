import { QueryClient, type QueryClientConfig } from '@tanstack/react-query';

/**
 * Background requests. The API slides a session's idle timer on every authenticated call, so an
 * auto-refreshing dashboard would keep a login alive for ever. A GET that the page starts on its own is marked
 * `X-Background: 1`; the API still checks it but does not count it as activity.
 *
 * Rule (one place, `isBackgroundRequest`): a GET is the person's only if it starts within USER_ACTIVE_MS of
 * the last real input (click, key, input, wheel, touch, Back/Forward) or of the page load (address bar, reload and the first
 * fetches after them count). Anything later is a timer, a live-stream frame, a reconnect or a window that moved
 * with the clock, whatever started it. This needs no list of "polling" queries. Two explicit overrides:
 * `runAsBackground` (stream error handler) and `runAsUser` (the kiosk keep-alive). Writes are never marked.
 */
export const BACKGROUND_HEADER = 'X-Background';

/** Input newer than this makes a GET count as the person's activity. */
export const USER_ACTIVE_MS = 5000;

const now = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

// Monotonic clock (performance.now), so a wall-clock step cannot fake or hide activity.
// The page load counts as input.
let lastInput = now();
let forceBackground = 0;
let forceUser = 0;

/** Record a real user input at `at` (performance.now() scale; the page does this itself, exported for tests). */
export function noteUserInput(at = now()): void {
  lastInput = at;
}

/** Is a GET started right now an automatic one? Read by `request()` only. */
export function isBackgroundRequest(): boolean {
  if (forceUser > 0) return false;
  if (forceBackground > 0) return true;
  return now() - lastInput >= USER_ACTIVE_MS;
}

function within<R>(fn: () => R, counter: 'bg' | 'user'): R {
  if (counter === 'bg') forceBackground += 1;
  else forceUser += 1;
  try {
    return fn();
  } finally {
    if (counter === 'bg') forceBackground -= 1;
    else forceUser -= 1;
  }
}

/** Requests `fn` starts synchronously are background whatever the last input was (stream handlers). */
export const runAsBackground = <R>(fn: () => R): R => within(fn, 'bg');

/** Requests `fn` starts synchronously count as activity (the kiosk keep-alive). */
export const runAsUser = <R>(fn: () => R): R => within(fn, 'user');

if (typeof window !== 'undefined') {
  // click, input and change also cover screen readers and voice control, which fire them without a pointer
  // or key event; popstate and a restored page (pageshow) cover Back and Forward.
  for (const e of [
    'pointerdown',
    'keydown',
    'wheel',
    'touchstart',
    'click',
    'input',
    'change',
    'popstate',
  ] as const) {
    window.addEventListener(e, () => noteUserInput(), { passive: true, capture: true });
  }
  window.addEventListener('pageshow', (ev) => {
    if (ev.persisted) noteUserInput();
  });
}

/** The app's QueryClient (marking is done in `request()`, so this is a plain client). */
export function createAppQueryClient(config?: QueryClientConfig): QueryClient {
  return new QueryClient(config);
}
