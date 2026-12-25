import { randomUUID } from 'node:crypto';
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
  TariffVersionStartTaken,
  type TariffVersionRecord,
} from '../app-db/tariff-version.repositories';
import { AuditService } from '../auth/audit.service';
import type { AuthedRequest } from '../auth/auth.guard';
import { SystemSettingsService } from '../settings/system-settings.service';

const HOUR_MS = 3_600_000;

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

  /**
   * The old single-tariff save (the caller validated the document): rates of version 1 and the `tariff_doc` setting in
   * one transaction under the version lock, refused (409) once there is more than one version. Audited as
   * `tariff_update` with the old and the new rates.
   */
  async legacySave(tariff: TariffDoc, req: AuthedRequest): Promise<TariffDoc> {
    const by = req.user ?? null;
    const r = await this.repo.legacySave(
      tariff,
      new Date(),
      by?.username ?? null,
      by?.id ?? null,
      randomUUID(),
    );
    // the repository stored `tariff_doc` itself: never serve the cached old value
    this.settings.invalidate('tariff_doc');
    if (r.conflict) {
      throw new ConflictException(
        'The tariff has more than one set of rates, so only an administrator can change it, by adding new rates from a date.',
      );
    }
    await this.audit.record(req, {
      action: 'tariff_update',
      targetType: 'system_setting',
      targetId: 'tariff_doc',
      detail: { before: r.before, after: tariff },
    });
    return tariff;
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
    return { versions: rows.map((r, k) => this.toDto(r, k === inForce)) };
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

  private async record(
    req: AuthedRequest,
    action: 'tariff_version_create' | 'tariff_version_update' | 'tariff_version_delete',
    id: string,
    detail: Record<string, unknown>,
  ) {
    await this.audit.record(req, {
      action,
      targetType: 'tariff_version',
      targetId: id,
      detail,
    });
  }

  /**
   * Add a version. The very first version is "from the beginning" (its start is not used); later ones need a start.
   * A start in the past is accepted (default, owner to confirm): the hours from then on are priced with the new rates.
   */
  async create(body: unknown, req: AuthedRequest): Promise<TariffVersion> {
    await this.need();
    const input = this.parseBody(body);
    const existing = await this.repo.list();
    let from: Date | null = null;
    if (existing.length > 0) {
      if (!input.effectiveFrom) {
        throw new BadRequestException('effectiveFrom: a start date is required for a new version');
      }
      from = parseVersionStart(input.effectiveFrom);
    }
    const now = new Date();
    const by = req.user?.username ?? null;
    const rec: TariffVersionRecord = {
      id: randomUUID(),
      effectiveFrom: from,
      rates: input.tariff,
      createdAt: now,
      createdBy: by,
      updatedAt: now,
      updatedBy: by,
    };
    await this.insertOrConflict(rec);
    await this.record(req, 'tariff_version_create', rec.id, {
      effectiveFrom: from ? toSiteIso(from.getTime()) : null,
      after: input.tariff,
    });
    return this.fresh(rec.id);
  }

  private async insertOrConflict(rec: TariffVersionRecord) {
    try {
      await this.repo.insert(rec);
    } catch (e) {
      if (e instanceof TariffVersionStartTaken) throw new ConflictException(e.message);
      if (e instanceof TariffVersionNoFirst) throw new ConflictException(e.message);
      throw e;
    }
  }

  /** The version as listed now (with the right `inForce`). */
  private async fresh(id: string): Promise<TariffVersion> {
    return (await this.list()).versions.find((v) => v.id === id)!;
  }

  /** Change the rates and/or the start of a version. The first version keeps "from the beginning". Audited with old and new values. */
  async update(id: string, body: unknown, req: AuthedRequest): Promise<TariffVersion> {
    await this.need();
    const input = this.parseBody(body);
    const before = (await this.repo.list()).find((r) => r.id === id);
    if (!before) throw new NotFoundException(`tariff version "${id}" not found`);
    let from: Date | null = null;
    if (before.effectiveFrom === null) {
      if (input.effectiveFrom) {
        throw new BadRequestException(
          'effectiveFrom: the first version always applies from the beginning; its start cannot be changed',
        );
      }
    } else {
      if (!input.effectiveFrom) {
        throw new BadRequestException('effectiveFrom: a start date is required');
      }
      from = parseVersionStart(input.effectiveFrom);
    }
    const now = new Date();
    const by = req.user?.username ?? null;
    try {
      if (!(await this.repo.update(id, from, input.tariff, now, by))) {
        throw new NotFoundException(`tariff version "${id}" not found`);
      }
    } catch (e) {
      if (e instanceof TariffVersionStartTaken) throw new ConflictException(e.message);
      throw e;
    }
    await this.record(req, 'tariff_version_update', id, {
      before: {
        effectiveFrom: before.effectiveFrom ? toSiteIso(before.effectiveFrom.getTime()) : null,
        tariff: before.rates,
      },
      after: {
        effectiveFrom: from ? toSiteIso(from.getTime()) : null,
        tariff: input.tariff,
      },
    });
    return this.fresh(id);
  }

  /** Delete a version. The first version (and so the only one) cannot be deleted. */
  async remove(id: string, req: AuthedRequest): Promise<void> {
    await this.need();
    const before = (await this.repo.list()).find((r) => r.id === id);
    if (!before) throw new NotFoundException(`tariff version "${id}" not found`);
    if (before.effectiveFrom === null) {
      throw new ConflictException('The first tariff version cannot be deleted');
    }
    await this.repo.remove(id);
    await this.record(req, 'tariff_version_delete', id, {
      before: { effectiveFrom: toSiteIso(before.effectiveFrom.getTime()), tariff: before.rates },
    });
  }
}
