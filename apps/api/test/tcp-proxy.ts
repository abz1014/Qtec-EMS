/** A line between the API and a real database that a test can cut, or make silent. */
import { connect, createServer, type AddressInfo, type Socket } from 'node:net';

export interface LineProxy {
  /** The database's DSN, led through the proxy. */
  dsn: string;
  /** `up`: passes everything. `cut`: ends every connection, refuses new ones. `silent`: passes nothing, ends nothing. */
  set(state: 'up' | 'cut' | 'silent'): void;
  close(): Promise<void>;
}

export async function lineProxy(databaseDsn: string): Promise<LineProxy> {
  const target = new URL(databaseDsn);
  const sockets = new Set<Socket>();
  let state: 'up' | 'cut' | 'silent' = 'up';
  const cut = () => {
    for (const s of sockets) s.destroy();
    sockets.clear();
  };
  const server = createServer((client) => {
    if (state === 'cut') return void client.destroy();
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
