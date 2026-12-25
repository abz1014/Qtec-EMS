import { createServer, type AddressInfo, type Socket } from 'node:net';
import { withQuerySignal } from './query-cancel';
import { DbService } from './db.service';

/** A PostgreSQL message: one type byte, the length, the body. */
function message(type: string, body: Buffer): Buffer {
  const head = Buffer.alloc(5);
  head.write(type);
  head.writeInt32BE(body.length + 4, 1);
  return Buffer.concat([head, body]);
}
const READY = message('Z', Buffer.from('I'));

/** Logs everyone in and answers every statement with no rows, except one that mentions `silent`: never. */
async function fakeServer() {
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    let started = false;
    socket.on('error', () => undefined);
    socket.on('data', (data) => {
      if (!started) {
        started = true;
        socket.write(Buffer.concat([message('R', Buffer.alloc(4)), READY]));
      } else if (data[0] === 'Q'.charCodeAt(0) && !data.includes('silent')) {
        socket.write(Buffer.concat([message('C', Buffer.from('SELECT 0\0')), READY]));
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return {
    url: `postgres://u:p@127.0.0.1:${(server.address() as AddressInfo).port}/db`,
    close: async () => {
      for (const s of sockets) s.destroy();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

/** The outcome of a promise, or `waiting` when it has none within `ms`. */
const within = (p: Promise<unknown>, ms: number): Promise<string> => {
  let t: NodeJS.Timeout | undefined;
  return Promise.race([
    p.then(
      () => 'done',
      (e: Error) => e.message,
    ),
    new Promise<string>((r) => (t = setTimeout(() => r('waiting'), ms))),
  ]).finally(() => clearTimeout(t));
};

describe('DbService on a database that stops answering', () => {
  it('gives up every read after 15 s, frees its connections and stops cleanly', async () => {
    const server = await fakeServer();
    const db = new DbService({ databaseUrl: server.url } as never);
    const pool = (db as unknown as { pool: { totalCount: number } }).pool;
    try {
      const reads = [
        db.query('SELECT silent 1'),
        db.query('SELECT silent 2'),
        // the branch a report run or a preview takes
        withQuerySignal(new AbortController().signal, () => db.query('SELECT silent 3')),
      ];
      const outcomes = await Promise.all(reads.map((r) => within(r, 17_000)));
      expect(outcomes).toEqual(Array(3).fill('Query read timeout'));
      expect(pool.totalCount).toBe(0);
      expect(await within(db.query('SELECT 1'), 2000)).toBe('done');
      const last = within(db.query('SELECT silent 4'), 17_000);
      await new Promise((r) => setTimeout(r, 200)); // the read is on the wire
      expect(await within(db.onModuleDestroy(), 17_000)).toBe('done');
      expect(await last).toBe('Query read timeout');
    } finally {
      await server.close();
    }
  }, 60_000);
});
