import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import {
  KpiDenominatorsPutSchema,
  siteMidnight,
  siteParts,
  toSiteIso,
  type KpiDenominator,
  type KpiPeriodGrain,
} from '@qtech-ems/contracts';
import type { KpiDenominatorRecord } from '../app-db/kpi.repositories';
import {
  KpiChangedSince,
  KpiGrainConflict,
  KpiRepository,
  type KpiRemoval,
  type KpiUpsert,
} from '../app-db/kpi.repositories';
import type { AuthedRequest } from '../auth/auth.guard';
import { parseIsoInstant } from '../common/query-reader';
import { HierarchyService } from '../hierarchy/hierarchy.service';

const CHANGED_SINCE =
  'Someone changed or removed this entry after you opened this window. Nothing was saved. Close it and look again.';

/** At most this many entries carry their old and new value in the audit row (the rest are only counted). */
export const KPI_AUDIT_DETAIL_MAX = 20;

export interface KpiPutResult {
  entries: KpiDenominator[];
  audit: {
    upserted: number;
    removed: number;
    names: string[];
    changes: { id: string; periodStart: string; old: number | null; new: number | null }[];
  } | null;
}

const toDto = (r: KpiDenominatorRecord): KpiDenominator => ({
  id: r.id,
  siteId: r.siteId,
  name: r.name,
  unit: r.unit,
  periodGrain: r.periodGrain,
  periodStart: toSiteIso(r.periodStart.getTime()),
  value: r.value,
  enteredBy: r.enteredBy,
  enteredAt: r.enteredAt ? r.enteredAt.toISOString() : null,
});

/** The first instant of the period that holds `ms`, in site time. */
function alignedStart(ms: number, grain: KpiPeriodGrain): number {
  const p = siteParts(ms);
  if (grain === 'year') return siteMidnight(p.y, 0, 1);
  if (grain === 'month') return siteMidnight(p.y, p.m, 1);
  return siteMidnight(p.y, p.m, p.d);
}

const keyOf = (id: string, at: Date) => `${id}|${at.getTime()}`;

/**
 * KPI inputs (B5.7a): the denominators (production units, floor area, ...) a site enters per period. There are no
 * built-in names; the id is a key the page derives from the name.
 */
@Injectable()
export class KpiService {
  constructor(
    private readonly repo: KpiRepository,
    private readonly hierarchy: HierarchyService,
  ) {}

  async list(siteId: string | undefined, from?: Date, to?: Date): Promise<KpiDenominator[]> {
    const site = await this.hierarchy.resolveSite(siteId);
    return (await this.repo.list(site, from, to)).map(toDto);
  }

  /** Validates, removes, upserts, and returns every entry of the site plus what the controller audits. */
  async put(siteId: string | undefined, raw: unknown, req: AuthedRequest): Promise<KpiPutResult> {
    const parsed = KpiDenominatorsPutSchema.safeParse(raw ?? {});
    if (!parsed.success) {
      const i = parsed.error.issues[0];
      throw new BadRequestException(
        `body${i.path.length ? '.' + i.path.join('.') : ''}: ${i.message}`,
      );
    }
    const site = await this.hierarchy.resolveSite(siteId);
    const when = (iso: string, where: string): Date => {
      const d = parseIsoInstant(iso);
      if (!d)
        throw new BadRequestException(`${where}: periodStart must be an ISO 8601 time with offset`);
      return d;
    };

    const user = req.user;
    const enteredBy = user ? (user.displayName ?? user.username) : null;
    const enteredAt = new Date();

    const upserts = new Map<string, KpiUpsert>();
    parsed.data.entries.forEach((e, i) => {
      const at = when(e.periodStart, `entries.${i}`);
      if (alignedStart(at.getTime(), e.periodGrain) !== at.getTime()) {
        throw new BadRequestException(
          `entries.${i}: periodStart must be the first moment of the ${e.periodGrain} (00:00 +05:00${e.periodGrain === 'day' ? '' : ', first day'})`,
        );
      }
      upserts.set(keyOf(e.id, at), {
        siteId: site,
        id: e.id,
        periodStart: at,
        name: e.name,
        unit: e.unit,
        periodGrain: e.periodGrain,
        value: e.value,
        enteredBy,
        enteredAt,
        was: e.was,
      });
    });
    const removes = new Map<string, KpiRemoval>();
    (parsed.data.remove ?? []).forEach((r, i) => {
      const at = when(r.periodStart, `remove.${i}`);
      const k = keyOf(r.id, at);
      if (upserts.has(k)) {
        throw new BadRequestException(`remove.${i}: the same entry is also in entries`);
      }
      removes.set(k, { siteId: site, id: r.id, periodStart: at, was: r.was });
    });

    const before = new Map(
      (await this.repo.list(site)).map((r) => [keyOf(r.id, r.periodStart), r]),
    );
    try {
      await this.repo.apply([...upserts.values()], [...removes.values()]);
    } catch (e) {
      if (e instanceof KpiGrainConflict) throw new BadRequestException(e.message);
      if (e instanceof KpiChangedSince) throw new ConflictException(CHANGED_SINCE);
      throw e;
    }

    // a removal of an entry that does not exist changes nothing
    const effectiveRemoves = [...removes.entries()].filter(
      ([k, r]) => r.was !== undefined || before.has(k),
    );
    const changes: { id: string; periodStart: string; old: number | null; new: number | null }[] =
      [];
    for (const [k, u] of upserts) {
      changes.push({
        id: u.id,
        periodStart: toSiteIso(u.periodStart.getTime()),
        // a checked save replaced exactly what it was made from
        old: u.was !== undefined ? (u.was?.value ?? null) : (before.get(k)?.value ?? null),
        new: u.value,
      });
    }
    for (const [k, r] of effectiveRemoves) {
      changes.push({
        id: r.id,
        periodStart: toSiteIso(r.periodStart.getTime()),
        old: r.was?.value ?? before.get(k)?.value ?? null,
        new: null,
      });
    }
    const names = [
      ...new Set([
        ...[...upserts.values()].map((u) => u.name),
        ...effectiveRemoves.map(([k, r]) => r.was?.name ?? before.get(k)?.name ?? ''),
      ]),
    ]
      .filter((n) => n !== '')
      .slice(0, KPI_AUDIT_DETAIL_MAX);

    return {
      entries: (await this.repo.list(site)).map(toDto),
      audit: {
        upserted: upserts.size,
        removed: effectiveRemoves.length,
        names,
        changes: changes.slice(0, KPI_AUDIT_DETAIL_MAX),
      },
    };
  }
}
