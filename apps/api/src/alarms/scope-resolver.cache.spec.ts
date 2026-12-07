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
});
