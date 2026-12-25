import type { Pool } from 'pg';
import { QueryCancelled, poolQuery, withQuerySignal } from './query-cancel';

describe('poolQuery', () => {
  it('sends nothing when the signal aborted while it waited for a connection', async () => {
    const ac = new AbortController();
    const query = jest.fn();
    const release = jest.fn();
    const pool = {
      connect: async () => {
        ac.abort(); // aborted while the pool was handing out the connection
        return { query, release, processID: 1, on: jest.fn(), off: jest.fn() };
      },
    } as unknown as Pool;
    await expect(
      withQuerySignal(ac.signal, () => poolQuery(pool, 'postgres://127.0.0.1:1/x', 'SELECT 1', [])),
    ).rejects.toBeInstanceOf(QueryCancelled);
    expect(query).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledWith(); // returned to the pool, not ended
  });
});
