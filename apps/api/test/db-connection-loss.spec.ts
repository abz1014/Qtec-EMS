import { AppDbService } from '../src/app-db/app-db.service';
import { guardStop } from '../src/common/stop-guard';
import { ownClient } from '../src/db/pg-client';
import { PreviewDb } from '../src/db/preview-db';
import { withQuerySignal } from '../src/db/query-cancel';
import { fakePg, type FakePg } from './fake-pg';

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
