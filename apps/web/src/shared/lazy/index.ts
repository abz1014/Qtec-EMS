import { lazy, type ComponentType, type LazyExoticComponent } from 'react';

type Importer = () => Promise<unknown>;

const prefetchers: Array<{ prefix: string; load: Importer }> = [];
const started = new Set<Importer>();

/**
 * React.lazy for a named export, registered so the chunk can be prefetched for the given path
 * prefixes (hover/focus of a nav link). Keep the shell, auth bootstrap and live store out of lazy.
 */
export function lazyPage<M extends Record<string, unknown>, K extends keyof M>(
  load: () => Promise<M>,
  name: K,
  prefetchPaths: string[] = [],
): LazyExoticComponent<ComponentType> & { preload: () => void } {
  const Comp = lazy(async () => ({ default: (await load())[name] as ComponentType }));
  for (const prefix of prefetchPaths) prefetchers.push({ prefix, load });
  return Object.assign(Comp, { preload: () => void load().catch(() => undefined) });
}

/** Start downloading the chunk(s) for a route path; safe to call repeatedly. */
export function prefetchRoute(path: string): void {
  for (const { prefix, load } of prefetchers) {
    if (path === prefix || path.startsWith(`${prefix}/`)) {
      if (started.has(load)) continue;
      started.add(load);
      load().catch(() => started.delete(load));
    }
  }
}
