import type { HeldEnergy } from '@qtech-ems/contracts';
import { describe, expect, it } from 'vitest';
import { allowedText, heldNoteText, maxPowerText, totalsText } from './text';

const held = (over: Record<string, unknown> = {}) =>
  ({
    deviceName: 'M1',
    unit: 'kWh',
    jumpKwh: 900,
    allowedKwh: 125,
    limitKw: 5000,
    review: null,
    ...over,
  }) as unknown as HeldEnergy;
const decided = (status: string, expectedBy: string | null) =>
  held({ review: { totals: { status, expectedBy } } });

describe('held energy wording', () => {
  it('takes the unit from the counter and never adds kWh to kvarh', () => {
    const reactive = held({ unit: 'kVARh', jumpKwh: 10 });
    expect(allowedText(reactive)).toBe('125 kvarh');
    expect(maxPowerText(reactive)).toBe('5,000 kvar');
    expect(maxPowerText(held({ unit: 'kVAh' }))).toBe('5,000 kVA');
    expect(allowedText(held({ unit: 'Wh' }))).toBe('125 kWh');
    expect(heldNoteText([held(), reactive], [])).toContain('900 kWh and 10 kvarh');
  });

  it('says "already include" only for updated, and says when the recount is late', () => {
    const past = '2020-01-01T00:00:00Z';
    expect(totalsText(decided('updated', null))).toBe('The totals already include this decision.');
    expect(totalsText(decided('pending', past))).toMatch(/taking longer than expected/);
    expect(totalsText(decided('late', null))).toMatch(/taking longer than expected/);
    expect(totalsText(decided('pending', null))).toMatch(/normally right within about 15 minutes/);
    expect(heldNoteText([], [decided('pending', past)])).toMatch(/taking longer than expected/);
  });
});
