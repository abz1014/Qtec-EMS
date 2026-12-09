import { BadRequestException, UnprocessableEntityException } from '@nestjs/common';
import { ScopeResolver } from './scope-resolver';
import { AlarmRulesController } from './alarm-rules.controller';
import { AlarmRulesService } from './alarm-rules.service';

const RULE = '77777777-7777-4777-8777-777777777777';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

function service(sites: string[]) {
  const rules = { setSystemOverride: jest.fn(async () => undefined) };
  const host = { requestRebuild: jest.fn(async () => undefined) };
  const svc = new AlarmRulesService(
    rules as Any,
    {} as Any,
    {} as Any,
    { siteIds: async () => sites } as Any,
    host as Any,
  );
  return { svc, rules, host };
}

const dto = (over: Record<string, unknown>) => ({
  id: RULE,
  siteId: 's1',
  builtIn: false,
  enabled: true,
  priority: 'high',
  revision: 1,
  ...over,
});

describe('PATCH /alarms/rules/:id site handling', () => {
  it('rejects a siteId that is not the site of a uuid rule (400)', async () => {
    const { svc } = service(['s1', 's2']);
    jest.spyOn(svc, 'get').mockResolvedValue(dto({}) as Any);
    await expect(
      svc.patch(RULE, { enabled: false }, null, { username: 'u' }, 's2'),
    ).rejects.toThrow(BadRequestException);
  });

  it('accepts the rule own site, and no siteId at all, for a uuid rule', async () => {
    const { svc } = service(['s1', 's2']);
    jest.spyOn(svc, 'get').mockResolvedValue(dto({}) as Any);
    // past the site check the next step needs the repository: it fails there, not with a 400
    for (const site of ['s1', undefined]) {
      await expect(
        svc.patch(RULE, { enabled: false }, null, { username: 'u' }, site),
      ).rejects.not.toThrow(BadRequestException);
    }
  });

  it('refuses a built-in override for a non-primary site (422) and stores nothing', async () => {
    const { svc, rules } = service(['s1', 's2']);
    jest
      .spyOn(svc, 'get')
      .mockResolvedValue(dto({ id: 'sys.comm_lost', siteId: 's2', builtIn: true }) as Any);
    await expect(
      svc.patch('sys.comm_lost', { priority: 'low' }, null, { username: 'u' }, 's2'),
    ).rejects.toThrow(UnprocessableEntityException);
    expect(rules.setSystemOverride).not.toHaveBeenCalled();
  });

  it('stores a built-in override for the primary site', async () => {
    const { svc, rules } = service(['s2', 's1']);
    jest
      .spyOn(svc, 'get')
      .mockResolvedValue(dto({ id: 'sys.comm_lost', siteId: 's1', builtIn: true }) as Any);
    await svc.patch('sys.comm_lost', { priority: 'low' }, null, { username: 'u' }, 's1');
    expect(rules.setSystemOverride).toHaveBeenCalledWith('s1', 'sys.comm_lost', expect.anything());
  });
});

describe('PATCH audit detail', () => {
  it('records the site of the rule, built-in rules included', async () => {
    const record = jest.fn(async () => undefined);
    const rule = dto({ id: 'sys.comm_lost', siteId: 's1', builtIn: true, type: 'system' });
    const rules = { patch: jest.fn(async () => ({ rule, before: { ...rule, enabled: false } })) };
    const ctl = new AlarmRulesController(rules as Any, { record } as Any, {} as Any);
    await ctl.patch('sys.comm_lost', { enabled: true }, { siteId: 's1' }, undefined, {
      user: { username: 'eng' },
    } as Any);
    expect(rules.patch).toHaveBeenCalledWith(
      'sys.comm_lost',
      { enabled: true },
      null,
      { username: 'eng' },
      's1',
    );
    expect(record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: 'alarm_rule_enable',
        detail: expect.objectContaining({ siteId: 's1', builtIn: true }),
      }),
    );
  });
});

describe('demand rule source (sum or one pinned meter)', () => {
  const node = (id: string, parentId: string | null, kind: string, over = {}) => ({
    id,
    parentId,
    kind,
    name: id,
    deviceId: null,
    isTotal: false,
    sortOrder: 0,
    path: `/${id}/`,
    depth: 0,
    ...over,
  });
  const nodes = [
    node('site', null, 'site', { path: '/site/' }),
    node('a', 'site', 'area', { path: '/site/a/' }),
    node('ma', 'a', 'meter', { deviceId: 'm1', path: '/site/a/ma/' }),
    node('mb', 'site', 'meter', { deviceId: 'm2', path: '/site/mb/' }),
  ];
  const dir = {
    siteId: 's1',
    nodes,
    nodeById: new Map(nodes.map((n) => [n.id, n])),
    nodeByDevice: new Map(),
    devices: new Map([
      ['m1', { id: 'm1', name: 'm1', enabled: true }],
      ['m2', { id: 'm2', name: 'm2', enabled: true }],
      ['old', { id: 'old', name: 'old', enabled: false }],
    ]),
    enabledIds: ['m1', 'm2'],
    retiredIds: ['old'],
    loadedAt: 0,
  };
  const doc = (source: unknown, scope: unknown = { kind: 'all' }) =>
    ({ type: 'demand_mdi', name: 'D', priority: 'high', scope, source }) as Any;

  function setup() {
    const resolver = new ScopeResolver({} as Any, {} as Any);
    jest.spyOn(resolver, 'directory').mockResolvedValue(dir as Any);
    const rules = {
      get: jest.fn(),
      update: jest.fn(async () => {
        throw new Error('stop after validation');
      }),
    };
    const svc = new AlarmRulesService(rules as Any, {} as Any, {} as Any, resolver, {
      requestRebuild: async () => undefined,
    } as Any);
    return { svc, rules, check: (d: unknown) => (svc as Any).checkDocScope('s1', d) };
  }

  it('accepts sum (also with no field) and a valid pinned meter', async () => {
    const { check } = setup();
    await expect(check(doc(undefined))).resolves.toBeUndefined();
    await expect(check(doc({ mode: 'sum' }))).resolves.toBeUndefined();
    await expect(check(doc({ mode: 'meter', deviceId: 'm2' }))).resolves.toBeUndefined();
    await expect(
      check(
        doc({ mode: 'meter', deviceId: 'm1' }, { kind: 'node', id: 'a', includeDescendants: true }),
      ),
    ).resolves.toBeUndefined();
  });

  it('rejects an unknown meter, a retired meter and a meter outside the rule node with 400', async () => {
    const { check } = setup();
    await expect(check(doc({ mode: 'meter', deviceId: 'ghost' }))).rejects.toThrow(
      new BadRequestException('pinned meter "ghost" does not exist in the site'),
    );
    await expect(check(doc({ mode: 'meter', deviceId: 'old' }))).rejects.toThrow(/is retired/);
    await expect(
      check(
        doc({ mode: 'meter', deviceId: 'm2' }, { kind: 'node', id: 'a', includeDescendants: true }),
      ),
    ).rejects.toThrow(/not under the rule node/);
    await expect(
      check(doc({ mode: 'meter', deviceId: 'm1' }, { kind: 'devices', ids: ['m1'] })),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('PATCH accepts source on a demand document rule and validates it', async () => {
    const { svc, rules } = setup();
    const cur = {
      id: RULE,
      siteId: 's1',
      kind: 'demand_mdi',
      legacy: false,
      isSystemOverride: false,
      doc: doc(undefined),
    };
    rules.get.mockResolvedValue(cur);
    jest.spyOn(svc, 'get').mockResolvedValue({ id: RULE, siteId: 's1', builtIn: false } as Any);
    await expect(
      svc.patch(RULE, { source: { mode: 'meter', deviceId: 'ghost' } }, null, { username: 'u' }),
    ).rejects.toThrow(BadRequestException);
    expect(rules.update).not.toHaveBeenCalled();
    await expect(
      svc.patch(RULE, { source: { mode: 'meter', deviceId: 'm2' } }, null, { username: 'u' }),
    ).rejects.toThrow('stop after validation');
    expect(rules.update).toHaveBeenCalledWith(
      RULE,
      { doc: expect.objectContaining({ source: { mode: 'meter', deviceId: 'm2' } }) },
      null,
      expect.any(Date),
    );
  });

  it('PATCH source is refused (400) on a W5 rule, a non-demand rule and a built-in rule', async () => {
    const { svc, rules } = setup();
    jest.spyOn(svc, 'get').mockResolvedValue({ id: RULE, siteId: 's1', builtIn: false } as Any);
    for (const cur of [
      { kind: 'demand_mdi', legacy: true },
      { kind: 'threshold', legacy: false },
    ]) {
      rules.get.mockResolvedValue({
        id: RULE,
        siteId: 's1',
        isSystemOverride: false,
        doc: {},
        ...cur,
      });
      await expect(
        svc.patch(RULE, { source: { mode: 'sum' } }, null, { username: 'u' }),
      ).rejects.toThrow(BadRequestException);
    }
    jest
      .spyOn(svc, 'get')
      .mockResolvedValue({ id: 'sys.comm_lost', siteId: 's1', builtIn: true } as Any);
    const ctl = svc as Any;
    ctl.resolver.siteIds = async () => ['s1'];
    await expect(
      svc.patch('sys.comm_lost', { source: { mode: 'sum' } }, null, { username: 'u' }),
    ).rejects.toThrow(BadRequestException);
  });

  it('audits the source on PATCH and on create', async () => {
    const record = jest.fn(async () => undefined);
    const rule = {
      id: RULE,
      siteId: 's1',
      builtIn: false,
      type: 'demand_mdi',
      name: 'D',
      scopeNodeId: null,
      enabled: true,
      priority: 'high',
      doc: {},
    };
    const rules = {
      patch: jest.fn(async () => ({ rule, before: { ...rule, doc: {} } })),
      createDoc: jest.fn(async () => rule),
    };
    const ctl = new AlarmRulesController(rules as Any, { record } as Any, {} as Any);
    const req = { user: { username: 'eng' } } as Any;
    const source = { mode: 'meter', deviceId: 'm2' };
    await ctl.patch(RULE, { source }, {}, undefined, req);
    expect(record).toHaveBeenLastCalledWith(
      req,
      expect.objectContaining({
        action: 'alarm_rule_update',
        detail: expect.objectContaining({ source: { from: { mode: 'sum' }, to: source } }),
      }),
    );
    await ctl.create(
      {
        type: 'demand_mdi',
        name: 'D',
        priority: 'high',
        scope: { kind: 'all' },
        source,
        siteId: 's1',
      },
      req,
    );
    expect(record).toHaveBeenLastCalledWith(
      req,
      expect.objectContaining({
        action: 'alarm_rule_create',
        detail: expect.objectContaining({ source }),
      }),
    );
  });
});

describe('PUT audits the demand source', () => {
  const setup = () => {
    const record = jest.fn(async () => undefined);
    const rule = { id: RULE, type: 'demand_mdi', name: 'D', revision: 3 };
    const replaceDoc = jest.fn(async () => rule);
    const ctl = new AlarmRulesController({ replaceDoc } as Any, { record } as Any, {} as Any);
    return { record, replaceDoc, ctl, req: { user: { username: 'eng' } } as Any };
  };
  const body = (source?: unknown) => ({
    type: 'demand_mdi',
    name: 'D',
    priority: 'high',
    scope: { kind: 'all' },
    ...(source ? { source } : {}),
  });

  it('records the pinned meter', async () => {
    const { record, ctl, req } = setup();
    const source = { mode: 'meter', deviceId: 'm2' };
    await ctl.update(RULE, body(source), undefined, req);
    expect(record).toHaveBeenCalledWith(
      req,
      expect.objectContaining({
        action: 'alarm_rule_update',
        detail: expect.objectContaining({ source }),
      }),
    );
  });

  it('records sum when the document has no source', async () => {
    const { record, ctl, req } = setup();
    await ctl.update(RULE, body(), undefined, req);
    expect(record).toHaveBeenCalledWith(
      req,
      expect.objectContaining({ detail: expect.objectContaining({ source: { mode: 'sum' } }) }),
    );
  });
});

describe('unresolvedReason on the rule DTO', () => {
  const rec = {
    id: RULE,
    siteId: 's1',
    name: 'D',
    kind: 'demand_mdi',
    category: 'energy',
    enabled: true,
    priority: 'high',
    scopeNodeId: null,
    doc: {},
    revision: 1,
    legacy: false,
    updatedAt: new Date(0),
  };
  const svc = (reason: string | null) =>
    new AlarmRulesService(
      {} as Any,
      {} as Any,
      {} as Any,
      {} as Any,
      {
        unresolvedReason: () => reason,
      } as Any,
    );

  it('carries the reason while the rule resolves no meter', () => {
    expect((svc('pinned meter "m2" is retired') as Any).v2(rec)).toMatchObject({
      id: RULE,
      unresolvedReason: 'pinned meter "m2" is retired',
    });
  });
  it('leaves the field out otherwise', () => {
    expect((svc(null) as Any).v2(rec)).not.toHaveProperty('unresolvedReason');
  });
});
