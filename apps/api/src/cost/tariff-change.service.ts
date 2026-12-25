import { createHash } from 'node:crypto';
import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import {
  changedSpans,
  isTariffConfigured,
  siteMidnight,
  siteParts,
  startOfSiteHour,
  startOfSiteMonth,
  TariffChangeInputSchema,
  toSiteIso,
  type CostResponse,
  type TariffChangePreview,
  type TariffCostParts,
  type TariffMonthChange,
  type TariffVersion,
} from '@qtech-ems/contracts';
import type { AuthedRequest } from '../auth/auth.guard';
import { HierarchyService } from '../hierarchy/hierarchy.service';
import { NodeEnergyService } from '../hierarchy/node-energy.service';
import { mapLimit } from '../history/trends-batch.service';
import { COST_ENERGY_TAG, CostService } from './cost.service';
import { TariffVersionsService, type TariffPlan } from './tariff-versions.service';

const HOUR_MS = 3_600_000;
/** Readings older than the tariff date limit (answer 167) cannot be priced anyway. */
const FIRST_DATA = new Date(Date.UTC(2000, 0, 1));
const MONTH_CONCURRENCY = 2;
/** A preview request starts no further months after this long; the page asks again and shows how far it is. */
const STAGE_MS = 3_000;
const KEEP_MS = 15 * 60_000;
const KEEP_MONTHS = 2_000;

const NEEDS_CONFIRM =
  'This changes the cost of past months. Check them and confirm. Nothing was saved.';
const STALE_CONFIRM =
  'The figures changed since you checked them. Nothing was saved. Check the months and confirm again.';
const EMPTY_PARTS: TariffCostParts = { energy: null, mdi: null, fixed: null, total: null };

const nextMonth = (m: number): number => {
  const p = siteParts(m);
  return siteMidnight(p.y, p.m + 1, 1);
};

function parts(r: CostResponse): TariffCostParts {
  const { offpeak, peak, mdi, fixed, total } = r.totals;
  const energy =
    offpeak === null && peak === null
      ? null
      : Math.round(((offpeak ?? 0) + (peak ?? 0)) * 100) / 100;
  return { energy, mdi, fixed, total };
}

/**
 * Changes of the tariff versions with their preview and confirmation (plan item F-6, answers 145, 150, 153). A past
 * month with data that gets a new price must be confirmed with the token of exactly that preview.
 */
@Injectable()
export class TariffChangeService {
  /** Tests set 0 to see every stage. */
  stageMs = STAGE_MS;
  /**
   * Months already priced, so a staged preview goes on where it stopped and the save does not read them again. The
   * key holds the change, the stored versions, the meter tree and the month's energy up to `asOf`: new readings or
   * another tree price it again.
   */
  private readonly priced = new Map<string, { at: number; change: TariffMonthChange }>();

  constructor(
    private readonly versions: TariffVersionsService,
    private readonly cost: CostService,
    private readonly energy: NodeEnergyService,
    private readonly hierarchy: HierarchyService,
  ) {}

  async preview(body: unknown): Promise<TariffChangePreview> {
    const parsed = TariffChangeInputSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(
        parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '),
      );
    }
    const { action, id, effectiveFrom, tariff, revision } = parsed.data;
    const plan = await this.versions.plan(action, id, { effectiveFrom, tariff }, revision);
    return this.build(plan, undefined, this.stageMs);
  }

  async create(body: unknown, req: AuthedRequest): Promise<TariffVersion> {
    const id = await this.save(await this.versions.plan('create', undefined, body), req);
    return this.versions.fresh(id);
  }

  async update(id: string, body: unknown, req: AuthedRequest): Promise<TariffVersion> {
    await this.save(await this.versions.plan('update', id, body), req);
    return this.versions.fresh(id);
  }

  async remove(
    id: string,
    q: { confirm?: string; revision?: string },
    req: AuthedRequest,
  ): Promise<void> {
    const plan = await this.versions.plan('delete', id, undefined, q.revision);
    await this.save({ ...plan, confirm: q.confirm }, req);
  }

  private async save(plan: TariffPlan, req: AuthedRequest): Promise<string> {
    const preview = await this.build(plan, this.asOfOf(plan.confirm));
    if (preview.confirm !== (plan.confirm ?? null)) {
      throw new ConflictException({
        message: plan.confirm ? STALE_CONFIRM : NEEDS_CONFIRM,
        details: preview,
      });
    }
    // Closed bills do not exist yet. When they do, a change that alters a closed bill is refused here.
    return this.versions.apply(
      plan,
      req,
      preview.confirmRequired
        ? {
            months: preview.months.map((m) => ({
              month: m.month,
              oldTotal: m.old.total,
              newTotal: m.new.total,
            })),
            noCostAfter: preview.noCostAfter,
          }
        : {},
    );
  }

  /** The instant a token was computed at, while it is still usable: not in the future, and in this month. */
  private asOfOf(confirm: string | undefined): number | undefined {
    const at = Number(confirm?.split('.')[0]);
    const now = Date.now();
    return Number.isInteger(at) && at <= now && startOfSiteMonth(at) === startOfSiteMonth(now)
      ? at
      : undefined;
  }

  /** Energy of all meters per month up to `asOf` (keyed by the start of the site month): the months with data. */
  private async monthsWithData(asOf: number): Promise<Map<number, number>> {
    const e = await this.energy.nodeEnergy({
      tagKey: COST_ENERGY_TAG,
      from: FIRST_DATA,
      to: new Date(asOf),
      grain: 'month',
      deviceIds: [],
      lookups: false,
    });
    const out = new Map<number, number>();
    for (const d of e.devices)
      for (const b of d.series)
        if (b.energy !== null) {
          const m = startOfSiteMonth(Date.parse(b.ts));
          out.set(m, (out.get(m) ?? 0) + Number(b.energy));
        }
    return out;
  }

  /** One month under the old and the new versions. */
  private async priceMonth(
    plan: TariffPlan,
    m: number,
    asOf: number,
    energy: number | undefined,
  ): Promise<TariffMonthChange> {
    const end = Math.min(nextMonth(m), asOf);
    const p = siteParts(m);
    const month = `${p.y}-${String(p.m + 1).padStart(2, '0')}`;
    const soFar = nextMonth(m) > asOf;
    if (end <= m) return { month, soFar, incomplete: true, old: EMPTY_PARTS, new: EMPTY_PARTS };
    const [was, will] = await this.cost.costWith(
      { nodeIds: [], from: new Date(m), to: new Date(end), grain: 'total' },
      [plan.before, plan.after],
    );
    const priced = [was!, will!].filter((r) => r.configured);
    const incomplete =
      energy === undefined ||
      priced.some(
        (r) =>
          r.incomplete === true ||
          r.offpeakKwh === null ||
          r.warnings.includes('Energy data is incomplete for part of the period'),
      );
    return { month, soFar, incomplete, old: parts(was!), new: parts(will!) };
  }

  /**
   * The preview of a planned change. With `stageMs` it gives up after that long and says how many months are done
   * (`pending`); without it, every month is priced.
   */
  private async build(
    plan: TariffPlan,
    asOfGiven?: number,
    stageMs = Infinity,
  ): Promise<TariffChangePreview> {
    const started = Date.now();
    const now = started;
    // up to the last settled hour, so the running month does not change under the administrator's hands
    const asOf = asOfGiven ?? startOfSiteHour(now) - HOUR_MS;
    const { before, after } = plan;
    const spans = changedSpans(before, after, now);
    const noCostAfter =
      !after.some((s) => isTariffConfigured(s.tariff)) &&
      before.some((s) => isTariffConfigured(s.tariff));
    const data = spans.length > 0 ? await this.monthsWithData(asOf) : new Map<number, number>();
    const starts: number[] = [];
    if (data.size > 0) {
      const first = Math.max(
        Math.min(...data.keys()),
        startOfSiteMonth(Math.max(spans[0]!.from, 0)),
      );
      for (let m = first; m < now; m = nextMonth(m)) {
        if (spans.some((s) => s.from < nextMonth(m) && s.to > m)) starts.push(m);
      }
    }
    const change = JSON.stringify([
      plan.action,
      plan.prior?.id ?? null,
      plan.from?.getTime() ?? null,
      plan.tariff,
      plan.state,
      // which meters are added up
      starts.length > 0
        ? await this.hierarchy.get(await this.hierarchy.resolveSite(undefined))
        : null,
    ]);
    for (const [k, v] of this.priced) if (now - v.at > KEEP_MS) this.priced.delete(k);
    const keyOf = (m: number) =>
      createHash('sha256')
        .update(`${change}|${m}|${Math.min(nextMonth(m), asOf)}|${data.get(m) ?? ''}`)
        .digest('hex');
    const found = new Map(starts.map((m) => [m, this.priced.get(keyOf(m))?.change]));
    let missing = starts.filter((m) => !found.get(m));
    while (missing.length > 0) {
      const batch = missing.slice(0, MONTH_CONCURRENCY);
      missing = missing.slice(batch.length);
      await mapLimit(batch, MONTH_CONCURRENCY, async (m) => {
        const c = await this.priceMonth(plan, m, asOf, data.get(m));
        found.set(m, c);
        this.priced.set(keyOf(m), { at: Date.now(), change: c });
        if (this.priced.size > KEEP_MONTHS) this.priced.delete(this.priced.keys().next().value!);
      });
      if (missing.length > 0 && Date.now() - started >= stageMs) {
        return {
          confirmRequired: true,
          confirm: null,
          asOf: toSiteIso(asOf),
          months: [],
          noCostAfter,
          pending: { done: starts.length - missing.length, total: starts.length },
        };
      }
    }
    const months = starts.map((m) => found.get(m)!);
    const confirmRequired = noCostAfter || starts.some((m) => data.has(m));
    const confirm = confirmRequired
      ? `${asOf}.${createHash('sha256')
          .update(
            JSON.stringify([
              plan.action,
              plan.prior?.id ?? null,
              plan.from?.getTime() ?? null,
              plan.tariff,
              plan.state,
              noCostAfter,
              months,
            ]),
          )
          .digest('hex')}`
      : null;
    return { confirmRequired, confirm, asOf: toSiteIso(asOf), months, noCostAfter };
  }
}
