import { useRouteError } from 'react-router-dom';

const KEY = 'qtech-chunk-reload';

/**
 * A tab left open across a deploy asks for chunk files that no longer exist (`vite:preloadError`). Reload once to pick
 * up the new build; the sessionStorage flag stops a reload loop if the file is really missing. Returns true when it reloaded.
 */
export function reloadOnPreloadError(
  event: { preventDefault(): void },
  reload: () => void = () => globalThis.location.reload(),
  storage: Pick<Storage, 'getItem' | 'setItem'> = sessionStorage,
): boolean {
  try {
    if (storage.getItem(KEY)) return false;
    storage.setItem(KEY, '1');
  } catch {
    return false;
  }
  event.preventDefault();
  reload();
  return true;
}

export function installChunkReload() {
  window.addEventListener('vite:preloadError', (e) => reloadOnPreloadError(e));
}

/** Route error screen: offers a reload instead of React Router's default error page. */
export function RouteError() {
  const error = useRouteError();
  const message = error instanceof Error ? error.message : 'Something went wrong.';
  return (
    <div role="alert" style={{ padding: 24 }}>
      <h1>This page could not be loaded</h1>
      <p>{message}</p>
      <p>The app may have been updated. Reload to get the latest version.</p>
      <button type="button" onClick={() => globalThis.location.reload()}>
        Reload
      </button>
    </div>
  );
}
