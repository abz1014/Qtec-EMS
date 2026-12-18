import { setupReasonOfError, setupReasonOfWarnings } from '../hierarchy/coverage-reasons';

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
