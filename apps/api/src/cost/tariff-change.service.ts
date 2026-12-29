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
import { StatsService } from '../history/stats.service';
import { mapLimit } from '../history/trends-batch.service';
import { COST_DEMAND_KEYS, COST_ENERGY_TAG, CostService } from './cost.service';
import { TariffVersionsService, type TariffPlan } from './tariff-versions.service';

const HOUR_MS = 3_600_000;
/** Readings older than the tariff date limit (answer 167) cannot be priced anyway. */
const FIRST_DATA = new Date(Date.UTC(2000, 0, 1));
const MONTH_CONCURRENCY = 2;
/** A preview request starts no further months after this long; the page asks again and shows how far it is. */
const STAGE_MS = 3_000;
const KEEP_MS = 15 * 60_000;
/** A save gets a little longer than one preview request, so what a preview did in one request it can do again. */
const SAVE_SLACK = 1.5;
const KEEP_MONTHS = 2_000;
/** A confirmation is good for this long after its preview. */
const CONFIRM_MS = 60 * 60_000;

const NEEDS_CONFIRM =
  'This changes the cost of past months. Check them and confirm. Nothing was saved.';
const STALE_CONFIRM =
  'The figures changed since you checked them. Nothing was saved. Check the months and confirm again.';
const EXPIRED_CONFIRM =
  'This check is more than an hour old. Nothing was saved. Check the months and confirm again.';
const RECALCULATE =
  'The figures must be calculated again. Nothing was saved. Wait until the months are shown, then check them and confirm again.';
/** When the preview read its data and when it was made (both epoch ms); both are part of the token. */
interface Stamp {
  asOf: number;
  issued: number;
}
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
   * Months already priced, so that a preview too long for one request goes on where it stopped and its save does not
   * read them again. A preview done in one request keeps nothing: the save prices it anew. The key holds the change,
   * the stored versions, the meter tree, and the month's energy and demand readings up to `asOf`. Not in the key:
   * energy that moved between hours with the same month total.
   */
  private readonly priced = new Map<string, { at: number; change: TariffMonthChange }>();

  constructor(
    private readonly versions: TariffVersionsService,
    private readonly cost: CostService,
    private readonly energy: NodeEnergyService,
    private readonly hierarchy: HierarchyService,
    private readonly stats: StatsService,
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
    const stamp = this.stampOf(plan.confirm);
    // a save does not run for minutes: what is not priced after a few seconds goes back to the page, in stages
    const preview = await this.build(plan, stamp.good, this.stageMs * SAVE_SLACK);
    if (preview.pending || preview.confirm !== (plan.confirm ?? null)) {
      const why = !plan.confirm
        ? NEEDS_CONFIRM
        : stamp.expired
          ? EXPIRED_CONFIRM
          : preview.pending
            ? RECALCULATE
            : STALE_CONFIRM;
      throw new ConflictException({ message: why, details: preview });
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
              ...(m.soFar ? { soFar: true } : {}),
            })),
            noCostAfter: preview.noCostAfter,
          }
        : {},
    );
  }

  /** The stamp of a token while it is still usable: at most an hour old, not from the future, made this month. */
  private stampOf(confirm: string | undefined): { good?: Stamp; expired: boolean } {
    const [asOf, issued] = (confirm ?? '').split('.').map(Number) as [number?, number?];
    const now = Date.now();
    if (!Number.isInteger(asOf) || !Number.isInteger(issued) || issued! > now) {
      return { expired: false };
    }
    if (now - issued! > CONFIRM_MS) return { expired: true };
    return startOfSiteMonth(issued!) === startOfSiteMonth(now)
      ? { good: { asOf: asOf!, issued: issued! }, expired: false }
      : { expired: false };
  }

  /** Energy of all meters per month up to `asOf` (keyed by the start of the site month): the months with data. */
  private async monthsWithData(asOf: number): Promise<Map<number, number>> {
    const e = await this.energy.nodeEnergy({
      tagKey: COST_ENERGY_TAG,
      from: FIRST_DATA,
      to: new Date(asOf),
      grain: 'month',
      deviceIds: [],
      places: true,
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

  /** The demand readings of all meters per month up to `asOf`, as one text per month. */
  private async demandByMonth(asOf: number): Promise<Map<number, string>> {
    const rows = await this.stats.demandByMonth(COST_DEMAND_KEYS, FIRST_DATA, new Date(asOf));
    const out = new Map<number, string>();
    for (const r of rows) {
      const m = r.month.getTime();
      out.set(m, `${out.get(m) ?? ''}${r.tag_id}:${r.unit}:${r.max}:${r.n_good}:${r.total};`);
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
   * The preview of a planned change. After `stageMs` it starts no further months and says how many are done
   * (`pending`). `stamp` is that of the token being checked.
   */
  private async build(
    plan: TariffPlan,
    stamp: Stamp | undefined,
    stageMs: number,
  ): Promise<TariffChangePreview> {
    const started = Date.now();
    const now = started;
    // up to the last settled hour, so the running month does not change under the administrator's hands
    const asOf = stamp?.asOf ?? startOfSiteHour(now) - HOUR_MS;
    const issued = stamp?.issued ?? now;
    const { before, after } = plan;
    const spans = changedSpans(before, after, now);
    const noCostAfter =
      !after.some((s) => isTariffConfigured(s.tariff)) &&
      before.some((s) => isTariffConfigured(s.tariff));
    const energy = spans.length > 0 ? await this.monthsWithData(asOf) : new Map<number, number>();
    const demand = spans.length > 0 ? await this.demandByMonth(asOf) : new Map<number, string>();
    // a month with demand and no energy is a month with data too: its demand charge changes
    const data = new Set([...energy.keys(), ...demand.keys()]);
    const starts: number[] = [];
    if (data.size > 0) {
      const first = Math.max(Math.min(...data), startOfSiteMonth(Math.max(spans[0]!.from, 0)));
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
        .update(
          `${change}|${m}|${Math.min(nextMonth(m), asOf)}|${energy.get(m) ?? ''}|${demand.get(m) ?? ''}`,
        )
        .digest('hex');
    const found = new Map(starts.map((m) => [m, this.priced.get(keyOf(m))?.change]));
    let missing = starts.filter((m) => !found.get(m));
    const fresh = missing.length === starts.length;
    while (missing.length > 0) {
      const batch = missing.slice(0, MONTH_CONCURRENCY);
      missing = missing.slice(batch.length);
      await mapLimit(batch, MONTH_CONCURRENCY, async (m) => {
        const c = await this.priceMonth(plan, m, asOf, energy.get(m));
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
    // done within one request: nothing is kept, so the save calculates what the server would answer then
    if (fresh && Date.now() - started < this.stageMs)
      for (const m of starts) this.priced.delete(keyOf(m));
    const months = starts.map((m) => found.get(m)!);
    const confirmRequired = noCostAfter || starts.some((m) => data.has(m));
    const confirm = confirmRequired
      ? `${asOf}.${issued}.${createHash('sha256')
          .update(
            JSON.stringify([
              asOf,
              issued,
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
