import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import {
  SECURITY_SETTING_BOUNDS,
  SECURITY_SETTING_KEYS,
  SYSTEM_SETTING_SCHEMAS,
  SecuritySettingKey,
  SecuritySettingValues,
  SecuritySettingsDto,
} from '@qtech-ems/contracts';
import type { AuthedRequest } from '../auth/auth.guard';
import { AppConfig, DEFAULT_SESSION_IDLE_MS } from '../config';
import { APP_CONFIG } from '../db/db.service';
import { SystemSettingsService } from './system-settings.service';

export interface SecuritySettingsResult {
  dto: SecuritySettingsDto;
  changes: Record<string, { old: unknown; new: unknown }>;
}

/**
 * Admin-managed security settings (rev3 G6): password policy, lockout, idle timeout, retention and incident
 * grouping, stored as global system settings. Reads go through the 60 s per-key cache of SystemSettingsService;
 * a save invalidates it at once, so a change is live for this API process immediately (one process per install).
 */
@Injectable()
export class SecuritySettingsService {
  constructor(
    private readonly settings: SystemSettingsService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** The idle limit of this install (SESSION_IDLE_MINUTES), in minutes. The setting may not exceed it. */
  get envIdleMaxMinutes(): number {
    return Math.floor((this.config.sessionIdleMs ?? DEFAULT_SESSION_IDLE_MS) / 60_000);
  }

  private async values(): Promise<SecuritySettingValues> {
    const entries = await Promise.all(
      SECURITY_SETTING_KEYS.map(async (k) => [k, await this.settings.get(k)] as const),
    );
    return Object.fromEntries(entries) as SecuritySettingValues;
  }

  async get(): Promise<SecuritySettingsDto> {
    return {
      values: await this.values(),
      bounds: SECURITY_SETTING_BOUNDS,
      sessionIdleEnvMaxMinutes: this.envIdleMaxMinutes,
    };
  }

  /** The 400 text for a value outside its bounds: names the key and the bounds. */
  private boundsMessage(key: SecuritySettingKey, max: number = SECURITY_SETTING_BOUNDS[key].max) {
    const b = SECURITY_SETTING_BOUNDS[key];
    return `${key} must be a whole number between ${b.min} and ${max}${b.nullable ? ' (or null)' : ''}`;
  }

  /**
   * Validates every key first (nothing is stored when one is wrong) and stores the changed ones.
   * Returns the new settings and the old and new value of each key that changed; the controller records ONE
   * `security_settings_update` from them (nothing when the list is empty).
   */
  async update(raw: unknown, req: AuthedRequest): Promise<SecuritySettingsResult> {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new BadRequestException('body: an object of settings is required');
    }
    const body = raw as Partial<Record<SecuritySettingKey, unknown>>;
    const unknown = Object.keys(body).filter(
      (k) => !(SECURITY_SETTING_KEYS as readonly string[]).includes(k),
    );
    if (unknown.length > 0) {
      throw new BadRequestException(
        `body: unknown setting ${unknown.map((k) => `"${k}"`).join(', ')}`,
      );
    }
    const keys = (Object.keys(body) as SecuritySettingKey[]).filter((k) => body[k] !== undefined);
    if (keys.length === 0) throw new BadRequestException('body: at least one setting is required');
    for (const k of keys) {
      if (!SYSTEM_SETTING_SCHEMAS[k].safeParse(body[k]).success) {
        throw new BadRequestException(this.boundsMessage(k));
      }
    }
    const idle = body.session_idle_minutes;
    if (typeof idle === 'number' && idle > this.envIdleMaxMinutes) {
      throw new BadRequestException(
        `${this.boundsMessage('session_idle_minutes', this.envIdleMaxMinutes)}; at most ${this.envIdleMaxMinutes} (the SESSION_IDLE_MINUTES limit of this install)`,
      );
    }
    const old = await this.values();
    const changes: Record<string, { old: unknown; new: unknown }> = {};
    for (const k of keys) {
      if (old[k] !== body[k]) changes[k] = { old: old[k], new: body[k] };
    }
    // one transaction: a failure on any key leaves every key as it was (and the caller writes no audit entry)
    await this.settings.setMany(
      Object.keys(changes).map((k) => ({
        key: k as SecuritySettingKey,
        value: body[k as SecuritySettingKey],
      })),
      req,
    );
    return { dto: await this.get(), changes };
  }
}
