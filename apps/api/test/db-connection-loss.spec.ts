import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { Pool, type PoolConfig } from 'pg';
import { AppDbService } from '../src/app-db/app-db.service';
import { PgUnitCorrectionRepository } from '../src/app-db/pg-unit-correction.repositories';
import { correctUnitCommand } from '../src/cli/unit-correction';
import { AllExceptionsFilter } from '../src/common/all-exceptions.filter';
import { guardStop, installStops } from '../src/common/stop-guard';
import { DbService } from '../src/db/db.service';
import { checkOut, ownClient, QUERY_TIMEOUT_MS } from '../src/db/pg-client';
import { PreviewDb } from '../src/db/preview-db';
import { cancelBackend, withQuerySignal } from '../src/db/query-cancel';
import { fakePg, type FakePg } from './fake-pg';
import { lineProxy } from './tcp-proxy';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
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
const poolOf = (db: AppDbService) =>
  (db as unknown as { pool: { totalCount: number; idleCount: number } }).pool;

describe('a connection that breaks while it is taken out of the pool', () => {
  let server: FakePg;
  let db: AppDbService;
  beforeEach(async () => {
    server = await fakePg();
    db = new AppDbService({ databaseUrl: server.url } as never);
  });
  afterEach(async () => {
    await db.onModuleDestroy();
    await server.close();
  });

  it('between two statements of a transaction: the caller is told once, the process stays up', async () => {
    const run = db.transaction(async (tx) => {
      await tx.query('SELECT 1');
      server.drop();
      await sleep(100); // the break arrives while no statement is running
      await tx.query('SELECT 2');
    });
    expect(await within(run, 2000)).toMatch(/not queryable|terminated/);
    expect(poolOf(db).totalCount).toBe(0);
    expect(server.statements).not.toContain('COMMIT');
    expect(await within(db.query('SELECT 3'), 2000)).toBe('done');
  });

  it('while a statement runs', async () => {
    const run = db.transaction((tx) => tx.query('SELECT silent'));
    await sleep(100);
    server.drop();
    expect(await within(run, 2000)).toMatch(/terminated/);
    expect(poolOf(db).totalCount).toBe(0);
  });

  it('in the branch a report run takes', async () => {
    const run = withQuerySignal(new AbortController().signal, () => db.query('SELECT silent'));
    await sleep(100);
    server.drop();
    expect(await within(run, 2000)).toMatch(/terminated/);
    expect(poolOf(db).totalCount).toBe(0);
  });
});

describe('the other clients the API holds', () => {
  let server: FakePg;
  beforeEach(async () => {
    server = await fakePg();
  });
  afterEach(() => server.close());

  it('a rule preview: the caller is told, the pool is clean again', async () => {
    const db = new PreviewDb({ databaseUrl: server.url } as never);
    const run = db.query('SELECT silent', []);
    await sleep(100);
    server.drop();
    expect(await within(run, 2000)).toMatch(/terminated/);
    expect(await within(db.query('SELECT 1', []), 2000)).toBe('done');
    await db.onModuleDestroy();
  });

  it('a client of its own (the unit correction), broken between two statements', async () => {
    const client = ownClient({ connectionString: server.url });
    await client.connect();
    await client.query('SELECT 1');
    server.drop();
    await sleep(100);
    expect(await within(client.query('SELECT 2'), 2000)).toMatch(/not queryable/);
    expect(await within(client.end(), 2000)).toBe('done');
  });
});

describe('a line that has gone silent', () => {
  it('every held statement is given up after 15 s, once, and the pools close', async () => {
    const server = await fakePg();
    const config = { databaseUrl: server.url } as never;
    const app = new AppDbService(config);
    const preview = new PreviewDb(config);
    const started = Date.now();
    const runs = [
      app.query('SELECT silent'),
      app.transaction((tx) => tx.query('SELECT silent')),
      preview.query('SELECT silent', []),
    ].map((p) => within(p, 25_000));
    expect(await Promise.all(runs)).toEqual(Array(3).fill('Query read timeout'));
    // not twice as long: no ROLLBACK waits behind the unanswered statement
    expect(Date.now() - started).toBeLessThan(22_000);
    expect(poolOf(app).totalCount).toBe(0);
    expect(server.statements).not.toContain('ROLLBACK');
    expect(
      await within(Promise.all([app.onModuleDestroy(), preview.onModuleDestroy()]), 3000),
    ).toBe('done');
    await server.close();
  }, 60_000);

  it('a stop ends after a few seconds', async () => {
    const server = await fakePg();
    server.silence();
    const exit = jest.fn();
    const started = Date.now();
    await guardStop(server.url, exit, { probeMs: 300, graceMs: 300 });
    await sleep(500);
    expect(exit).toHaveBeenCalledTimes(1);
    expect(Date.now() - started).toBeLessThan(3000);
    await server.close();
  });

  it('a stop on a database that answers is left alone', async () => {
    const server = await fakePg();
    const exit = jest.fn();
    await guardStop(server.url, exit, { probeMs: 300, graceMs: 100 });
    await sleep(400);
    expect(exit).not.toHaveBeenCalled();
    await server.close();
  });
});

describe('a refused save', () => {
  let server: FakePg;
  let db: AppDbService;
  beforeEach(async () => {
    server = await fakePg();
    db = new AppDbService({ databaseUrl: server.url } as never);
  });
  afterEach(async () => {
    await db.onModuleDestroy();
    await server.close();
  });

  it('keeps its healthy connection', async () => {
    const byServer = db.transaction((tx) => tx.query('SELECT refused'));
    expect(await within(byServer, 2000)).toBe('refused');
    expect(poolOf(db).idleCount).toBe(1);
    const byCaller = db.transaction(() => Promise.reject(new Error('changed by someone else')));
    expect(await within(byCaller, 2000)).toBe('changed by someone else');
    expect(poolOf(db).totalCount).toBe(1);
    expect(server.statements.filter((s) => s === 'ROLLBACK')).toHaveLength(2);
  });

  it('drops the connection when ROLLBACK fails; the caller gets the first error', async () => {
    server.refuseRollback = true;
    const run = db.transaction(() => Promise.reject(new Error('changed by someone else')));
    expect(await within(run, 2000)).toBe('changed by someone else');
    expect(poolOf(db).totalCount).toBe(0);
  });
});

describe('the shared helpers', () => {
  let server: FakePg;
  beforeEach(async () => {
    server = await fakePg();
  });
  afterEach(() => server.close());

  it('take their listener off a returned connection', async () => {
    const pool = new Pool({ connectionString: server.url, max: 1 });
    const counts: number[] = [];
    for (let i = 0; i < 3; i++) {
      const { client, release } = await checkOut(pool);
      counts.push(client.listenerCount('error'));
      release();
    }
    expect(new Set(counts).size).toBe(1);
    await pool.end();
  });

  it('give a cancel that gets no answer up after 3 s', async () => {
    expect(await within(cancelBackend(server.url, 1), 5000)).toBe('done');
    const job = new PreviewDb({ databaseUrl: server.url } as never).job();
    const end = (job as unknown as { terminate(pid: number): Promise<void> }).terminate(1);
    expect(await within(end, 5000)).toBe('done');
  }, 15_000);

  it('do not take a server that refuses the connection for a dead one', async () => {
    const line = await lineProxy('postgres://u:p@127.0.0.1:1/db');
    line.set('full');
    const exit = jest.fn();
    await guardStop(line.dsn, exit, { probeMs: 1000, graceMs: 100 });
    await sleep(400);
    expect(exit).not.toHaveBeenCalled();
    await line.close();
  });
});

describe('the ways the API is told to stop', () => {
  const install = () => {
    const signals = new EventEmitter();
    const stdin = new PassThrough();
    const guard = jest.fn();
    const close = jest.fn();
    installStops({ signals, env: { API_EXIT_ON_STDIN_CLOSE: '1' }, stdin, guard, close });
    return { signals, stdin, guard, close };
  };

  it('leaves Ctrl+Break alone, which Nest does not close on', () => {
    const { signals } = install();
    expect(signals.listenerCount('SIGBREAK')).toBe(0);
    expect(signals.listenerCount('SIGINT')).toBe(1);
    expect(signals.listenerCount('SIGTERM')).toBe(1);
  });

  it('guards a stop by signal; Nest closes', () => {
    const { signals, guard, close } = install();
    signals.emit('SIGTERM');
    expect(guard).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();
  });

  it('guards and closes when standard input closes', async () => {
    const { stdin, guard, close } = install();
    stdin.end();
    await sleep(50);
    expect(guard).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
  });
});

describe('what the user is told', () => {
  const answer = (error: Error) => {
    const send = jest.fn();
    const code = jest.fn(() => ({ send }));
    const host = { switchToHttp: () => ({ getResponse: () => ({ code }) }) };
    new AllExceptionsFilter().catch(error, host as never);
    return send.mock.calls[0]![0] as { statusCode: number; message: string };
  };

  it.each([
    new Error('Query read timeout'),
    new Error('Connection terminated unexpectedly'),
    new Error('Client has encountered a connection error and is not queryable'),
    Object.assign(new Error('getaddrinfo EAI_AGAIN db'), { code: 'EAI_AGAIN' }),
    ...['EPIPE', 'EHOSTUNREACH', 'ECONNREFUSED', '08006', '57P01', '53300'].map((code) =>
      Object.assign(new Error(`failed with ${code}`), { code }),
    ),
  ])('503 for %s', (error) => {
    expect(answer(error)).toMatchObject({ statusCode: 503, message: 'Database unavailable' });
  });

  it('an error with another code is not read by its text', () => {
    const typed = new Error('invalid input syntax for type integer: "Connection terminated"');
    expect(answer(Object.assign(typed, { code: '22P02' }))).toMatchObject({ statusCode: 500 });
  });
});

describe('the unit correction command', () => {
  it('holds a client that survives a break between two statements', async () => {
    const server = await fakePg();
    const db = await PgUnitCorrectionRepository.connect(server.url);
    await db.readOnly();
    server.drop();
    await sleep(100);
    expect(await within(db.readOnly(), 2000)).toMatch(/not queryable/);
    await db.close();
    await server.close();
  });

  it('says to run it again when the line broke', async () => {
    const connect = jest
      .spyOn(PgUnitCorrectionRepository, 'connect')
      .mockRejectedValue(new Error('Connection terminated unexpectedly'));
    const said: string[] = [];
    const io = { out: () => undefined, err: (l: string) => said.push(l) };
    const flags = new Map([
      ['meter', 'm'],
      ['counter', 'e'],
    ]);
    const env = { DATABASE_URL: 'postgres://u:p@127.0.0.1:1/db' };
    expect(await correctUnitCommand(flags, false, env, io as never)).toBe(1);
    expect(said).toEqual(['Connection terminated unexpectedly', 'Run the same command again.']);
    connect.mockRestore();
  });
});

describe('the time limit of a statement', () => {
  it('is longer than the server limit of every pool, which must end a statement first', async () => {
    expect(QUERY_TIMEOUT_MS).toBeGreaterThan(10_000);
    const config = { databaseUrl: 'postgres://u:p@127.0.0.1:1/db' } as never;
    for (const db of [new AppDbService(config), new DbService(config)]) {
      const { options } = (db as unknown as { pool: Pool & { options: PoolConfig } }).pool;
      expect(options.query_timeout).toBeGreaterThan(options.statement_timeout as number);
      await db.onModuleDestroy();
    }
  });
});
