import { currentQuerySignal, QueryCancelled, withQuerySignal } from '../db/query-cancel';
import { FairLimiter } from './fair-limiter';

/** Tasks that end only when the test says so; `started` is the order in which they began. */
function harness() {
  const started: string[] = [];
  const open = new Map<string, (err?: Error) => void>();
  const tasks = (name: string, n: number) =>
    Array.from({ length: n }, (_, i) => () => {
      started.push(`${name}${i}`);
      return new Promise<void>((resolve, reject) => {
        open.set(`${name}${i}`, (err) => (err ? reject(err) : resolve()));
      });
    });
  const tick = () => new Promise((r) => setImmediate(r));
  const end = async (id: string, err?: Error) => {
    open.get(id)!(err);
    open.delete(id);
    await tick();
  };
  return { started, open, tasks, tick, end };
}

describe('FairLimiter', () => {
  it('runs at most `limit` tasks over all callers, and the callers take turns', async () => {
    const h = harness();
    const limit = new FairLimiter(3);
    const a = limit.run(h.tasks('a', 6));
    const b = limit.run(h.tasks('b', 6));
    const short = limit.run(h.tasks('c', 1));
    await h.tick();
    expect(h.started).toEqual(['a0', 'a1', 'a2']);
    expect(h.open.size).toBe(3);
    await h.end('a0');
    await h.end('a1');
    await h.end('a2');
    // the one-task caller has its turn as the third place comes free, with nine tasks of the others still waiting
    expect(h.started.slice(3)).toEqual(['b0', 'a3', 'c0']);
    while (h.open.size > 0) {
      expect(h.open.size).toBeLessThanOrEqual(3);
      await h.end([...h.open.keys()][0]!);
    }
    await Promise.all([a, b, short]);
    expect(h.started).toHaveLength(13);
  });

  it('new callers cannot stop the earlier ones', async () => {
    const h = harness();
    const limit = new FairLimiter(1);
    const all = [limit.run(h.tasks('old', 3))];
    for (let n = 0; n < 6; n++) {
      all.push(limit.run(h.tasks(`n${n}-`, 1)));
      await h.tick();
    }
    while (h.open.size > 0) await h.end([...h.open.keys()][0]!);
    await Promise.all(all);
    // the earlier caller gets every other place, not the last ones
    expect(h.started.indexOf('old2')).toBeLessThan(6);
  });

  it('a cancelled caller leaves the queue at once; its started task keeps its place until it ends', async () => {
    const h = harness();
    const limit = new FairLimiter(1);
    const stop = new AbortController();
    const a = limit.run(h.tasks('a', 3), stop.signal);
    const b = limit.run(h.tasks('b', 1));
    const gone = expect(a).rejects.toBeInstanceOf(QueryCancelled);
    await h.tick();
    stop.abort();
    await gone;
    expect(limit.waiting).toBe(1);
    expect(h.started).toEqual(['a0']);
    await h.end('a0');
    expect(h.started).toEqual(['a0', 'b0']);
    await h.end('b0');
    await b;
    await expect(limit.run(h.tasks('d', 1), stop.signal)).rejects.toBeInstanceOf(QueryCancelled);
  });

  it('a failed task (a timed out read) takes its caller out of the queue', async () => {
    const h = harness();
    const limit = new FairLimiter(1);
    const a = limit.run(h.tasks('a', 3));
    const b = limit.run(h.tasks('b', 1));
    const failed = expect(a).rejects.toThrow('statement timeout');
    await h.tick();
    await h.end('a0', new Error('statement timeout'));
    await failed;
    await h.end('b0');
    await b;
    expect(h.started).toEqual(['a0', 'b0']);
  });

  it('a task keeps the signal of its own caller, whoever frees the place', async () => {
    const limit = new FairLimiter(1);
    const own = new AbortController();
    const seen: (AbortSignal | undefined)[] = [];
    const first = withQuerySignal(new AbortController().signal, () => limit.run([async () => {}]));
    const second = withQuerySignal(own.signal, () =>
      limit.run([async () => void seen.push(currentQuerySignal())]),
    );
    await Promise.all([first, second]);
    expect(seen[0]).toBe(own.signal);
  });
});
