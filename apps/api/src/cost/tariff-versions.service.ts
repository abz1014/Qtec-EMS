import { createHash, randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  EMPTY_TARIFF,
  NO_ENERGY_RATES_MESSAGE,
  tariffAt,
  type TariffChangeInput,
  TariffDocSchema,
  TariffVersionInputSchema,
  toSiteIso,
  type TariffDoc,
  type TariffSlice,
  type TariffVersion,
  type TariffVersionList,
} from '@qtech-ems/contracts';
import {
  TariffVersionNoFirst,
  TariffVersionRepository,
  TariffVersionsChanged,
  TariffVersionStartTaken,
  versionsFingerprint,
  type TariffVersionRecord,
} from '../app-db/tariff-version.repositories';
import { AuditService } from '../auth/audit.service';
import type { AuthedRequest } from '../auth/auth.guard';
import { SystemSettingsService } from '../settings/system-settings.service';

const HOUR_MS = 3_600_000;

const revisionOf = (fingerprint: string): string =>
  createHash('sha256').update(fingerprint).digest('hex').slice(0, 32);

const START_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(Z|[+-]\d{2}:\d{2})?)?$/;
/** A start before this year or after the next is a typing mistake, not a tariff. */
const MIN_YEAR = 2000;
const MAX_YEAR = 2100;

/**
 * Parse a version start: `YYYY-MM-DD` is site midnight; a date-time without an offset is site time. The date and the
 * time must be real (no 30 February, no 25:00), seconds must be zero, the year 2000 to 2100, and the instant must fall
 * on a whole site hour (the cost is computed per hour). Throws 400.
 */
export function parseVersionStart(raw: string): Date {
  const m = START_RE.exec(raw);
  if (!m) throw new BadRequestException('effectiveFrom must be a date (YYYY-MM-DD) or a date-time');
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const [h, mi] = [Number(m[4] ?? 0), Number(m[5] ?? 0)];
  const real = new Date(Date.UTC(y, mo - 1, d, h, mi));
  if (
    y < MIN_YEAR ||
    y > MAX_YEAR ||
    real.getUTCFullYear() !== y ||
    real.getUTCMonth() !== mo - 1 ||
    real.getUTCDate() !== d ||
    h > 23 ||
    mi > 59
  ) {
    throw new BadRequestException('effectiveFrom is not a real date and time');
  }
  if (Number(m[6] ?? 0) !== 0 || Number(m[7] ?? 0) !== 0) {
    throw new BadRequestException('effectiveFrom must be on a whole hour (site time)');
  }
  let offsetMin = 5 * 60; // no zone given: site time
  const zone = m[8];
  if (zone === 'Z') offsetMin = 0;
  else if (zone) {
    offsetMin =
      (zone[0] === '-' ? -1 : 1) * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(4, 6)));
  }
  const ms = real.getTime() - offsetMin * 60_000;
  if (ms % HOUR_MS !== 0) {
    throw new BadRequestException('effectiveFrom must be on a whole hour (site time)');
  }
  return new Date(ms);
}

/**
 * Tariff versions (C-3, OD-06). The versions table is the source of truth on PostgreSQL once it has a row; until then
 * (and always on SQL Server) the single stored tariff (`tariff_doc`) is the one version, as before.
 */
@Injectable()
export class TariffVersionsService {
  private readonly log = new Logger('TariffVersions');

  constructor(
    private readonly repo: TariffVersionRepository,
    private readonly settings: SystemSettingsService,
    private readonly audit: AuditService,
  ) {}

  get supported(): boolean {
    return this.repo.supported;
  }

  private doc(rates: unknown, id: string): TariffDoc {
    const p = TariffDocSchema.safeParse(rates);
    if (p.success) return p.data;
    this.log.warn(`stored tariff version ${id} is invalid; treated as not set`);
    return EMPTY_TARIFF;
  }

  /** The versions the cost is computed with, sorted by start; never empty. */
  async slices(): Promise<TariffSlice[]> {
    if (this.repo.supported) {
      const rows = await this.repo.list();
      if (rows.length > 0) {
        return rows.map((r) => ({
          from: r.effectiveFrom ? r.effectiveFrom.getTime() : -Infinity,
          tariff: this.doc(r.rates, r.id),
        }));
      }
    }
    return [{ from: -Infinity, tariff: await this.settings.get('tariff_doc') }];
  }

  /** The tariff in force at `at` (default now). */
  async tariffAt(at: number = Date.now()): Promise<TariffDoc> {
    return tariffAt(await this.slices(), at).tariff;
  }

  private toDto(r: TariffVersionRecord, inForce: boolean): TariffVersion {
    return {
      id: r.id,
      effectiveFrom: r.effectiveFrom ? toSiteIso(r.effectiveFrom.getTime()) : null,
      tariff: this.doc(r.rates, r.id),
      createdAt: r.createdAt.toISOString(),
      createdBy: r.createdBy,
      updatedAt: r.updatedAt.toISOString(),
      updatedBy: r.updatedBy,
      inForce,
    };
  }

  async list(now: number = Date.now()): Promise<TariffVersionList> {
    await this.need();
    const rows = await this.repo.list();
    let inForce = rows.length > 0 ? 0 : -1;
    rows.forEach((r, k) => {
      if (k > 0 && r.effectiveFrom && r.effectiveFrom.getTime() <= now) inForce = k;
    });
    return {
      versions: rows.map((r, k) => this.toDto(r, k === inForce)),
      revision: revisionOf(versionsFingerprint(rows)),
    };
  }

  private need() {
    if (!this.repo.supported) {
      // the Unsupported repository throws the 501 itself; this keeps the message in one place
      return this.repo.list();
    }
  }

  private parseBody(body: unknown) {
    const parsed = TariffVersionInputSchema.safeParse(body);
    if (!parsed.success) {
      // the energy-rates message is a sentence for the user: it goes without the field name, as in the one-step save
      throw new BadRequestException(
        parsed.error.issues
          .map((i) =>
            i.message === NO_ENERGY_RATES_MESSAGE
              ? i.message
              : `${i.path.join('.') || 'body'}: ${i.message}`,
          )
          .join('; '),
      );
    }
    return parsed.data;
  }

  /**
   * Validate a change and work out what it does, without writing anything. `body` is the version body of a create
   * or update. The first version is "from the beginning" (its start is not used); later ones need a start.
   */
  async plan(
    action: TariffChangeInput['action'],
    id: string | undefined,
    body: unknown,
    revision?: string,
  ) {
    await this.need();
    const input = action === 'delete' ? null : this.parseBody(body);
    const rows = await this.repo.list();
    const state = versionsFingerprint(rows);
    const seen = revision ?? input?.revision;
    // first of all: what the administrator looked at is not what is stored now
    if (seen !== undefined && seen !== revisionOf(state)) {
      throw new ConflictException(new TariffVersionsChanged().message);
    }
    const prior = action === 'create' ? undefined : rows.find((r) => r.id === id);
    if (action !== 'create' && !prior) {
      throw new NotFoundException(`tariff version "${id ?? ''}" not found`);
    }
    let from: Date | null = null;
    if (action === 'delete') {
      if (prior!.effectiveFrom === null) {
        throw new ConflictException('The first tariff version cannot be deleted');
      }
    } else if (action === 'create') {
      if (rows.length > 0) {
        if (!input!.effectiveFrom) {
          throw new BadRequestException(
            'effectiveFrom: a start date is required for a new version',
          );
        }
        from = parseVersionStart(input!.effectiveFrom);
      }
    } else if (prior!.effectiveFrom === null) {
      if (input!.effectiveFrom) {
        throw new BadRequestException(
          'effectiveFrom: the first version always applies from the beginning; its start cannot be changed',
        );
      }
    } else {
      if (!input!.effectiveFrom) {
        throw new BadRequestException('effectiveFrom: a start date is required');
      }
      from = parseVersionStart(input!.effectiveFrom);
    }
    const others = rows.filter((r) => r !== prior);
    if (from && others.some((r) => r.effectiveFrom?.getTime() === from.getTime())) {
      throw new ConflictException(new TariffVersionStartTaken().message);
    }
    const slice = (r: TariffVersionRecord): TariffSlice => ({
      from: r.effectiveFrom ? r.effectiveFrom.getTime() : -Infinity,
      tariff: this.doc(r.rates, r.id),
    });
    const after = others.map(slice);
    if (input) after.push({ from: from ? from.getTime() : -Infinity, tariff: input.tariff });
    after.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
    return {
      action,
      prior,
      from,
      tariff: input?.tariff ?? null,
      confirm: input?.confirm,
      // from the rows read above, so the plan and its state are of one and the same read
      before: rows.length > 0 ? rows.map(slice) : await this.slices(),
      after,
      state,
      revision: revisionOf(state),
    };
  }

  /**
   * Write a planned change and log it with the old and the new start and rates (`extra` adds the months that got a
   * new price). 409 when the versions are no longer the ones the plan was made from. Returns the version id.
   */
  async apply(
    plan: TariffPlan,
    req: AuthedRequest,
    extra: Record<string, unknown> = {},
  ): Promise<string> {
    const { action, prior, from, tariff, state } = plan;
    const id = prior?.id ?? randomUUID();
    const now = new Date();
    const by = req.user?.username ?? null;
    let found = true;
    try {
      if (action === 'create') {
        await this.repo.insert(
          {
            id,
            effectiveFrom: from,
            rates: tariff,
            createdAt: now,
            createdBy: by,
            updatedAt: now,
            updatedBy: by,
          },
          state,
        );
      } else if (action === 'update') {
        found = await this.repo.update(id, from, tariff, now, by, state);
      } else {
        found = await this.repo.remove(id, state);
      }
    } catch (e) {
      if (
        e instanceof TariffVersionStartTaken ||
        e instanceof TariffVersionNoFirst ||
        e instanceof TariffVersionsChanged
      ) {
        throw new ConflictException(e.message);
      }
      throw e;
    }
    if (!found) throw new NotFoundException(`tariff version "${id}" not found`);
    const iso = (d: Date | null) => (d ? toSiteIso(d.getTime()) : null);
    // for an added or deleted version: the rates that priced, or price from now on, the instant it starts at
    const at = (slices: TariffSlice[], d: Date | null) =>
      tariffAt(slices, d ? d.getTime() : -Infinity).tariff;
    const old = prior
      ? { effectiveFrom: iso(prior.effectiveFrom), tariff: prior.rates }
      : { tariff: at(plan.before, from) };
    const next =
      action === 'delete'
        ? { tariff: at(plan.after, prior!.effectiveFrom) }
        : { effectiveFrom: iso(from), tariff };
    await this.audit.record(req, {
      action: `tariff_version_${action}`,
      targetType: 'tariff_version',
      targetId: id,
      detail: { before: old, after: next, ...extra },
    });
    return id;
  }

  /** The version as listed now (with the right `inForce`). */
  async fresh(id: string): Promise<TariffVersion> {
    return (await this.list()).versions.find((v) => v.id === id)!;
  }
}

export type TariffPlan = Awaited<ReturnType<TariffVersionsService['plan']>>;
