import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import {
  readSystemSetting,
  SYSTEM_SETTING_KEYS,
  SYSTEM_SETTING_SCHEMAS,
  SystemSettingKey,
  SystemSettingValue,
} from '@qtech-ems/contracts';
import type { AuditAction } from '@qtech-ems/contracts';
import { SystemSettingRepository } from '../app-db/system-setting.repositories';
import { AuditService } from '../auth/audit.service';
import type { AuthedRequest } from '../auth/auth.guard';
import { formatIssues } from '../common/zod';

export const SYSTEM_SETTING_CACHE_MS = 60_000;

/** Who performed a write: the request (preferred) or an explicit actor for non-HTTP callers. */
export type SystemSettingActor = AuthedRequest | { id: string; username: string } | null;

const isRequest = (a: SystemSettingActor): a is AuthedRequest =>
  a !== null && ('headers' in a || 'user' in a);

/**
 * Global system settings (AD-B12). Stored rows hold `{ "v": value }` (the table rejects bare scalars
 * and null); reads validate with the key's schema and fall back to the code default. 60 s per-key cache,
 * invalidated on set (single API process per install).
 */
@Injectable()
export class SystemSettingsService {
  private readonly log = new Logger('SystemSettings');
  private readonly cache = new Map<string, { at: number; value: unknown }>();

  constructor(
    private readonly repo: SystemSettingRepository,
    private readonly audit: AuditService,
  ) {}

  /** Stored value validated by readSystemSetting, else the default (also when the stored value is invalid). */
  async get<K extends SystemSettingKey>(key: K): Promise<SystemSettingValue<K>> {
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < SYSTEM_SETTING_CACHE_MS) {
      return hit.value as SystemSettingValue<K>;
    }
    const row = await this.repo.get(key);
    const stored =
      row && typeof row.value === 'object' && row.value !== null && 'v' in row.value
        ? (row.value as { v: unknown }).v
        : undefined;
    const value = readSystemSetting(key, stored);
    if (stored !== undefined && !SYSTEM_SETTING_SCHEMAS[key].safeParse(stored).success) {
      // key only: the stored row is kept, the default is used
      this.log.warn(`stored value of system setting "${key}" is invalid; using the default`);
    }
    this.cache.set(key, { at: Date.now(), value });
    return value;
  }

  /** Forget the cached value of a key (a writer that stores it without `set`, such as the tariff versions' old save). */
  invalidate(key: SystemSettingKey): void {
    this.cache.delete(key);
  }

  /**
   * Validate every entry, then store them all in ONE transaction (all or none) and invalidate the cache. No audit
   * entry: the caller records one for the save. Throws 400 with the zod path on a bad value or unknown key.
   */
  async setMany(
    entries: ReadonlyArray<{ key: SystemSettingKey; value: unknown }>,
    actor: SystemSettingActor,
  ): Promise<void> {
    const rows: { key: string; value: { v: unknown } }[] = [];
    for (const { key, value } of entries) {
      if (!(SYSTEM_SETTING_KEYS as readonly string[]).includes(key)) {
        throw new BadRequestException(`unknown system setting "${String(key)}"`);
      }
      const parsed = SYSTEM_SETTING_SCHEMAS[key].safeParse(value);
      if (!parsed.success) throw new BadRequestException(`${key}: ${formatIssues(parsed.error)}`);
      rows.push({ key, value: { v: parsed.data } });
    }
    const user = isRequest(actor) ? (actor.user ?? null) : actor;
    try {
      await this.repo.putMany(rows, user?.id ?? null);
    } finally {
      // a failed save may or may not have reached the database: never serve a stale cache entry for these keys
      for (const r of rows) this.cache.delete(r.key);
    }
  }

  /**
   * Validate, store, invalidate the cache and record `auditAction` once. Throws 400 with the zod
   * path on a bad value or unknown key. `auditAction: null` stores without an audit entry: the caller records
   * one for the whole save (SecuritySettingsService writes several keys under one entry).
   */
  async set<K extends SystemSettingKey>(
    key: K,
    value: SystemSettingValue<K>,
    actor: SystemSettingActor,
    auditAction: AuditAction | null,
  ): Promise<SystemSettingValue<K>> {
    if (!(SYSTEM_SETTING_KEYS as readonly string[]).includes(key)) {
      throw new BadRequestException(`unknown system setting "${String(key)}"`);
    }
    const parsed = SYSTEM_SETTING_SCHEMAS[key].safeParse(value);
    if (!parsed.success) {
      throw new BadRequestException(`${key}: ${formatIssues(parsed.error)}`);
    }
    const user = isRequest(actor) ? (actor.user ?? null) : actor;
    await this.repo.put(key, { v: parsed.data }, user?.id ?? null);
    this.cache.delete(key);
    if (auditAction) {
      await this.audit.record(isRequest(actor) ? actor : null, {
        action: auditAction,
        actor: user,
        targetType: 'system_setting',
        targetId: key,
      });
    }
    return parsed.data as SystemSettingValue<K>;
  }
}
