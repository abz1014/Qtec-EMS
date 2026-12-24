import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  EnergyReview,
  EnergyReviewRequest,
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
import type { AppConfig } from '../config';
import { APP_CONFIG } from '../db/db.service';

/** The queued recount runs every 15 minutes (ems_late_data_job). */
const RECOUNT_INTERVAL_MS = 15 * 60_000;
const NOT_HELD = 'This reading is not held for review.';

export function parseHeldId(id: string): HeldKey {
  const m = HELD_ENERGY_ID_RE.exec(id);
  if (!m) throw new BadRequestException('id is not a held reading id');
  return { tagId: Number(m[1]), prevUs: m[2], curUs: m[3] };
}

/**
 * One row of the repository as the API shows it. `expectedBy` is used only while the recount of an accept or
 * reject is still waiting.
 */
export function toHeldEnergy(r: HeldRow, expectedBy: Date): HeldEnergy {
  const limitKw = Number(r.limit_kw);
  const tolerance = Number(r.tolerance);
  const seconds = (r.cur_time.getTime() - r.prev_time.getTime()) / 1000;
  let review: EnergyReview | null = null;
  if (r.review_id !== null) {
    const status =
      r.decision === 'meter_replaced' ? 'unchanged' : r.still_held ? 'pending' : 'updated';
    review = {
      id: String(r.review_id),
      decision: r.decision!,
      wrongReading:
        r.rejected_us === null ? null : r.rejected_us === r.prev_us ? 'previous' : 'current',
      reviewedBy: r.reviewed_by!,
      reviewedAt: r.reviewed_at!.toISOString(),
      note: r.note!,
      totals: { status, expectedBy: status === 'pending' ? expectedBy.toISOString() : null },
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
    jumpKwh: Number(r.jump_kwh),
    limitKw,
    tolerance,
    // the rule of db-contract 3.9: Max kW x seconds between the readings (at least 60) x tolerance
    allowedKwh: (limitKw * tolerance * Math.max(seconds, 60)) / 3600,
    limitSource: r.limit_source,
    heldAt: r.held_at?.toISOString() ?? null,
    review,
  };
}

@Injectable()
export class EnergyGuardService {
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

  private async expectedBy(): Promise<Date> {
    return (await this.repo.nextRecount()) ?? new Date(Date.now() + RECOUNT_INTERVAL_MS);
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
    const by = await this.expectedBy();
    return { items: rows.map((r) => toHeldEnergy(r, by)), total, page, pageSize };
  }

  async get(id: string): Promise<HeldEnergyDetail> {
    this.ensureSupported();
    const key = parseHeldId(id);
    const row = await this.repo.find(key);
    if (!row) throw new NotFoundException(NOT_HELD);
    const readings = await this.repo.readings(key, HELD_ENERGY_CONTEXT_READINGS);
    return {
      ...toHeldEnergy(row, await this.expectedBy()),
      readings: readings.map((x) => ({
        time: x.time.toISOString(),
        value: Number(x.value),
        role: x.us === key.prevUs ? 'previous' : x.us === key.curUs ? 'current' : null,
        rejected: x.rejected,
      })),
    };
  }

  /** Records the decision under the signed-in user's name and returns the reviewed item. */
  async review(id: string, body: EnergyReviewRequest, by: string): Promise<HeldEnergy> {
    this.ensureSupported();
    const key = parseHeldId(id);
    const outcome = await this.repo.review(
      key,
      body.decision,
      body.wrongReading ?? null,
      by,
      body.note,
    );
    if (outcome === 'busy') {
      throw new ServiceUnavailableException(
        'The energy calculation is running. Nothing was saved; try again in a minute.',
      );
    }
    if (outcome === 'bad') throw new BadRequestException('The decision was refused as invalid.');
    if (outcome === 'done') {
      const row = await this.repo.find(key);
      if (row) return toHeldEnergy(row, await this.expectedBy());
    }
    const other = await this.repo.decidedBy(key);
    if (!other) throw new NotFoundException(NOT_HELD);
    const review = toHeldEnergy(other, await this.expectedBy()).review!;
    throw new ConflictException({
      message: `Already reviewed by ${review.reviewedBy} (${review.decision}) at ${review.reviewedAt}.`,
      details: { review },
    });
  }
}
