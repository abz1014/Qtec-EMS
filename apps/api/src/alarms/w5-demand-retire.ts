/**
 * Retirement of the W5 demand rule (Wave 4, B2.6w, owner decisions 20 and 24). One demand rule per scope, no double
 * alarms, and the effective setpoint is kept. Everything here is TypeScript: the converted document is built in the
 * `synthesizeLegacyDoc` shape and validated with the strict `AlarmRuleDocSchema` before anything is written; the
 * SQL (migration 0013 and the two `*-w5-retire.repositories.ts`) never reads JSON. This file is not registered in
 * `alarms.module.ts`: it runs from the CLI (`alarms retire-w5-demand`), once after migration 0013.
 *
 * What a site gets (every case audited as `alarm_rule_migrate`):
 * - No document demand rule on the scope: the W5 row becomes the document rule in place (same id, `doc` set,
 *   revision + 1, `enabled` column = `doc.enabled`). `converted`.
 * - A document demand rule exists (the oldest by `created_at`, ties by id, is the target; the others are left as they
 *   are and named in the audit): the W5 row is soft deleted and the setpoints are merged (`merged`). A missing W5
 *   setpoint counts as 90.
 *     - only the W5 rule is enabled: the target takes the W5 setpoint and is enabled, because that setpoint was
 *       already alarming (case `merged_w5_only`);
 *     - only the document is enabled: it keeps its own setpoint (`merged_doc_only`);
 *     - both are enabled: the lower setpoint wins, so no warning is lost (`merged_both`);
 *     - neither is enabled: the target stays exactly as it is and stays disabled (`merged_neither`).
 *   No alarm that was off becomes active. A disabled document is enabled only to carry an enabled W5 setpoint, which
 *   was already alarming. No `highPct` is ever added.
 *
 * Active alarms: a converted rule keeps its id, so its active alarm carries on. A merged W5 rule disappears, so the
 * engine closes its alarm with the note "rule removed" (the documented drop-out) and the target raises its own.
 */
import { AlarmRuleDocSchema, LIMIT_DEFAULTS, RULE_DELAY_MAX_S } from '@qtech-ems/contracts';
import type { AlarmRuleRecord } from '../app-db/alarm.repositories';
import {
  W5DemandRetireRepository,
  type W5Plan,
  type W5RetireInput,
  type W5SiteResult,
} from '../app-db/w5-retire.repositories';

const clampDelay = (n: number): number => Math.min(RULE_DELAY_MAX_S, Math.max(0, Math.trunc(n)));

/** `params.pct` of a W5 demand row: a number in [1, 1000], null (not set), or 'invalid'. */
function w5Pct(p: Record<string, number | null>): number | null | 'invalid' {
  const v = p['pct'];
  if (v === null || v === undefined) return null;
  return typeof v === 'number' && Number.isFinite(v) && v >= 1 && v <= 1000 ? v : 'invalid';
}

export type DemandDocBuild =
  { ok: true; doc: Record<string, unknown>; warnPct: number | null } | { ok: false; error: string };

/**
 * The document of a live W5 demand row, in the shape `synthesizeLegacyDoc` gives it (schemaVersion, category, scope,
 * delayOnS / delayOffS, the kind label when the name is empty) without `legacy` and `params`, plus `warnPct` when
 * the rule has its own setpoint. Validated with the strict schema. A setpoint outside 1..1000 is an error (the site
 * is left unconverted and reported), never a silent change to 90.
 */
export function buildW5DemandDoc(w5: AlarmRuleRecord): DemandDocBuild {
  const pct = w5Pct(w5.params);
  if (pct === 'invalid') {
    return {
      ok: false,
      error: `rule ${w5.id}: the setpoint ${String(w5.params['pct'])} % is outside 1 to 1000 and cannot be a document setpoint`,
    };
  }
  const { legacy: _legacy, params: _params, ...rest } = w5.doc as Record<string, unknown>;
  void _legacy;
  void _params;
  const candidate = {
    ...rest,
    type: 'demand_mdi',
    delayOnS: clampDelay(w5.raiseDelayS),
    delayOffS: clampDelay(w5.clearDelayS),
    ...(pct !== null ? { warnPct: pct } : {}),
  };
  const parsed = AlarmRuleDocSchema.safeParse(candidate);
  if (!parsed.success) {
    return {
      ok: false,
      error: `rule ${w5.id}: the converted document is not valid: ${parsed.error.issues
        .map((i) => `${i.path.join('.') || '(document)'}: ${i.message}`)
        .join('; ')}`,
    };
  }
  return { ok: true, doc: candidate, warnPct: pct };
}

/** The document covers the whole site (`scope.kind === 'all'`); the W5 demand rule is always site-wide. */
function docScopeIsAll(doc: unknown): boolean {
  const scope = (doc as { scope?: { kind?: unknown } } | null)?.scope;
  return scope?.kind === 'all';
}

const eff = (warnPct: number | null | undefined): number => warnPct ?? LIMIT_DEFAULTS.mdiAlarmPct;

/** Pure plan of one W5 demand row (called by the repository inside the site transaction). */
export function planW5Demand(input: W5RetireInput): W5Plan {
  const built = buildW5DemandDoc(input.w5);
  if (!built.ok) return built;
  // a target must be a valid document that covers the same scope; an invalid one is not evaluated by the engine
  const candidates = input.docRules.filter(
    (d) => docScopeIsAll(d.doc) && AlarmRuleDocSchema.safeParse(d.doc).success,
  );
  const target = candidates[0];
  const w5Eff = eff(built.warnPct);
  if (!target) {
    const name = (built.doc['name'] as string) ?? input.w5.name;
    return {
      ok: true,
      action: 'converted',
      doc: built.doc,
      name,
      enabled: input.w5.enabled,
      detail: {
        action: 'converted',
        case: 'converted',
        before: { enabled: input.w5.enabled, warnPct: built.warnPct, revision: input.w5.revision },
        after: {
          enabled: input.w5.enabled,
          warnPct: built.warnPct,
          revision: input.w5.revision + 1,
        },
      },
    };
  }
  const tdoc = AlarmRuleDocSchema.parse(target.doc);
  const tWarn = tdoc.type === 'demand_mdi' ? tdoc.warnPct : undefined;
  const tEff = eff(tWarn);
  const wOn = input.w5.enabled;
  const tOn = target.enabled;
  let nextWarn: number | undefined = tWarn;
  let nextOn = tOn;
  let kase: string;
  let write = true;
  if (wOn && !tOn) {
    kase = 'merged_w5_only';
    nextWarn = w5Eff;
    nextOn = true;
  } else if (!wOn && tOn) {
    kase = 'merged_doc_only';
  } else if (wOn && tOn) {
    kase = 'merged_both';
    if (w5Eff < tEff) nextWarn = w5Eff;
  } else {
    kase = 'merged_neither';
    write = false;
  }
  const doc = write
    ? {
        ...(target.doc as Record<string, unknown>),
        enabled: nextOn,
        ...(nextWarn !== undefined ? { warnPct: nextWarn } : {}),
      }
    : null;
  if (doc) {
    const ok = AlarmRuleDocSchema.safeParse(doc);
    if (!ok.success) {
      return {
        ok: false,
        error: `rule ${target.id}: the merged document is not valid: ${ok.error.issues
          .map((i) => `${i.path.join('.') || '(document)'}: ${i.message}`)
          .join('; ')}`,
      };
    }
  }
  return {
    ok: true,
    action: 'merged',
    targetId: target.id,
    doc,
    enabled: nextOn,
    detail: {
      action: 'merged',
      case: kase,
      w5: { enabled: wOn, warnPct: built.warnPct, effective: w5Eff },
      before: { enabled: tOn, warnPct: tWarn ?? null, effective: tEff, revision: target.revision },
      after: {
        enabled: nextOn,
        warnPct: nextWarn ?? null,
        effective: eff(nextWarn),
        revision: write ? target.revision + 1 : target.revision,
      },
      otherDocumentRules: candidates.slice(1).map((d) => d.id),
    },
  };
}

export interface RetireOptions {
  at?: Date;
  /** Audit actor name, for example `cli:alice`. */
  actorName: string;
}

export interface RetireReport {
  sites: W5SiteResult[];
  converted: number;
  merged: number;
  failed: number;
}

/** Converts every site that still has a live W5 demand rule. Idempotent: a second run finds nothing to do. */
export async function retireW5Demand(
  repo: W5DemandRetireRepository,
  opts: RetireOptions,
): Promise<RetireReport> {
  const sites: W5SiteResult[] = [];
  for (const siteId of await repo.listPendingSites()) {
    sites.push(
      await repo.convertSite(siteId, planW5Demand, {
        at: opts.at ?? new Date(),
        actorName: opts.actorName,
      }),
    );
  }
  const rules = sites.flatMap((s) => s.rules);
  return {
    sites,
    converted: rules.filter((r) => r.action === 'converted').length,
    merged: rules.filter((r) => r.action === 'merged').length,
    failed: sites.filter((s) => !s.ok).length,
  };
}

/**
 * `--revert`, run before `down 1` of migration 0013: copies the current `doc.warnPct` of every converted rule into
 * the backup row's `params.pct`, so the down keeps a setpoint edited after the conversion (no setpoint is `null`,
 * the W5 "use the default"). Everything else of the W5 row comes back as it was before the conversion.
 */
export async function revertW5Demand(repo: W5DemandRetireRepository): Promise<number> {
  return repo.revertSetpoints((rule, params) => {
    const w = (rule.doc as { warnPct?: unknown }).warnPct;
    return { ...params, pct: typeof w === 'number' ? w : null };
  });
}
