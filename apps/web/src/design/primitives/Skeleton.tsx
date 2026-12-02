export interface SkeletonProps {
  width?: number | string;
  height?: number | string;
}

export function Skeleton({ width = '100%', height = 16 }: SkeletonProps) {
  return (
    <div className="q-skel" aria-hidden="true" style={{ width, height }} data-testid="skeleton" />
  );
}
