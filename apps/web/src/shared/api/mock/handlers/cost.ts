import type { MockHandler } from './types';

/** Real-mode mock handler for /cost (owner: K1). Stub: passes every request on until the owner fills it. */
export const costHandler: MockHandler = () => undefined;
