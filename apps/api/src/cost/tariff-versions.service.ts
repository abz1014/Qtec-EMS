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
  siteMidnight,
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
  TariffVersionRepository,
  TariffVersionStartTaken,
  type TariffVersionRecord,
} from '../app-db/tariff-version.repositories';
import { AuditService } from '../auth/audit.service';
import type { AuthedRequest } from '../auth/auth.guard';
import { SystemSettingsService } from '../settings/system-settings.service';

const HOUR_MS = 3_600_000;
const SITE_OFFSET = '+05:00';

/**
 * Parse a version start: `YYYY-MM-DD` is site midnight; a date-time without an offset is site time. It must fall on a
 * whole site hour (the cost is computed per hour). Throws 400.
 */
export function parseVersionStart(raw: string): Date {
  const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  let ms: number;
  if (date) {
    ms = siteMidnight(Number(date[1]), Number(date[2]) - 1, Number(date[3]));
    const back = new Date(ms + 5 * HOUR_MS);
    if (back.getUTCMonth() !== Number(date[2]) - 1 || back.getUTCDate() !== Number(date[3])) {
      throw new BadRequestException('effectiveFrom is not a real date');
    }
  } else {
    const hasZone = /(Z|[+-]\d{2}:\d{2})$/.test(raw);
    ms = Date.parse(hasZone ? raw : `${raw}${SITE_OFFSET}`);
  }
  if (!Number.isFinite(ms)) throw new BadRequestException('effectiveFrom is not a valid date');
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

  async count(): Promise<number> {
    return (await this.repo.list()).length;
  }

  /** Legacy save (no audit here, the caller audits `tariff_update`): the rates of version 1, created when none exists. */
  async saveFirst(tariff: TariffDoc, req: AuthedRequest): Promise<void> {
    const rows = await this.repo.list();
    const now = new Date();
    const by = req.user?.username ?? null;
    if (rows.length === 0) {
      await this.insertOrConflict({
        id: randomUUID(),
        effectiveFrom: null,
        rates: tariff,
        createdAt: now,
        createdBy: by,
        updatedAt: now,
        updatedBy: by,
      });
    } else {
      await this.repo.update(rows[0]!.id, null, tariff, now, by);
    }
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
      throw new BadRequestException(
        parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '),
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
    return this.toDto(rec, false);
  }

  private async insertOrConflict(rec: TariffVersionRecord) {
    try {
      await this.repo.insert(rec);
    } catch (e) {
      if (e instanceof TariffVersionStartTaken) throw new ConflictException(e.message);
      throw e;
    }
  }

  /** Change the rates and/or the start of a version. The first version keeps "from the beginning". Audited with old and new values. */
  async update(id: string, body: unknown, req: AuthedRequest): Promise<TariffVersion> {
    await this.need();
    const input = this.parseBody(body);
    const before = (await this.repo.list()).find((r) => r.id === id);
    if (!before) throw new NotFoundException(`tariff version "${id}" not found`);
    let from: Date | null = null;
    if (before.effectiveFrom !== null) {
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
    const fresh = (await this.repo.list()).find((r) => r.id === id)!;
    return this.toDto(fresh, false);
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
