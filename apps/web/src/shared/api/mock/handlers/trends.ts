import type { MockHandler } from './types';

/** Real-mode mock handler for /trends (owner: A1). Stub: passes every request on until the owner fills it. */
export const trendsHandler: MockHandler = () => undefined;
