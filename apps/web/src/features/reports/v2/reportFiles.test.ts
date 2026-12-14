import { describe, expect, it, vi } from 'vitest';
import type { ReportRunDto, ReportRunStatus } from '@qtech-ems/contracts';
import { POLL_EVERY_MS, POLL_MAX_MS, pollRun, sizeText } from './reportFiles';

const run = (status: ReportRunStatus): ReportRunDto =>
  ({ id: 'r1', status, error: status === 'failed' ? 'boom' : null }) as ReportRunDto;

/** A fake clock: `sleep` adds to the time waited, no real timers. */
function harness(statuses: ReportRunStatus[]) {
  const asked: number[] = [];
  let t = 0;
  let i = 0;
  const get = vi.fn(async () => {
    asked.push(t);
    return run(statuses[Math.min(i++, statuses.length - 1)]!);
  });
  const sleep = vi.fn(async (ms: number) => {
    t += ms;
  });
  return { get, sleep, asked };
}

describe('pollRun', () => {
  it('asks every 2 s and stops when the run is done', async () => {
    const h = harness(['queued', 'running', 'done']);
    const r = await pollRun(h.get, { sleep: h.sleep });
    expect(r.kind).toBe('done');
    expect(h.asked).toEqual([0, 2000, 4000]);
    expect(h.sleep).toHaveBeenCalledTimes(2);
    expect(h.sleep).toHaveBeenCalledWith(POLL_EVERY_MS);
  });

  it('stops when the run failed (a cancelled run counts as failed)', async () => {
    const h = harness(['running', 'failed']);
    expect((await pollRun(h.get, { sleep: h.sleep })).kind).toBe('failed');
    expect(h.get).toHaveBeenCalledTimes(2);
    const c = harness(['cancelled']);
    expect((await pollRun(c.get, { sleep: c.sleep })).kind).toBe('failed');
  });

  it('gives up after 90 s of waiting and does not ask again', async () => {
    const h = harness(['running']);
    const r = await pollRun(h.get, { sleep: h.sleep });
    expect(r.kind).toBe('timeout');
    expect(h.asked.at(-1)).toBe(POLL_MAX_MS);
    expect(h.get).toHaveBeenCalledTimes(POLL_MAX_MS / POLL_EVERY_MS + 1);
  });
});

describe('sizeText', () => {
  it('writes bytes, KB and MB', () => {
    expect(sizeText(null)).toBe('—');
    expect(sizeText(512)).toBe('512 B');
    expect(sizeText(18_432)).toBe('18.0 KB');
    expect(sizeText(5 * 1024 * 1024)).toBe('5.0 MB');
  });
});
