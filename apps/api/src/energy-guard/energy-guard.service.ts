import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  EnergyReview,
  EnergyReviewRequest,
  EnergyReviewResult,
  EnergyReviewTotals,
  HELD_ENERGY_CONTEXT_READINGS,
  HELD_ENERGY_ID_RE,
  HeldEnergy,
  HeldEnergyDetail,
  HeldEnergyPage,
} from '@qtech-ems/contracts';
import {
  HeldFilter,
  HeldKey,
  HeldRow,
  PgEnergyReviewRepository,
} from '../app-db/pg-energy-review.repositories';
import { currentQuerySignal } from '../db/query-cancel';
import { withHeldCheckLimit } from './held-check-limit';
import { HELD_NOTE_FAILED, heldReportNotes } from './held-report-note';
import type { AppConfig } from '../config';
import { APP_CONFIG } from '../db/db.service';

/** The queued recount (ems_late_data_job) runs every 15 minutes: the time a decision normally takes to show. */
const RECOUNT_INTERVAL_MS = 15 * 60_000;
const NOT_HELD =
  'This reading is no longer waiting for review. It may have changed; reload the list.';
const BUSY = 'The energy figures are being updated. Nothing was saved; try again in a minute.';
const CHANGED =
  'The counter readings have changed since you opened this. Nothing was saved; reload the list.';
const SAVED_NOT_SHOWN = 'Your decision was saved, but it could not be shown. Reload the page.';
const ALREADY = {
  accept: 'Already accepted by',
  reject: 'Already rejected by',
  meter_replaced: 'Already recorded as a meter replacement by',
} as const;
const LIMIT_UNIT = { kWh: 'kW', kvarh: 'kvar', kVAh: 'kVA' } as const;

export function parseHeldId(id: string): HeldKey {
  const m = HELD_ENERGY_ID_RE.exec(id);
  if (!m) throw new BadRequestException('This is not the id of a held reading.');
  return { tagId: Number(m[1]), prevUs: m[2], curUs: m[3] };
}

/** Where the totals stand for a decision: the recount is counted from the time of the decision. */
function totalsOf(r: HeldRow, now: number): EnergyReviewTotals {
  if (r.decision === 'meter_replaced') return { status: 'unchanged', expectedBy: null };
  if (!r.recount_waiting) {
    const out = r.decision === 'accept' && r.held_again_id !== null;
    return { status: out ? 'held_again' : 'updated', expectedBy: null };
  }
  const by = new Date(r.reviewed_at!.getTime() + RECOUNT_INTERVAL_MS);
  return { status: now > by.getTime() ? 'late' : 'pending', expectedBy: by.toISOString() };
}

/** One row of the repository as the API shows it. */
export function toHeldEnergy(r: HeldRow, now = Date.now()): HeldEnergy {
  const limit = Number(r.limit_kw);
  const tolerance = Number(r.tolerance);
  const seconds = (r.cur_time.getTime() - r.prev_time.getTime()) / 1000;
  let review: EnergyReview | null = null;
  if (r.review_id !== null) {
    review = {
      id: String(r.review_id),
      decision: r.decision!,
      wrongReading:
        r.rejected_us === null ? null : r.rejected_us === r.prev_us ? 'previous' : 'current',
      reviewedBy: r.reviewed_by!,
      reviewedAt: r.reviewed_at!.toISOString(),
      note: r.note!,
      totals: totalsOf(r, now),
      heldAgainId: r.held_again_id,
      heldAgainOpen: r.held_again_open,
    };
  }
  return {
    id: `${r.tag_id}.${r.prev_us}.${r.cur_us}`,
    status: review ? 'reviewed' : 'open',
    siteId: r.site_id,
    siteName: r.site_name,
    deviceId: r.device_id,
    deviceName: r.device_name,
    deviceEnabled: r.enabled,
    retiredAt: r.retired_at?.toISOString() ?? null,
    tagKey: r.tag_key,
    unit: r.unit,
    previous: { time: r.prev_time.toISOString(), value: Number(r.prev_value) },
    current: { time: r.cur_time.toISOString(), value: Number(r.cur_value) },
    jump: Number(r.jump_kwh),
    jumpUnit: r.jump_unit,
    limit,
    limitUnit: LIMIT_UNIT[r.jump_unit],
    tolerance,
    // the rule of db-contract 3.9: Max kW x seconds between the readings (at least 60) x tolerance
    allowed: (limit * tolerance * Math.max(seconds, 60)) / 3600,
    limitSource: r.limit_source,
    heldAt: r.held_at?.toISOString() ?? null,
    review,
  };
}

@Injectable()
export class EnergyGuardService {
  private readonly log = new Logger('EnergyGuard');

  constructor(
    private readonly repo: PgEnergyReviewRepository,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** SQL Server has no guard (frozen at version 15). */
  private ensureSupported(): void {
    if (this.config.dbEngine === 'mssql') {
      throw new BadRequestException('Held energy readings are not available on SQL Server.');
    }
  }

  async list(
    status: 'open' | 'reviewed',
    order: 'cur_time' | 'reviewed_at',
    filter: HeldFilter,
    page: number,
    pageSize: number,
  ): Promise<HeldEnergyPage> {
    this.ensureSupported();
    const { rows, total } = await this.repo.list(
      status,
      order,
      filter,
      pageSize,
      (page - 1) * pageSize,
    );
    return { items: rows.map((r) => toHeldEnergy(r)), total, page, pageSize };
  }

  /** The note lines of a report over these meters; none on SQL Server, which has no guard. */
  async reportNotes(q: {
    deviceIds: readonly string[];
    tagKeys: readonly string[];
    from: Date;
    to: Date;
  }): Promise<string[]> {
    if (this.config.dbEngine === 'mssql' || q.deviceIds.length === 0) return [];
    return heldReportNotes(await this.repo.heldInPeriod(q));
  }

  /** `reportNotes` for a screen that asks directly: a check that runs out of time answers with that line. */
  reportNotesInTime(q: Parameters<EnergyGuardService['reportNotes']>[0]): Promise<string[]> {
    return this.inTime(
      () => this.reportNotes(q),
      () => [HELD_NOTE_FAILED],
    );
  }

  /**
   * `list` of the waiting jumps, which many screens ask: out of time it is a 503, so that they say it could not be
   * checked and never that nothing waits. The decided ones keep the database's own limit.
   */
  listInTime(...args: Parameters<EnergyGuardService['list']>): Promise<HeldEnergyPage> {
    if (args[0] !== 'open') return this.list(...args);
    return this.inTime(
      () => this.list(...args),
      () => {
        throw new ServiceUnavailableException('Could not check for held energy readings.');
      },
    );
  }

  /** Runs a held check under its limit; any other failure stays what it is. */
  private async inTime<T>(run: () => Promise<T>, late: () => T): Promise<T> {
    const caller = currentQuerySignal();
    let limit: AbortSignal | undefined;
    try {
      return await withHeldCheckLimit(caller, (l) => {
        limit = l;
        return run();
      });
    } catch (e) {
      if (caller?.aborted || !limit?.aborted) throw e;
      this.log.error('held energy readings could not be read in time');
      return late();
    }
  }

  async get(id: string): Promise<HeldEnergyDetail> {
    this.ensureSupported();
    const key = parseHeldId(id);
    const row = await this.repo.find(key);
    if (!row) return this.refuse(key);
    const readings = await this.repo.readings(key, HELD_ENERGY_CONTEXT_READINGS);
    return {
      ...toHeldEnergy(row),
      readings: readings.map((x) => ({
        time: x.time.toISOString(),
        value: Number(x.value),
        unit: x.unit,
        role: x.us === key.prevUs ? 'previous' : x.us === key.curUs ? 'current' : null,
        rejected: x.rejected,
      })),
    };
  }

  /**
   * Records the decision under the signed-in user's name. Returns what was saved without reading anything after
   * the commit, so the caller can write the audit entry first; then `saved` reads the item.
   */
  async review(
    id: string,
    body: EnergyReviewRequest,
    by: string,
  ): Promise<{ reviewId: string; before: HeldEnergy; alsoClosed: string[] }> {
    this.ensureSupported();
    const key = parseHeldId(id);
    const outcome = await this.repo.review(key, {
      decision: body.decision,
      wrongReading: body.wrongReading ?? null,
      by,
      note: body.note,
      previousValue: body.previousValue,
      currentValue: body.currentValue,
    });
    if (outcome === 'busy') throw new ServiceUnavailableException(BUSY);
    if (outcome === 'changed') throw new ConflictException(CHANGED);
    if (outcome === 'bad') {
      throw new BadRequestException('The decision could not be saved. Check it and try again.');
    }
    if (outcome === 'not_held' || outcome === 'already') return this.refuse(key);
    const { reviewId, held, alsoClosed } = outcome;
    return { reviewId, before: toHeldEnergy(held), alsoClosed };
  }

  /** The item of a decision that has just been saved. A failure here must not read as "nothing was saved". */
  async saved(reviewId: string, alsoClosed: string[]): Promise<EnergyReviewResult> {
    try {
      const row = await this.repo.byReviewId(reviewId);
      if (row) return { ...toHeldEnergy(row), alsoClosed };
    } catch (err) {
      this.log.warn(`review ${reviewId} saved but not read back: ${(err as Error).message}`);
    }
    throw new InternalServerErrorException(SAVED_NOT_SHOWN);
  }

  /** Why a jump cannot be decided or shown: already decided (409), or not waiting any more (404). */
  private async refuse(key: HeldKey): Promise<never> {
    const other = await this.repo.decidedBy(key);
    if (!other) throw new NotFoundException(NOT_HELD);
    const item = toHeldEnergy(other);
    const review = item.review!;
    const own = other.prev_us === key.prevUs && other.cur_us === key.curUs;
    const why = own ? ALREADY[review.decision] : 'One of its two readings was rejected by';
    throw new ConflictException({
      message: `${why} ${review.reviewedBy}.`,
      details: { review, reviewedId: item.id },
    });
  }
}
