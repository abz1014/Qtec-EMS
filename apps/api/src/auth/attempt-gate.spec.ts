import { AttemptGate } from './attempt-gate';

describe('AttemptGate', () => {
  it('reads the account again when a check ended while it was being read', async () => {
    const gate = new AttemptGate();
    const first = (await gate.enter('a', async () => ({ value: 'x', left: 1 }))) as {
      done: () => void;
    };
    let reads = 0;
    let answer!: () => void;
    const second = gate.enter('a', async () => {
      reads += 1;
      if (reads > 1) return { value: 'after the check', refused: true as const };
      await new Promise<void>((resolve) => (answer = resolve));
      return { value: 'before the check', left: 1 };
    });
    // the first check ends (and locks the account) while the second is still reading
    first.done();
    answer();
    expect(await second).toEqual({ value: 'after the check', refused: true });
    expect(reads).toBe(2);
  });
});
