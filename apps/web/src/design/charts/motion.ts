export const UPDATE_ANIMATION_MS = 300;

export function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/**
 * Reduced motion: no animation at all. Otherwise a 300 ms animation when data changes, but no intro
 * animation: the first frame of a stacked-bar intro is zero-height bars and an undrawn line, and a page
 * whose animation frames are paused (background tab, embedded preview) stays on that frame and shows
 * thin floating dashes instead of a chart.
 */
export function animationOptions(reduced: boolean) {
  return reduced
    ? { animation: false, animationDuration: 0, animationDurationUpdate: 0 }
    : {
        animation: true,
        animationDuration: 0,
        animationDurationUpdate: UPDATE_ANIMATION_MS,
        animationEasing: 'cubicOut' as const,
      };
}
