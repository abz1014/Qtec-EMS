import { NotFoundException } from '@nestjs/common';
import { setupReasonOfError, setupReasonOfWarnings } from '../hierarchy/coverage-reasons';
import { ReportPortsService } from './report-ports.service';

describe('one-meter energy: the setup reason (F-10, owner answer 22)', () => {
  it('a missing energy tag and a tag that is not a counter are setup reasons', () => {
    expect(setupReasonOfError('tag "e_act_del" not found on device "d1"')).toBe('setup_no_tag');
    expect(
      setupReasonOfError('energy is only available for counter tags; not a counter: d1/e_act_del'),
    ).toBe('setup_not_counter');
  });
  it('any other refusal gets no reason: it is not told as a setup problem', () => {
    expect(setupReasonOfError('device "d1" not found')).toBeNull();
    expect(setupReasonOfError('something else was wrong')).toBeNull();
  });
  it('an empty answer is "unit not supported" only when the service said so', () => {
    expect(
      setupReasonOfWarnings(['tag "e_act_del" of device "d1" has unsupported unit "kJ"']),
    ).toBe('setup_unit');
    expect(setupReasonOfWarnings([])).toBeNull();
    expect(setupReasonOfWarnings(['no site exists yet'])).toBeNull();
  });
});

describe('ReportPortsService.deviceEnergy passes the setup reason on', () => {
  const ports = (nodeEnergy: () => Promise<unknown>) => {
    const args: unknown[] = Array.from({ length: 11 }, () => null);
    args[2] = { nodeEnergy };
    return new (ReportPortsService as unknown as new (...a: unknown[]) => ReportPortsService)(
      ...args,
    );
  };
  const q = {
    siteId: 's1',
    deviceId: 'd1',
    from: new Date(0),
    to: new Date(3_600_000),
    grain: 'hour' as const,
  };
  const ask = (p: ReportPortsService) => p.deviceEnergy(q, new AbortController().signal);

  it('for a refused call and for an empty answer', async () => {
    const refused = ports(() =>
      Promise.reject(new NotFoundException('tag "e_act_del" not found on device "d1"')),
    );
    expect((await ask(refused)).reason).toBe('setup_no_tag');
    const empty = ports(() =>
      Promise.resolve({
        devices: [],
        warnings: ['tag "e_act_del" of device "d1" has unsupported unit "kJ"'],
      }),
    );
    expect((await ask(empty)).reason).toBe('setup_unit');
  });
});
