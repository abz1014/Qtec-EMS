import type { MockHandler } from '../../../handlers/types';

/** Fixture-mode handler (owner: FX2). Stub: passes every request on until the owner fills it. */
export const balanceHandler: MockHandler = () => undefined;
