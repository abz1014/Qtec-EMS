import { describe, expect, it } from 'vitest';
import { createLiveStore } from './store';

/**
 * Live-store tick budget (DOC-003 section 5): one SSE tick touching 50 devices x 28 tags must update the
 * store in <= 4 ms. Measured as the median of many ticks after warm-up so a noisy CI neighbour cannot
 * fail it on one slow sample; QTECH_TICK_BUDGET_MS overrides the limit for slow local machines.
 */
const DEVICES = 50;
const TAGS = 28;
const BUDGET_MS = Number(process.env.QTECH_TICK_BUDGET_MS ?? 4);

const ids = Array.from({ length: DEVICES }, (_, i) => `mtr-${i}`);
const keys = ['p_total', ...Array.from({ length: TAGS - 1 }, (_, i) => `tag_${i}`)];

function tick(store: ReturnType<typeof createLiveStore>, n: number) {
  const t = new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString();
  const batch = [];
  for (const id of ids)
    for (const key of keys) batch.push({ device_id: id, key, v: n + 0.5, q: 0 as const, t });
  // connection.ts coalesces a tick's burst of SSE messages into one applyUpdates call.
  store.getState().applyUpdates(batch);
}

describe('live store tick benchmark', () => {
  it(`applies ${DEVICES} devices x ${TAGS} tags in <= ${BUDGET_MS} ms (median)`, () => {
    const store = createLiveStore();
    // Warm-up: populate every device/tag and let the JIT settle.
    for (let n = 0; n < 30; n++) tick(store, n);

    const samples: number[] = [];
    for (let n = 30; n < 130; n++) {
      const t0 = performance.now();
      tick(store, n);
      samples.push(performance.now() - t0);
    }
    samples.sort((a, b) => a - b);
    const median = samples[Math.floor(samples.length / 2)]!;
    const p95 = samples[Math.floor(samples.length * 0.95)]!;
    console.info(
      `[bench] ${DEVICES}x${TAGS} tick: median ${median.toFixed(2)} ms, p95 ${p95.toFixed(2)} ms, min ${samples[0]!.toFixed(2)} ms (budget ${BUDGET_MS} ms)`,
    );
    expect(Object.keys(store.getState().devices)).toHaveLength(DEVICES);
    expect(median).toBeLessThanOrEqual(BUDGET_MS);
  });
});
