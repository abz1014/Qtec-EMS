import { AsyncResource } from 'node:async_hooks';
import { QueryCancelled } from '../db/query-cancel';

interface Job {
  tasks: (() => Promise<void>)[];
  next: number;
  running: number;
  done: () => void;
  fail: (err: unknown) => void;
}

/**
 * At most `limit` tasks at a time, over all callers together. Each waiting caller has one place in a line and starts one
 * task per turn (round robin). A new caller's first task has a line of its own, and free places go to the two lines in
 * turn: so a caller with one task (a day) waits only for the new callers ahead of it (two places per caller), not for the month
 * reads the others still have to do, and a
 * stream of new callers cannot stop the earlier ones.
 * A caller that is cancelled (`signal`) or has a failed task leaves the queue; what it has already started runs on
 * and frees its place when it ends.
 */
export class FairLimiter {
  /** Callers that have not started a task yet. */
  private readonly fresh: Job[] = [];
  /** Callers that have, and have more to start. */
  private readonly queue: Job[] = [];
  private freshNext = true;
  private active = 0;

  constructor(private readonly limit: number) {}

  /** Runs one caller's tasks; resolves when all have ended. */
  run(tasks: readonly (() => Promise<void>)[], signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.reject(new QueryCancelled());
    if (tasks.length === 0) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const end = () => signal?.removeEventListener('abort', onAbort);
      const job: Job = {
        // a task may be started from another caller's turn: it keeps its own caller's async context
        tasks: tasks.map((t) => AsyncResource.bind(t)),
        next: 0,
        running: 0,
        done: () => {
          end();
          resolve();
        },
        fail: (err) => {
          end();
          this.leave(job);
          reject(err);
        },
      };
      const onAbort = () => job.fail(new QueryCancelled());
      signal?.addEventListener('abort', onAbort, { once: true });
      this.fresh.push(job);
      this.pump();
    });
  }

  /** Callers that still have a task to start. */
  get waiting(): number {
    return this.fresh.length + this.queue.length;
  }

  private leave(job: Job): void {
    job.next = job.tasks.length;
    for (const line of [this.fresh, this.queue]) {
      const at = line.indexOf(job);
      if (at >= 0) line.splice(at, 1);
    }
  }

  private pump(): void {
    while (this.active < this.limit && this.waiting > 0) {
      const takeFresh = this.fresh.length > 0 && (this.freshNext || this.queue.length === 0);
      this.freshNext = !takeFresh;
      const job = (takeFresh ? this.fresh : this.queue).shift()!;
      const task = job.tasks[job.next++]!;
      if (job.next < job.tasks.length) this.queue.push(job);
      this.active++;
      job.running++;
      void Promise.resolve()
        .then(task)
        .then(
          () => {
            job.running--;
            if (job.running === 0 && job.next === job.tasks.length) job.done();
          },
          (err: unknown) => {
            job.running--;
            job.fail(err);
          },
        )
        .finally(() => {
          this.active--;
          this.pump();
        });
    }
  }
}
