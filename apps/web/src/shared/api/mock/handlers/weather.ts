import type { MockHandler } from './types';

/** Real-mode mock handler for /weather (owner: W1). Stub: passes every request on until the owner fills it. */
export const weatherHandler: MockHandler = () => undefined;
