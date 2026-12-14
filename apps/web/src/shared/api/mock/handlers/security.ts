import {
  SECURITY_SETTING_BOUNDS,
  SECURITY_SETTING_KEYS,
  readSystemSetting,
  SYSTEM_SETTING_SCHEMAS,
  type SecuritySettingKey,
  type SecuritySettingValues,
  type SecuritySettingsDto,
} from '@qtech-ems/contracts';
import { json, type MockHandler } from './types';

/** The install's idle limit in the mock (the real API reads SESSION_IDLE_MINUTES; its default is 12 h). */
export const MOCK_IDLE_ENV_MAX_MINUTES = 720;

const STORE_KEY = 'qtech.mock.security';
let memory: Partial<SecuritySettingValues> = {};

/** Saved values live in sessionStorage, so a reload of the tab shows them (as the real API would). */
function load(): Partial<SecuritySettingValues> {
  try {
    const raw = sessionStorage.getItem(STORE_KEY);
    if (raw) return JSON.parse(raw) as Partial<SecuritySettingValues>;
    return {};
  } catch {
    return memory;
  }
}
function store(v: Partial<SecuritySettingValues>): void {
  memory = v;
  try {
    sessionStorage.setItem(STORE_KEY, JSON.stringify(v));
  } catch {
    /* memory only */
  }
}

/** Test helper: back to the code defaults. */
export function resetMockSecurity(): void {
  memory = {};
  try {
    sessionStorage.removeItem(STORE_KEY);
  } catch {
    /* ignore */
  }
}

function dto(): SecuritySettingsDto {
  const saved = load();
  const values = Object.fromEntries(
    SECURITY_SETTING_KEYS.map((k) => [k, readSystemSetting(k, saved[k])]),
  ) as SecuritySettingValues;
  return {
    values,
    bounds: SECURITY_SETTING_BOUNDS,
    sessionIdleEnvMaxMinutes: MOCK_IDLE_ENV_MAX_MINUTES,
  };
}

const bad = (message: string) => json({ statusCode: 400, error: 'Bad Request', message }, 400);

/** Mock GET/PUT /settings/security. Same bounds and 400 texts as the API; the mock does not enforce roles (the UI does). */
export const securityHandler: MockHandler = ({ path, method, body }) => {
  if (path !== '/settings/security') return undefined;
  if (method === 'GET') return json(dto());
  if (method !== 'PUT') return undefined;
  if (typeof body !== 'object' || body === null || Array.isArray(body))
    return bad('body: an object of settings is required');
  const b = body as Record<string, unknown>;
  const unknown = Object.keys(b).filter(
    (k) => !(SECURITY_SETTING_KEYS as readonly string[]).includes(k),
  );
  if (unknown.length)
    return bad(`body: unknown setting ${unknown.map((k) => `"${k}"`).join(', ')}`);
  const keys = Object.keys(b).filter((k) => b[k] !== undefined) as SecuritySettingKey[];
  if (keys.length === 0) return bad('body: at least one setting is required');
  for (const k of keys) {
    const bd = SECURITY_SETTING_BOUNDS[k];
    if (!SYSTEM_SETTING_SCHEMAS[k].safeParse(b[k]).success)
      return bad(
        `${k} must be a whole number between ${bd.min} and ${bd.max}${bd.nullable ? ' (or null)' : ''}`,
      );
  }
  const idle = b.session_idle_minutes;
  if (typeof idle === 'number' && idle > MOCK_IDLE_ENV_MAX_MINUTES)
    return bad(
      `session_idle_minutes must be a whole number between 5 and ${MOCK_IDLE_ENV_MAX_MINUTES} (or null); at most ${MOCK_IDLE_ENV_MAX_MINUTES} (the SESSION_IDLE_MINUTES limit of this install)`,
    );
  store({ ...load(), ...(b as Partial<SecuritySettingValues>) });
  return json(dto());
};

/** The saved report retention (days) of the mock, for the Reports page note (B5.9). */
export function mockReportRetentionDays(): number {
  return readSystemSetting('report_retention_days', load().report_retention_days);
}
