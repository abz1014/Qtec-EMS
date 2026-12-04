import type { MockHandler } from '../../../handlers/types';

/** Fixture-mode handler (owner: FX1). Stub: passes every request on until the owner fills it. */
export const hierarchyHandler: MockHandler = () => undefined;
