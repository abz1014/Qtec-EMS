export const UPDATE_ANIMATION_MS = 300;

export function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/** Reduced motion: no animation at all. Otherwise a 300 ms update animation. */
export function animationOptions(reduced: boolean) {
  return reduced
    ? { animation: false, animationDuration: 0, animationDurationUpdate: 0 }
    : {
        animation: true,
        animationDuration: UPDATE_ANIMATION_MS,
        animationDurationUpdate: UPDATE_ANIMATION_MS,
        animationEasing: 'cubicOut' as const,
      };
}
