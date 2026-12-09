import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { AuditService } from '../auth/audit.service';
import { RETENTION_TARGETS, RetentionTarget } from './retention.targets';

/** Pakistan Standard Time is UTC+5 all year (no daylight saving): 02:00 PKT is 21:00 UTC the day before. */
const RUN_HOUR_UTC = 21;
const DAY_MS = 86_400_000;

/** The first 02:00 PKT strictly after `now`. */
export function nextRetentionRun(now: Date): Date {
  const t = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), RUN_HOUR_UTC);
  return new Date(t > now.getTime() ? t : t + DAY_MS);
}

/** `RETENTION_JOB=off` (also 0, false, no) stops the timer. Set in the API e2e setup and in the CLI. */
export function retentionJobDisabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return /^(off|0|false|no)$/i.test(env.RETENTION_JOB?.trim() ?? '');
}

const SYSTEM_ACTOR = { id: 'system', username: 'retention-job' };

/**
 * The daily retention purge (AD-B12). At 02:00 PKT it runs every target in order; each target deletes in batches
 * and one audit row (`target.auditAction`, here `alarm_purge`) records the cut-off and the counts, also when
 * nothing was deleted (so the audit log shows the job is alive). One failing target is logged and does not stop
 * the next. `runOnce` is public for tests and for an operator tool.
 */
@Injectable()
export class RetentionJob implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('RetentionJob');
  private timer?: NodeJS.Timeout;
  private running = false;
  private stopped = false;

  constructor(
    @Inject(RETENTION_TARGETS) private readonly targets: readonly RetentionTarget[],
    private readonly audit: AuditService,
  ) {}

  onModuleInit(): void {
    if (retentionJobDisabled()) {
      this.log.log('retention job disabled (RETENTION_JOB=off)');
      return;
    }
    this.schedule();
  }

  onModuleDestroy(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }

  private schedule(now = new Date()): void {
    if (this.stopped) return;
    const delay = nextRetentionRun(now).getTime() - now.getTime();
    this.timer = setTimeout(() => {
      void this.runOnce().finally(() => this.schedule());
    }, delay);
    this.timer.unref();
  }

  /** Runs every target once. Returns the audited outcomes by target name; skipped while a run is in progress. */
  async runOnce(now = new Date()): Promise<Record<string, Record<string, number>>> {
    const result: Record<string, Record<string, number>> = {};
    if (this.running) return result;
    this.running = true;
    try {
      for (const target of this.targets) {
        try {
          const outcome = await target.run(now);
          if (!outcome) continue;
          result[target.name] = outcome.counts;
          const count = Object.values(outcome.counts).reduce((a, b) => a + b, 0);
          await this.audit.record(null, {
            action: target.auditAction,
            actor: SYSTEM_ACTOR,
            targetType: target.name,
            detail: {
              cutoff: outcome.cutoff.toISOString(),
              retentionDays: outcome.retentionDays,
              count,
              ...outcome.counts,
            },
          });
          this.log.log(
            `${target.name}: purged ${count} rows older than ${outcome.cutoff.toISOString()}`,
          );
        } catch (err) {
          this.log.error(`${target.name} purge failed: ${(err as Error).message}`);
        }
      }
    } finally {
      this.running = false;
    }
    return result;
  }
}
