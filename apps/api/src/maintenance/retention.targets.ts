import { Injectable, Logger } from '@nestjs/common';
import type { AuditAction } from '@qtech-ems/contracts';
import { AlarmPurgeRepository, PURGE_BATCH_SIZE } from '../app-db/alarm-purge.repositories';
import { AuditRepository } from '../app-db/app.repositories';
import { REPORT_PURGE_BATCH_SIZE, ReportRunRepository } from '../app-db/reports.repositories';
import { SystemSettingsService } from '../settings/system-settings.service';

/** What one target did in one run; goes into the audit row. */
export interface RetentionOutcome {
  /** Rows older than this were eligible. */
  cutoff: Date;
  retentionDays: number;
  /** Rows deleted per table. */
  counts: Record<string, number>;
}

/** One kind of history the job purges (AD-B12): the alarm history and, when set, the audit log. */
export interface RetentionTarget {
  readonly name: string;
  /** The audit action of the row written after each run of this target. */
  readonly auditAction: AuditAction;
  /** Null when the target is switched off (for example a setting of null = keep forever). */
  run(now: Date): Promise<RetentionOutcome | null>;
}

/** Injection token for the ordered target list. */
export const RETENTION_TARGETS = Symbol('RETENTION_TARGETS');

const DAY_MS = 86_400_000;

/** Alarm history: `alarm_retention_days` (default 730). */
@Injectable()
export class AlarmRetentionTarget implements RetentionTarget {
  readonly name = 'alarms';
  readonly auditAction = 'alarm_purge' as const;

  constructor(
    private readonly repo: AlarmPurgeRepository,
    private readonly settings: SystemSettingsService,
  ) {}

  async run(now: Date): Promise<RetentionOutcome> {
    const retentionDays = await this.settings.get('alarm_retention_days');
    const cutoff = new Date(now.getTime() - retentionDays * DAY_MS);
    const counts = await this.repo.purge(cutoff, PURGE_BATCH_SIZE);
    return { cutoff, retentionDays, counts: { ...counts } };
  }
}

/**
 * Audit log: `audit_retention_days` (B4.5). The default is null = keep forever, which purges nothing and writes no
 * row. Set, events older than the cut-off are deleted in batches; the job then writes one `audit_purge` row (the
 * cut-off and the count), after the batches, so the purge never deletes the row that reports it.
 */
@Injectable()
export class AuditRetentionTarget implements RetentionTarget {
  readonly name = 'audit';
  readonly auditAction = 'audit_purge' as const;

  constructor(
    private readonly repo: AuditRepository,
    private readonly settings: SystemSettingsService,
  ) {}

  async run(now: Date): Promise<RetentionOutcome | null> {
    const retentionDays = await this.settings.get('audit_retention_days');
    if (retentionDays === null) return null;
    const cutoff = new Date(now.getTime() - retentionDays * DAY_MS);
    const events = await this.repo.purge(cutoff, PURGE_BATCH_SIZE);
    return { cutoff, retentionDays, counts: { events } };
  }
}

/**
 * Report files: `report_retention_days` (default 90, B5.9 puts it on the Security page). Runs requested before the
 * cut-off are deleted by calls of at most `REPORT_PURGE_BATCH_SIZE` (50; how a call splits them into statements is
 * the repository's matter, since a file is up to 20 MiB). A queued or running run is never deleted. The job then
 * writes one `report_purge` row (the cut-off and the count), also when nothing went. A failure after some runs went
 * ends the night with what went, so that it is recorded; a failure before any is the job's to log.
 */
@Injectable()
export class ReportRetentionTarget implements RetentionTarget {
  readonly name = 'reports';
  readonly auditAction = 'report_purge' as const;
  private readonly logger = new Logger(ReportRetentionTarget.name);

  constructor(
    private readonly repo: ReportRunRepository,
    private readonly settings: SystemSettingsService,
  ) {}

  async run(now: Date): Promise<RetentionOutcome> {
    const retentionDays = await this.settings.get('report_retention_days');
    const cutoff = new Date(now.getTime() - retentionDays * DAY_MS);
    let runs = 0;
    for (;;) {
      let n: number;
      try {
        n = await this.repo.purge(cutoff, REPORT_PURGE_BATCH_SIZE);
      } catch (err) {
        if (runs === 0) throw err;
        this.logger.error(`report clean-up stopped after ${runs} files: ${(err as Error).message}`);
        break;
      }
      runs += n;
      if (n < REPORT_PURGE_BATCH_SIZE) break;
    }
    return { cutoff, retentionDays, counts: { runs } };
  }
}
