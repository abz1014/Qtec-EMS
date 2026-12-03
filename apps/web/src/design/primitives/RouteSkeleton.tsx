import { Skeleton } from './Skeleton';

/**
 * Loading placeholder shown while a lazy route chunk downloads. It reserves a page-shaped block
 * (title row, toolbar and a content panel) so the layout does not jump when the page arrives.
 * The shimmer comes from `.q-skel`, which the global reduced-motion rule already neutralises.
 */
export function RouteSkeleton() {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      className="space-y-5"
      style={{ minHeight: '60vh' }}
      data-testid="route-skeleton"
    >
      <span className="sr-only">Loading page</span>
      <Skeleton width={220} height={32} />
      <Skeleton width="100%" height={40} />
      <Skeleton width="100%" height={320} />
    </div>
  );
}
