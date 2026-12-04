/** Fixture-mode live source (owner: FX1). `null` = MockEventSource keeps using the simulated engine. */
export interface FixtureLiveSource {
  backfill(): unknown[];
  snapshot(): unknown;
  tick(): unknown[];
}
export const fixtureLiveSource: FixtureLiveSource | null = null;
