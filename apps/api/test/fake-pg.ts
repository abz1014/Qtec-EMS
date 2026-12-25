/** A server that speaks just enough PostgreSQL to log a client in and answer statements, and can break the line. */
import { createServer, type AddressInfo, type Socket } from 'node:net';

/** A PostgreSQL message: one type byte, the length, the body. */
function message(type: string, body: Buffer): Buffer {
  const head = Buffer.alloc(5);
  head.write(type);
  head.writeInt32BE(body.length + 4, 1);
  return Buffer.concat([head, body]);
}
const READY = message('Z', Buffer.from('I'));

export interface FakePg {
  url: string;
  /** Every statement received, in order. */
  statements: string[];
  /** Ends every open connection from the server's side (a restarted server, a cut cable). */
  drop(): void;
  /** From now on nothing is answered, and new connections get no answer either: a silent line. */
  silence(): void;
  close(): Promise<void>;
}

/** Answers every statement with no rows, except one that mentions `silent`: never. */
export async function fakePg(): Promise<FakePg> {
  const sockets = new Set<Socket>();
  const statements: string[] = [];
  let dead = false;
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    sockets.add(socket);
    let started = false;
    socket.on('error', () => undefined);
    socket.on('data', (data) => {
      if (dead) return;
      if (!started) {
        started = true;
        socket.write(Buffer.concat([message('R', Buffer.alloc(4)), READY]));
      } else if (data[0] === 'Q'.charCodeAt(0)) {
        const sql = data.subarray(5, data.indexOf(0, 5)).toString();
        statements.push(sql);
        if (!sql.includes('silent'))
          socket.write(Buffer.concat([message('C', Buffer.from('SELECT 0\0')), READY]));
      } else if (data[0] === 'X'.charCodeAt(0)) socket.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return {
    url: `postgres://u:p@127.0.0.1:${(server.address() as AddressInfo).port}/db`,
    statements,
    drop: () => {
      for (const s of sockets) s.destroy();
      sockets.clear();
    },
    silence: () => {
      dead = true;
    },
    close: async () => {
      for (const s of sockets) s.destroy();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}
