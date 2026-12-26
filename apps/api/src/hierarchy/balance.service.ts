import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import type {
  MeterCoverage,
  MissingReason,
  BalanceBucket,
  BalanceQuality,
  BalanceSource,
  BalanceSummary,
  EnergyBalance,
} from '@qtech-ems/contracts';
import {
  fromFeedersNote,
  lostIncomers,
  successorsAsTotals,
  buildCoverage,
  COVERAGE_MISSING_BELOW,
  counterKwhFactor,
  DEFAULT_BALANCE_TAG,
  HIERARCHY_NODE_ID_RE,
  isNonMeteredKind,
  retiredIdsForWindow,
} from '@qtech-ems/contracts';
import { HierarchyRepository } from '../app-db/app.repositories';
import { MeterReplacementRepository } from '../app-db/meter-replacement.repositories';
import {
  findPlaceTags,
  placeEnd,
  placeEnergy,
  placeLinks,
  placeRetired,
  placeSpareWarnings,
  placeStarts,
  placeUnitWarnings,
} from '../history/place-energy';
import { FIVE_YEARS_MS, QueryReader } from '../common/query-reader';
import { GRAINS, Grain, MAX_HOUR_SPAN_MS } from '../history/dto';
import { HistoryRepository } from '../history/history.repository';
import { planBalance } from './balance.plan';
import { missingReasons, onlineThresholdMs } from './coverage-reasons';
import { coverageShare, NodeEnergyService } from './node-energy.service';
import { HierarchyService } from './hierarchy.service';
import { AppConfig } from '../config';
import { APP_CONFIG } from '../db/db.service';

export interface BalanceQuery {
  siteId?: string;
  tagKey: string;
  from: Date;
  to: Date;
  grain: Grain;
}

export function parseBalanceQuery(q: Record<string, unknown>): BalanceQuery {
  const r = new QueryReader(q);
  const siteId = r.id('siteId', false);
  const tagKey = r.id('tagKey', false) ?? DEFAULT_BALANCE_TAG;
  const from = r.instant('from', true);
  const to = r.instant('to', true);
  const grain = r.oneOf('grain', GRAINS, true);
  r.range(from, to, FIVE_YEARS_MS, '5 years');
  if (r.ok && grain === 'hour' && to!.getTime() - from!.getTime() > MAX_HOUR_SPAN_MS) {
    r.fail('time span must not exceed 62 days for grain=hour');
  }
  r.done();
  return { siteId, tagKey, from: from!, to: to!, grain: grain! };
}

/** `est`: the estimated (gap) part of `kwh`, in kWh (#304). */
type Cell = { kwh: number; complete: boolean; est: number } | null;

const round = (n: number, dp: number): number => {
  const f = 10 ** dp;
  return Math.round(n * f) / f;
};

@Injectable()
export class BalanceService {
  constructor(
    private readonly hierarchy: HierarchyService,
    private readonly repo: HierarchyRepository,
    private readonly history: HistoryRepository,
    @Optional() @Inject(APP_CONFIG) config?: AppConfig,
    @Optional() private readonly replacements?: MeterReplacementRepository,
    @Optional() private readonly energy?: NodeEnergyService,
  ) {
    this.thresholdMs = onlineThresholdMs(config);
  }

  private readonly thresholdMs: number;

  async balance(nodeId: string, q: BalanceQuery): Promise<EnergyBalance> {
    if (!HIERARCHY_NODE_ID_RE.test(nodeId)) throw new BadRequestException('invalid node id');
    const siteId = await this.hierarchy.resolveSite(q.siteId);
    const tree = (await this.repo.getCurrent(siteId)).nodes;
    let nodes = tree;
    const node = nodes.find((n) => n.id === nodeId);
    if (!node) throw new NotFoundException(`node "${nodeId}" not found`);
    if (node.kind === 'meter') {
      throw new BadRequestException('a meter has no child nodes to balance');
    }
    if (isNonMeteredKind(node.kind)) {
      throw new BadRequestException(`"${node.kind}" nodes are not metered and cannot be balanced`);
    }
    // A retired meter counts only for time before its retirement date (OD-05, C-4); no known date = not counted.
    const allDevices = await this.history.listDevices();
    // the current meter of a place means the place with its replaced meters (F-11, R5-2)
    const links = await placeLinks(this.replacements);
    nodes = successorsAsTotals(
      tree,
      links,
      new Set(allDevices.filter((d) => !d.enabled).map((d) => d.id)),
    );
    const retired = placeRetired(
      retiredIdsForWindow(
        allDevices.map((d) => ({ id: d.id, enabled: d.enabled, retiredAt: d.retired_at })),
        q.from,
        q.to,
      ),
      links,
      allDevices,
      nodes,
      q.from,
      q.to,
    );
    const below = new Set([nodeId]);
    for (let size = 0; size !== below.size;) {
      size = below.size;
      for (const n of nodes) if (n.parentId && below.has(n.parentId)) below.add(n.id);
    }
    const spare = placeSpareWarnings(links, allDevices, nodes, q.from, q.to, below);
    const deviceName = new Map(allDevices.map((d) => [d.id, d.name]));
    const plan = planBalance(nodes, nodeId, { retired })!;
    // where an incomer is missing the screen shows the feeders' sum, and says so (owner decision 2026-12-26)
    const fromFeeders = lostIncomers(nodes, nodeId, retired).map((n) => fromFeedersNote(n.name));
    // an incomer of this node or below it that stops inside the period (F-11)
    const stopped =
      (await this.energy?.stoppedNotes(
        siteId,
        nodes,
        q.from,
        q.to,
        new Set(nodes.flatMap((n) => (below.has(n.id) && n.deviceId ? [n.deviceId] : []))),
      )) ?? [];
    if (plan.children.length === 0) {
      // A node whose children are all gone or retired is a valid state, not a bad request: answer with
      // an empty balance and say why, so clients show an empty state instead of a failed request.
      return {
        siteId,
        nodeId,
        tagKey: q.tagKey,
        grain: q.grain,
        from: q.from.toISOString(),
        to: q.to.toISOString(),
        incomer: plan.incomer,
        children: [],
        series: [],
        summary: summarize([]),
        warnings: [
          ...(spare.length > 0 ? spare : [`node "${nodeId}" has no live child nodes to balance`]),
          ...fromFeeders,
          ...stopped,
        ],
      };
    }

    const warnings: string[] = [...fromFeeders, ...stopped];
    if (!plan.incomer)
      warnings.push(`node "${nodeId}" has no total meter; no residual can be computed`);
    for (const c of plan.children) {
      if (c.kind === 'unmeasured') warnings.push(`child "${c.nodeId}" has no meter below it`);
    }

    // Resolve the counter tag of every involved device.
    const deviceIds = [
      ...new Set([
        ...(plan.incomer?.deviceIds ?? []),
        ...plan.children.flatMap((c) => c.deviceIds),
      ]),
    ];
    const tags = await findPlaceTags(
      this.history,
      links,
      deviceIds.map((d) => [d, q.tagKey] as const),
    );
    const usable = new Map<string, { id: number; factor: number }>();
    // meters left out by their setup: "setup incomplete", never "communication lost" (owner answer 22)
    const setup = new Map<string, MissingReason>();
    for (const d of deviceIds) {
      const t = tags.find((x) => x.device_id === d);
      if (!t) {
        warnings.push(`device "${d}" has no tag "${q.tagKey}"`);
        setup.set(d, 'setup_no_tag');
      } else if (!t.is_counter) {
        warnings.push(`tag "${q.tagKey}" of device "${d}" is not a counter`);
        setup.set(d, 'setup_not_counter');
      } else if (counterKwhFactor(t.unit) !== null)
        usable.set(d, { id: t.id, factor: counterKwhFactor(t.unit)! });
      else {
        warnings.push(`tag "${q.tagKey}" of device "${d}" has unsupported unit "${t.unit}"`);
        setup.set(d, 'setup_unit');
      }
    }

    warnings.push(
      ...placeUnitWarnings(
        links,
        tags.filter((t) => [...usable.values()].some((u) => u.id === t.id)),
        q.from,
        q.to,
      ),
      ...spare,
    );

    // device -> bucket -> value
    const perDevice = new Map<string, Map<string, Cell>>();
    const minutesOf = new Map<string, { ts: Date; minutes: number; expectedMinutes: number }[]>();
    const bucketSet = new Set<string>();
    if (usable.size > 0) {
      const ids = new Set([...usable.values()].map((u) => u.id));
      const rows = await placeEnergy(
        this.history,
        links,
        tags.filter((t) => ids.has(t.id)),
        allDevices,
        q.from,
        q.to,
        q.grain,
      );
      const deviceOf = new Map([...usable].map(([d, u]) => [u.id, { d, factor: u.factor }]));
      for (const r of rows) {
        const dev = deviceOf.get(r.tag_id);
        if (!dev) continue;
        const ts = r.ts.toISOString();
        bucketSet.add(ts);
        const m = perDevice.get(dev.d) ?? new Map<string, Cell>();
        m.set(
          ts,
          r.energy === null
            ? null
            : {
                kwh: Number(r.energy) * dev.factor,
                complete: r.complete,
                // the energy of the estimated minutes: a bucket's energy shared out by its minutes (`n_gap` counts
                // the estimated ones since migration 0021); the exact split is not stored
                est:
                  Number(r.minutes) > 0
                    ? Number(r.energy) *
                      dev.factor *
                      Math.min(1, Math.max(0, Number(r.n_gap) / Number(r.minutes)))
                    : 0,
              },
        );
        perDevice.set(dev.d, m);
        const mins = minutesOf.get(dev.d) ?? [];
        mins.push({
          ts: r.ts,
          minutes: Number(r.minutes),
          expectedMinutes: Number(r.expected_minutes),
        });
        minutesOf.set(dev.d, mins);
      }
    }

    /** Value of a source in a bucket; null when none of its devices has data. */
    const read = (s: BalanceSource | null, ts: string): Cell => {
      if (!s) return null;
      let kwh = 0;
      let est = 0;
      let seen = 0;
      let complete = true;
      for (const d of s.deviceIds) {
        const cell = perDevice.get(d)?.get(ts) ?? null;
        if (cell) {
          kwh += cell.kwh;
          est += cell.est;
          seen++;
          complete &&= cell.complete;
        } else complete = false;
      }
      return seen === 0 ? null : { kwh, complete, est };
    };

    const series: BalanceBucket[] = [...bucketSet].sort().map((ts) => {
      const inc = read(plan.incomer, ts);
      const kids = plan.children.map((c) => read(c, ts));
      const present = kids.filter((k): k is NonNullable<Cell> => k !== null);
      const childrenKwh = present.length > 0 ? present.reduce((a, k) => a + k.kwh, 0) : null;
      const childrenEst = present.reduce((a, k) => a + k.est, 0);
      const residual = inc && childrenKwh !== null ? inc.kwh - childrenKwh : null;
      // A child that is metered must be present and complete for a "good" bucket.
      const allGood =
        inc?.complete === true &&
        plan.children.every((c, i) => c.kind === 'unmeasured' || kids[i]?.complete === true);
      const quality: BalanceQuality = residual === null ? 'missing' : allGood ? 'good' : 'partial';
      return {
        ts,
        incomerKwh: inc ? round(inc.kwh, 3) : null,
        childrenKwh: childrenKwh === null ? null : round(childrenKwh, 3),
        residualKwh: residual === null ? null : round(residual, 3),
        residualPct:
          residual !== null && inc && inc.kwh > 0 ? round((residual / inc.kwh) * 100, 2) : null,
        byChild: kids.map((k) => (k ? round(k.kwh, 3) : null)),
        quality,
        incomerEstimatedKwh: round(inc?.est ?? 0, 3),
        childrenEstimatedKwh: round(childrenEst, 3),
      };
    });

    // Period-level coverage: a source is missing when it has no data in any bucket of the period.
    const sources = [
      ...(plan.incomer ? [plan.incomer] : []),
      ...plan.children.filter((c) => c.kind !== 'unmeasured'),
    ];
    // One entry per meter (device): a child made of several meters counts each of them.
    const hasData = (d: string) => [...(perDevice.get(d)?.values() ?? [])].some((c) => c !== null);
    const meters = new Map<string, string>();
    for (const s of sources) {
      for (const d of s.deviceIds) {
        // the meter is named, not the area that holds it: its node name, as cost and the energy screens do
        if (!meters.has(d))
          meters.set(d, nodes.find((n) => n.deviceId === d)?.name ?? deviceName.get(d) ?? d);
      }
    }
    // share of the period with data, per meter (estimated gap minutes count as covered, owner answer 19); a meter
    // retired inside the window is judged up to its retirement date (owner answer D4)
    const dated = new Map<string, number>(
      allDevices.flatMap((d) => {
        const end = placeEnd(d.id, links, d.retired_at, d.enabled);
        return end && end < q.to ? [[d.id, end.getTime()] as const] : [];
      }),
    );
    const starts = await placeStarts(this.history, links, [...meters.keys()], q.to);
    const shareOf = new Map<string, number>();
    for (const d of meters.keys()) {
      const sh = !hasData(d)
        ? null
        : coverageShare(minutesOf.get(d) ?? [], {
            from: q.from.getTime(),
            to: q.to.getTime(),
            now: Date.now(),
            start: starts.get(d) ?? null,
            until: dated.get(d) ?? null,
          });
      if (sh !== null) shareOf.set(d, sh);
    }
    const lacking = [...meters.keys()].filter(
      (d) => !hasData(d) || (shareOf.get(d) ?? 1) < COVERAGE_MISSING_BELOW,
    );
    const reasons = await missingReasons(this.history, lacking, new Date(), this.thresholdMs, {
      tagKey: q.tagKey,
      setup,
    });
    const coverage: MeterCoverage | null =
      meters.size === 0
        ? null
        : buildCoverage(
            [...meters].map(([d, name]) => ({
              id: d,
              name,
              hasData: hasData(d),
              // a meter with some data is only "comm lost" when it is offline now; otherwise its share says it
              reason:
                hasData(d) && reasons.get(d) !== 'communication_lost'
                  ? null
                  : (reasons.get(d) ?? null),
              ...(shareOf.has(d) ? { pct: shareOf.get(d)! } : {}),
            })),
          );
    const summary = summarize(series);
    setEstimatedPct(summary);
    // owner answers 18 and 134: the loss figure needs every meter of the balance at 95% of the period or more
    if (coverage && (coverage.missing.length > 0 || (coverage.low?.length ?? 0) > 0)) {
      // OD-11 at the period level (like the node-energy planner): the sums of the meters with data over the whole
      // period, and the remainder as a dash; the buckets themselves keep their own residual and quality
      const total = (f: (b: BalanceBucket) => number | null) => {
        const v = series.map(f).filter((x): x is number => x !== null);
        return v.length
          ? round(
              v.reduce((a, x) => a + x, 0),
              3,
            )
          : null;
      };
      summary.incomerKwh = total((b) => b.incomerKwh);
      summary.childrenKwh = total((b) => b.childrenKwh);
      summary.residualKwh = null;
      summary.residualPct = null;
      const est = (f: (b: BalanceBucket) => number | undefined) =>
        round(
          series.reduce((a, b) => a + (f(b) ?? 0), 0),
          3,
        );
      summary.incomerEstimatedKwh = est((b) => b.incomerEstimatedKwh);
      summary.childrenEstimatedKwh = est((b) => b.childrenEstimatedKwh);
      setEstimatedPct(summary);
    }
    return {
      siteId,
      nodeId,
      tagKey: q.tagKey,
      grain: q.grain,
      from: q.from.toISOString(),
      to: q.to.toISOString(),
      incomer: plan.incomer,
      children: plan.children,
      series,
      summary,
      coverage,
      warnings,
    };
  }
}

function summarize(series: BalanceBucket[]): BalanceSummary {
  const covered = series.filter((b) => b.residualKwh !== null);
  if (covered.length === 0) {
    return {
      incomerKwh: null,
      childrenKwh: null,
      residualKwh: null,
      residualPct: null,
      coveredBuckets: 0,
      totalBuckets: series.length,
      quality: 'missing',
    };
  }
  const incomer = covered.reduce((a, b) => a + (b.incomerKwh ?? 0), 0);
  const children = covered.reduce((a, b) => a + (b.childrenKwh ?? 0), 0);
  const residual = incomer - children;
  const estOf = (f: (b: BalanceBucket) => number | undefined) =>
    round(
      covered.reduce((a, b) => a + (f(b) ?? 0), 0),
      3,
    );
  return {
    incomerEstimatedKwh: estOf((b) => b.incomerEstimatedKwh),
    childrenEstimatedKwh: estOf((b) => b.childrenEstimatedKwh),
    incomerKwh: round(incomer, 3),
    childrenKwh: round(children, 3),
    residualKwh: round(residual, 3),
    residualPct: incomer > 0 ? round((residual / incomer) * 100, 2) : null,
    coveredBuckets: covered.length,
    totalBuckets: series.length,
    quality:
      covered.length === series.length && covered.every((b) => b.quality === 'good')
        ? 'good'
        : 'partial',
  };
}

/**
 * The estimated share of the energy that feeds the loss (owner answer, 2026-12-18, part 2): of the larger of the
 * incomer and the children energy, the estimated part in percent. Nothing is changed when there is no energy.
 */
function setEstimatedPct(s: BalanceSummary): void {
  const inc = s.incomerKwh ?? 0;
  const kids = s.childrenKwh ?? 0;
  const [basis, est] =
    inc >= kids ? [inc, s.incomerEstimatedKwh ?? 0] : [kids, s.childrenEstimatedKwh ?? 0];
  s.estimatedPct = basis > 0 ? round((100 * est) / basis, 2) : null;
}
