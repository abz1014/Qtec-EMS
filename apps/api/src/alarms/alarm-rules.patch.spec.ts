import { BadRequestException, UnprocessableEntityException } from '@nestjs/common';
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
    const ctl = new AlarmRulesController(rules as Any, { record } as Any);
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
