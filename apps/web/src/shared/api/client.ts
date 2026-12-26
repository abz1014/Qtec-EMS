import type {
  AlarmDto,
  AlarmHistoryPage,
  AlarmRule,
  AlarmRuleCreate,
  AlarmRulePatch,
  AlarmRuleV2Dto,
  AlarmRulePreviewDto,
  AlarmRulesV2Response,
  AlarmRuleUpdate,
  AlarmRulesResponse,
  AlarmCountsDto,
  AlarmsActiveResponse,
  CreateLibraryItemRequest,
  DeviceSettings,
  DeviceSettingsUpdate,
  HierarchyDoc,
  HierarchyResponse,
  LibraryItem,
  LibraryKind,
  LibraryListResponse,
  RenameLibraryItemRequest,
  EnergyBalance,
  DemandResult,
  AverageBasis,
  AverageUnit,
  NodeEnergy,
  HierarchyRevisionDetail,
  HierarchyRevisionSummary,
  ProductionCalendarResponse,
  SiteSettings,
  SiteSettingsUpdate,
} from '@qtech-ems/contracts';
import type {
  ChangePasswordRequest,
  CreateUserRequest,
  LoginRequest,
  MeResponse,
  SessionInfo,
  SetPasswordRequest,
  UpdateUserRequest,
  UserDto,
} from '@qtech-ems/contracts';
import type {
  Device,
  DeviceTag,
  DeviceLatest,
  Energy,
  EnergyGrain,
  EventsPage,
  Health,
  Overview,
  SiteSummary,
  Trend,
  ApiErrorBody,
} from './types';
import { BACKGROUND_HEADER, isBackgroundRequest } from './background';

/** '' in production (API serves the web app on the same origin); Vite proxies /api in development. */
export const API_BASE = '';
export const API_PREFIX = '/api/v1';

/** GET /api/v1/data-health. pct is null when there is nothing to measure. */
export interface DataHealth {
  pct: number | null;
  goodSlots: number;
  expectedSlots: number;
  devices: {
    id: string;
    pct: number | null;
    lastGood: string | null;
    collecting?: boolean;
    noData?: { since: string; cause: string; message: string; overLookback?: boolean };
  }[];
  /** True when pct is null only because under 10 minutes of history exist (new install): show "Collecting data". */
  collecting?: boolean;
  /**
   * Set when pct is null because nothing has been received for over 15 minutes: since when (ISO), the cause and the
   * cause in words ("Collector not connected (PC/network)" or "Collector running, no meter replies (...)").
   */
  noData?: {
    since: string;
    cause: 'collector_not_connected' | 'no_meter_replies';
    message: string;
  };
  /** Why pct is null (nodeId queries). */
  reason?: string;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: ApiErrorBody | null,
    message: string,
    /** Seconds from a `Retry-After` header, when the server sent one. */
    readonly retryAfterS?: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/**
 * A write tried while the browser had no network, and no answer came. It is still sent: the API may be on this PC.
 */
export class NoNetworkError extends TypeError {
  constructor() {
    super('No network connection. Nothing was sent. Try again when the connection is back.');
    this.name = 'NoNetworkError';
  }
}

const failedWrites = new WeakSet<object>();

/** True for the error of a request that changes something. Its words differ from those of a failed read. */
export const isFailedWrite = (e: unknown): boolean =>
  typeof e === 'object' && e !== null && failedWrites.has(e);

type Query = Record<
  string,
  string | number | boolean | readonly (string | number)[] | undefined | null
>;

export function buildUrl(path: string, query?: Query, base = API_BASE): string {
  const params = new URLSearchParams();
  for (const [k, val] of Object.entries(query ?? {})) {
    if (val === undefined || val === null) continue;
    if (Array.isArray(val)) for (const item of val) params.append(k, String(item));
    else params.append(k, String(val));
  }
  const qs = params.toString();
  return `${base}${API_PREFIX}${path}${qs ? `?${qs}` : ''}`;
}

/** Called on every 401 response, before the ApiError is thrown. No-op until auth lands. */
let unauthorizedHandler: (err: ApiError) => void = () => {};
export function onUnauthorized(handler: (err: ApiError) => void): void {
  unauthorizedHandler = handler;
}

/** For callers that use fetch directly (blob downloads): same 401 handling as `request`. */
export function notifyUnauthorized(err: ApiError): void {
  unauthorizedHandler(err);
}

export async function request<T>(path: string, query?: Query, init?: RequestInit): Promise<T> {
  const method = (init?.method ?? 'GET').toUpperCase();
  // a preview is a POST that changes nothing
  if (method === 'GET' || path.endsWith('/preview')) return exchange<T>(method, path, query, init);
  // asked before sending: a network that goes later leaves the answer unknown
  // on the server PC itself the API is reached without a network, so there the write may well have arrived
  const offline =
    navigator.onLine === false && !['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  try {
    return await exchange<T>(method, path, query, init);
  } catch (e) {
    if (offline && !(e instanceof ApiError)) throw new NoNetworkError();
    if (typeof e === 'object' && e !== null) failedWrites.add(e);
    throw e;
  }
}

async function exchange<T>(
  method: string,
  path: string,
  query?: Query,
  init?: RequestInit,
): Promise<T> {
  const background = method === 'GET' && isBackgroundRequest();
  const res = await fetch(buildUrl(path, query), {
    ...init,
    credentials: 'same-origin',
    headers: {
      Accept: 'application/json',
      ...(method === 'GET' ? {} : { 'X-EMS-CSRF': '1' }),
      ...(background ? { [BACKGROUND_HEADER]: '1' } : {}),
      ...init?.headers,
    },
  });
  if (!res.ok) {
    let body: ApiErrorBody | null = null;
    try {
      body = (await res.json()) as ApiErrorBody;
    } catch {
      /* non-JSON error body */
    }
    const ra = Number(res.headers.get('Retry-After'));
    const err = new ApiError(
      res.status,
      body,
      body?.message ?? `HTTP ${res.status}`,
      Number.isFinite(ra) && ra > 0 ? ra : undefined,
    );
    if (res.status === 401) unauthorizedHandler(err);
    throw err;
  }
  // 204 (logout, revoke, password) has no body.
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

/** JSON body helper for non-GET calls. */
const send = (method: 'POST' | 'PATCH' | 'DELETE', body?: unknown): RequestInit => ({
  method,
  ...(body === undefined
    ? {}
    : { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }),
});

const enc = encodeURIComponent;

/** All endpoints in one place. Pages never call fetch directly. */
export const api = {
  health: (signal?: AbortSignal) => request<Health>('/health', undefined, { signal }),
  overview: (signal?: AbortSignal) => request<Overview>('/overview', undefined, { signal }),
  sites: (signal?: AbortSignal) => request<SiteSummary[]>('/sites', undefined, { signal }),
  dataHealth: (
    q: { from: string; to: string; siteId?: string; nodeId?: string },
    signal?: AbortSignal,
  ) => request<DataHealth>('/data-health', q, { signal }),
  devices: (signal?: AbortSignal) => request<Device[]>('/devices', undefined, { signal }),
  device: (id: string, signal?: AbortSignal) =>
    request<Device>(`/devices/${enc(id)}`, undefined, { signal }),
  deviceLatest: (id: string, signal?: AbortSignal) =>
    request<DeviceLatest>(`/devices/${enc(id)}/latest`, undefined, { signal }),
  deviceTags: (id: string, signal?: AbortSignal) =>
    request<DeviceTag[]>(`/devices/${enc(id)}/tags`, undefined, { signal }),
  trend: (
    id: string,
    key: string,
    q: { from: string; to: string; maxPoints?: number },
    signal?: AbortSignal,
  ) => request<Trend>(`/devices/${enc(id)}/tags/${enc(key)}/trend`, q, { signal }),
  energy: (
    q: { deviceId: string[]; tagKey: string[]; from: string; to: string; grain: EnergyGrain },
    signal?: AbortSignal,
  ) => request<Energy>('/energy', q, { signal }),
  /** The single energy source: per hierarchy node and per device. With deviceId it is device-only. */
  nodeEnergy: (
    q: {
      siteId?: string;
      deviceId?: string[];
      tagKey: string;
      from: string;
      to: string;
      grain: EnergyGrain;
      /** With grain=day: buckets are production days of the site, summed from their hours. */
      dayCut?: 'production';
    },
    signal?: AbortSignal,
  ) => request<NodeEnergy>('/energy/nodes', q, { signal }),
  /** The time with data an Energy Usage average divides by (B-1), counted on the server. */
  energyAverage: (
    q: {
      siteId?: string;
      deviceId: string[];
      tagKey: string;
      from: string;
      to: string;
      unit: AverageUnit;
      now?: string;
    },
    signal?: AbortSignal,
  ) => request<AverageBasis>('/energy/average', q, { signal }),
  // Auth (A9). Non-GET calls get X-EMS-CSRF from request().
  me: (signal?: AbortSignal) => request<MeResponse>('/auth/me', undefined, { signal }),
  login: (body: LoginRequest) => request<MeResponse>('/auth/login', undefined, send('POST', body)),
  logout: (signal?: AbortSignal) =>
    request<void>('/auth/logout', undefined, { ...send('POST'), signal }),
  sessions: () => request<SessionInfo[]>('/auth/sessions'),
  revokeSession: (id: string) =>
    request<void>(`/auth/sessions/${enc(id)}`, undefined, send('DELETE')),
  changePassword: (body: ChangePasswordRequest) =>
    request<void>('/auth/password', undefined, send('POST', body)),
  users: () => request<UserDto[]>('/users'),
  createUser: (body: CreateUserRequest) =>
    request<UserDto>('/users', undefined, send('POST', body)),
  updateUser: (id: string, body: UpdateUserRequest) =>
    request<UserDto>(`/users/${enc(id)}`, undefined, send('PATCH', body)),
  setUserPassword: (id: string, body: SetPasswordRequest) =>
    request<void>(`/users/${enc(id)}/password`, undefined, send('POST', body)),
  revokeUserSessions: (id: string) =>
    request<{ revoked: number }>(`/users/${enc(id)}/sessions`, undefined, send('DELETE')),
  hierarchy: (siteId?: string, signal?: AbortSignal) =>
    request<HierarchyResponse>('/hierarchy', { siteId }, { signal }),
  /** `revision` goes in If-Match: 0 for a site that was never saved. */
  putHierarchy: (doc: HierarchyDoc, revision: number) =>
    request<HierarchyResponse>('/hierarchy', undefined, {
      method: 'PUT',
      body: JSON.stringify(doc),
      headers: { 'Content-Type': 'application/json', 'If-Match': String(revision) },
    }),
  library: (q: { kind?: LibraryKind; siteId?: string }, signal?: AbortSignal) =>
    request<LibraryListResponse>('/library', q, { signal }),
  libraryItem: (id: string, signal?: AbortSignal) =>
    request<LibraryItem>(`/library/items/${enc(id)}`, undefined, { signal }),
  createLibraryItem: (body: CreateLibraryItemRequest) =>
    request<LibraryItem>('/library/items', undefined, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json' },
    }),
  /** `revision` goes in If-Match; a stale one is a 409 with details.currentRevision. */
  updateLibraryItem: (id: string, doc: unknown, revision: number) =>
    request<LibraryItem>(`/library/items/${enc(id)}`, undefined, {
      method: 'PUT',
      body: JSON.stringify({ doc }),
      headers: { 'Content-Type': 'application/json', 'If-Match': String(revision) },
    }),
  renameLibraryItem: (id: string, change: RenameLibraryItemRequest, revision: number) =>
    request<LibraryItem>(`/library/items/${enc(id)}`, undefined, {
      method: 'PATCH',
      body: JSON.stringify(change),
      headers: { 'Content-Type': 'application/json', 'If-Match': String(revision) },
    }),
  deleteLibraryItem: (id: string, revision?: number) =>
    request<void>(`/library/items/${enc(id)}`, undefined, {
      method: 'DELETE',
      headers: revision === undefined ? {} : { 'If-Match': String(revision) },
    }),
  hierarchyRevisions: (siteId?: string, limit = 50, signal?: AbortSignal) =>
    request<HierarchyRevisionSummary[]>('/hierarchy/revisions', { siteId, limit }, { signal }),
  hierarchyRevision: (revision: number, siteId?: string, signal?: AbortSignal) =>
    request<HierarchyRevisionDetail>(`/hierarchy/revisions/${revision}`, { siteId }, { signal }),
  putSiteSettings: (siteId: string, body: SiteSettingsUpdate) =>
    request<SiteSettings>(`/settings/site/${enc(siteId)}`, undefined, {
      method: 'PUT',
      body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json' },
    }),
  /** The meter's last good reading, suggested as its retirement date (admin). */
  getDeviceRetirement: (deviceId: string, signal?: AbortSignal) =>
    request<{ deviceId: string; lastGoodAt: string | null }>(
      `/devices/${enc(deviceId)}/retirement`,
      undefined,
      { signal },
    ),
  /** Set (ISO instant) or clear (null) the retirement date of a retired meter (C-4, OD-05; admin). */
  putDeviceRetirement: (deviceId: string, retiredAt: string | null) =>
    request<{ deviceId: string; retiredAt: string | null }>(
      `/devices/${enc(deviceId)}/retirement`,
      undefined,
      {
        method: 'PUT',
        body: JSON.stringify({ retiredAt }),
        headers: { 'Content-Type': 'application/json' },
      },
    ),
  /** Per-device settings (nameplate values and wiring). */
  deviceSettings: (deviceId: string, signal?: AbortSignal) =>
    request<DeviceSettings>(`/devices/${enc(deviceId)}/settings`, undefined, { signal }),
  /** Change one or more device settings (engineer); omitted keys stay, null clears. */
  putDeviceSettings: (deviceId: string, body: DeviceSettingsUpdate) =>
    request<DeviceSettings>(`/devices/${enc(deviceId)}/settings`, undefined, {
      method: 'PUT',
      body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json' },
    }),
  /** Incomer vs the sum of the children of a hierarchy node, on a counter tag such as e_act_del. */
  energyBalance: (
    nodeId: string,
    q: { siteId?: string; tagKey: string; from: string; to: string; grain: EnergyGrain },
    signal?: AbortSignal,
  ) => request<EnergyBalance>(`/nodes/${enc(nodeId)}/energy-balance`, q, { signal }),
  /** The one demand figure (F-2): site by default, or a node or one meter. */
  demand: (
    q: {
      siteId?: string;
      nodeId?: string;
      deviceId?: string;
      from: string;
      to: string;
      by?: 'hour' | 'day' | 'month';
      /** Comma-separated instants; each neighbouring pair is one bucket. */
      cuts?: string;
      series?: 'true';
    },
    signal?: AbortSignal,
  ) => request<DemandResult>('/demand', q, { signal }),
  siteSettings: (siteId: string, signal?: AbortSignal) =>
    request<SiteSettings>(`/settings/site/${enc(siteId)}`, undefined, { signal }),
  productionCalendar: (siteId: string, signal?: AbortSignal) =>
    request<ProductionCalendarResponse>(
      `/settings/site/${enc(siteId)}/production-calendar`,
      undefined,
      { signal },
    ),
  alarmsActive: (siteId?: string, signal?: AbortSignal) =>
    request<AlarmsActiveResponse>('/alarms/active', { siteId }, { signal }),
  /** Server-side AD-B3 counts (active or returned-to-normal unacknowledged; shelved and suppressed excluded). */
  alarmCounts: (siteId?: string, signal?: AbortSignal) =>
    request<AlarmCountsDto>('/alarms/counts', { siteId }, { signal }),
  alarmHistory: (
    q: {
      siteId?: string;
      state?: string;
      priority?: string;
      kind?: string;
      deviceId?: string;
      acknowledged?: boolean;
      from?: string;
      to?: string;
      limit?: number;
      cursor?: string;
    },
    signal?: AbortSignal,
  ) => request<AlarmHistoryPage>('/alarms/history', q, { signal }),
  ackAlarm: (id: string, note?: string) =>
    request<AlarmDto>(`/alarms/${enc(id)}/ack`, undefined, send('POST', note ? { note } : {})),
  alarmRules: (siteId?: string, signal?: AbortSignal) =>
    request<AlarmRulesResponse>('/alarms/rules', { siteId }, { signal }),
  createAlarmRule: (body: AlarmRuleCreate) =>
    request<AlarmRule>('/alarms/rules', undefined, send('POST', body)),
  /** `revision` goes in If-Match, so a rule someone else changed is not overwritten blindly. */
  updateAlarmRule: (id: string, body: AlarmRuleUpdate, revision: number) =>
    request<AlarmRule>(`/alarms/rules/${enc(id)}`, undefined, {
      method: 'PUT',
      body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', 'If-Match': String(revision) },
    }),
  /** The v2 list: rule documents (demand rules with `doc.source`) and built-in rules, with `unresolvedReason`. */
  alarmRulesAll: (siteId?: string, signal?: AbortSignal) =>
    request<AlarmRulesV2Response>('/alarms/rules', { siteId, include: 'all' }, { signal }),
  /** A rule document (`type: 'demand_mdi'` and `source` for a demand rule). 400 names a bad pinned meter. */
  createAlarmRuleDoc: (doc: unknown) =>
    request<AlarmRuleV2Dto>('/alarms/rules', undefined, send('POST', doc)),
  /** Dry run of a rule document over the last 7 days (engineer). 422 for a rule type that cannot be previewed. */
  previewAlarmRule: (doc: unknown, signal?: AbortSignal) =>
    request<AlarmRulePreviewDto>('/alarms/rules/preview', undefined, {
      ...send('POST', doc),
      signal,
    }),
  /** Replaces the document of a document rule; `revision` goes in If-Match. */
  replaceAlarmRuleDoc: (id: string, doc: unknown, revision: number) =>
    request<AlarmRuleV2Dto>(`/alarms/rules/${enc(id)}`, undefined, {
      method: 'PUT',
      body: JSON.stringify(doc),
      headers: { 'Content-Type': 'application/json', 'If-Match': String(revision) },
    }),
  /** `enabled`, `priority` and (demand rules) `source` of any rule. */
  patchAlarmRule: (id: string, body: AlarmRulePatch, revision: number) =>
    request<AlarmRuleV2Dto>(`/alarms/rules/${enc(id)}`, undefined, {
      method: 'PATCH',
      body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', 'If-Match': String(revision) },
    }),
  /** `revision` (when known) goes in If-Match, so a rule someone else changed is not deleted blindly. */
  deleteAlarmRule: (id: string, revision?: number) =>
    request<{ ok: boolean }>(`/alarms/rules/${enc(id)}`, undefined, {
      ...send('DELETE'),
      ...(revision === undefined ? {} : { headers: { 'If-Match': String(revision) } }),
    }),
  events: (
    q: {
      deviceId?: string;
      kind?: string;
      from?: string;
      to?: string;
      limit?: number;
      cursor?: string;
    },
    signal?: AbortSignal,
  ) => request<EventsPage>('/events', q, { signal }),
};

export const LIVE_URL = `${API_BASE}${API_PREFIX}/live`;
