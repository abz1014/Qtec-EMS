/** A line between the API and a real database that a test can cut, or make silent. */
import { connect, createServer, type AddressInfo, type Socket } from 'node:net';

export interface LineProxy {
  /** The database's DSN, led through the proxy. */
  dsn: string;
  /** `up`: passes everything. `cut`: ends every connection, refuses new ones. `silent`: passes nothing, ends nothing.
   * `full`: open connections work, a new one is refused as by a server with no free connection (53300). */
  set(state: 'up' | 'cut' | 'silent' | 'full'): void;
  close(): Promise<void>;
}

const fields = Buffer.from('SFATAL\0VFATAL\0C53300\0Msorry, too many clients already\0\0');
const TOO_MANY = Buffer.concat([Buffer.from('E'), Buffer.alloc(4), fields]);
TOO_MANY.writeInt32BE(fields.length + 4, 1);

export async function lineProxy(databaseDsn: string): Promise<LineProxy> {
  const target = new URL(databaseDsn);
  const sockets = new Set<Socket>();
  let state: 'up' | 'cut' | 'silent' | 'full' = 'up';
  const cut = () => {
    for (const s of sockets) s.destroy();
    sockets.clear();
  };
  const server = createServer((client) => {
    if (state === 'cut') return void client.destroy();
    if (state === 'full') {
      client.on('error', () => undefined);
      return void client.once('data', () => client.end(TOO_MANY));
    }
    const db = connect(Number(target.port || 5432), target.hostname);
    for (const [from, to] of [
      [client, db],
      [db, client],
    ]) {
      sockets.add(from);
      from.on('data', (data) => {
        if (state !== 'silent') to.write(data);
      });
      from.on('error', () => undefined);
      from.on('close', () => {
        sockets.delete(from);
        to.destroy();
      });
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const through = new URL(databaseDsn);
  through.hostname = '127.0.0.1';
  through.port = String((server.address() as AddressInfo).port);
  return {
    dsn: through.toString(),
    set: (next) => {
      state = next;
      if (next === 'cut') cut();
    },
    close: async () => {
      cut();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}
