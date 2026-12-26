import { ScopeResolver } from './scope-resolver';

describe('ScopeResolver cache and HierarchyService.onSaved', () => {
  it('drops the cached directory when the hierarchy is saved and tells the host', async () => {
    const listeners = new Set<() => void>();
    const hierarchy = {
      onSaved: (l: () => void) => {
        listeners.add(l);
        return () => listeners.delete(l);
      },
    };
    const repo = {
      getCurrent: jest.fn(async () => ({ revision: 1, nodes: [] })),
      listSiteDevices: jest.fn(async () => [{ id: 'm1', name: 'M1', enabled: true }]),
    };
    const r = new ScopeResolver(repo as never, hierarchy as never);
    r.now = () => 1_000;
    const invalidated = jest.fn();
    r.onInvalidated(invalidated);
    r.onModuleInit();
    expect(listeners.size).toBe(1);

    await r.directory('s1');
    await r.directory('s1');
    expect(repo.getCurrent).toHaveBeenCalledTimes(1); // cached

    listeners.forEach((l) => l()); // HierarchyService.onSaved fires
    expect(invalidated).toHaveBeenCalledTimes(1);
    await r.directory('s1');
    expect(repo.getCurrent).toHaveBeenCalledTimes(2); // reloaded

    r.onModuleDestroy();
    expect(listeners.size).toBe(0);
  });

  it('does not cache a load that was overtaken by an invalidation', async () => {
    let release!: () => void;
    const gate = new Promise<void>((res) => (release = res));
    const repo = {
      getCurrent: jest.fn(async () => {
        await gate;
        return { revision: 1, nodes: [] };
      }),
      listSiteDevices: jest.fn(async () => []),
    };
    const r = new ScopeResolver(repo as never, { onSaved: () => () => undefined } as never);
    r.now = () => 1_000;
    const inflight = r.directory('s1');
    r.invalidate(); // the hierarchy is saved while the first read is still running
    release();
    await inflight;
    await r.directory('s1');
    expect(repo.getCurrent).toHaveBeenCalledTimes(2); // the stale result was not kept
  });
});

describe('ScopeResolver replaced meters (F-11)', () => {
  const directory = async (list?: () => Promise<unknown>) =>
    new ScopeResolver(
      {
        getCurrent: async () => ({ revision: 1, nodes: [] }),
        listSiteDevices: async () => [],
      } as never,
      {} as never,
      list ? ({ list } as never) : undefined,
    ).directory('s1');

  it('takes the old meter of every replacement that is not undone', async () => {
    const dir = await directory(async () => [
      { oldDeviceId: 'a', newDeviceId: 'b', undoneAt: null },
      { oldDeviceId: 'b', newDeviceId: 'c', undoneAt: null },
      { oldDeviceId: 'x', newDeviceId: 'y', undoneAt: new Date(0) },
    ]);
    expect(dir.replacedIds).toEqual(['a', 'b']);
  });

  it('has none where no links are kept (SQL Server, or no repository)', async () => {
    expect((await directory(async () => 'not_available')).replacedIds).toEqual([]);
    expect((await directory()).replacedIds).toEqual([]);
  });
});
