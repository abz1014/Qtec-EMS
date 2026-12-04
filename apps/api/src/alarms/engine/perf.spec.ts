import { AlarmEngineCore } from './engine';
import type { EngineRule, ValueDelta } from './state';
import { T0, rule } from './testkit';

/**
 * AD-B2 budget: 200 devices x 30 tags at 1 Hz with 500 rules. One "delta batch" is what the relay sends
 * for one device in one second (30 tags); the whole-second pass of all 200 devices is reported too.
 * Rules are scoped to devices (typical for engineers): about 8 devices per rule.
 */
const DEVICES = 200;
const TAGS = Array.from({ length: 30 }, (_, i) => `t${i}`);
const RULES = 500;

function build(scope: 'subset' | 'all' = 'subset') {
  const rules: EngineRule[] = [];
  for (let i = 0; i < RULES; i++) {
    const devs =
      scope === 'all'
        ? Array.from({ length: DEVICES }, (_, k) => `d${k}`)
        : Array.from({ length: 8 }, (_, k) => `d${(i * 7 + k) % DEVICES}`);
    rules.push(
      rule('threshold', {
        id: `r${i}`,
        tagKey: TAGS[i % TAGS.length]!,
        deviceIds: devs,
        delayOnS: 5,
        delayOffS: 5,
        deadband: { abs: 1 },
        levels: {
          hi: { setpoint: 100, priority: 'medium' },
          hihi: { setpoint: 150, priority: 'high' },
          lo: { setpoint: 10, priority: 'low' },
        },
      }),
    );
  }
  const e = new AlarmEngineCore();
  e.setRules(rules, T0);
  return e;
}

const batchFor = (dev: number, sec: number): ValueDelta[] =>
  TAGS.map((t, k) => ({
    deviceId: `d${dev}`,
    tagKey: t,
    // mostly steady inside limits with a slow wobble; a few readings cross a level
    v: 50 + ((dev * 31 + k * 17 + sec) % 40) + (dev % 50 === 0 && k % 7 === 0 ? 70 : 0),
    q: 0,
  }));

describe('performance (AD-B2 budget)', () => {
  it('200 devices x 30 tags x 1 Hz with 500 rules: per device batch and per second', () => {
    const e = build();
    const SECONDS = 40;
    const perBatch: number[] = [];
    const perSecond: number[] = [];
    for (let s = 0; s < SECONDS; s++) {
      const secStart = performance.now();
      for (let dev = 0; dev < DEVICES; dev++) {
        const b = batchFor(dev, s);
        const t0 = performance.now();
        e.ingest(b, T0 + s * 1000);
        perBatch.push(performance.now() - t0);
      }
      const t1 = performance.now();
      e.tick(T0 + s * 1000 + 500);
      perSecond.push(performance.now() - secStart + (performance.now() - t1) * 0);
    }
    const med = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)]!;
    const p99 = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length * 0.99)]!;
    console.log(
      `engine perf: per device batch (30 tags) median ${med(perBatch).toFixed(3)} ms, p99 ${p99(perBatch).toFixed(3)} ms; ` +
        `whole second (200 devices + tick) median ${med(perSecond).toFixed(2)} ms; ` +
        `alarms ${e.snapshots().filter((i) => i.state !== 'normal').length}`,
    );
    expect(med(perBatch)).toBeLessThanOrEqual(2);
    expect(p99(perBatch)).toBeLessThanOrEqual(10);
    expect(med(perSecond)).toBeLessThanOrEqual(200);
  });

  it('worst case: every rule scoped to all 200 devices (100 000 rule x device pairs)', () => {
    const e = build('all');
    const perBatch: number[] = [];
    for (let s = 0; s < 5; s++) {
      for (let dev = 0; dev < DEVICES; dev++) {
        const b = batchFor(dev, s);
        const t0 = performance.now();
        e.ingest(b, T0 + s * 1000);
        perBatch.push(performance.now() - t0);
      }
    }
    const med = [...perBatch].sort((x, y) => x - y)[Math.floor(perBatch.length / 2)]!;
    console.log(`engine perf (all-scope worst case): per device batch median ${med.toFixed(3)} ms`);
    expect(med).toBeLessThanOrEqual(8); // informational headroom check; the AD-B2 budget is the test above
  });
});
