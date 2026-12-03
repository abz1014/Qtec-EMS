import {
  BadGatewayException,
  ConflictException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  type AlarmOutput,
  type AlarmOutputState,
  type AlarmOutputStatus,
  type AlarmOutputsPut,
  type AlarmOutputsResponse,
  type AlarmOutputStatusResponse,
} from '@qtech-ems/contracts';
import {
  AlarmRecord,
  AlarmRepository,
  HierarchyRepository,
  SettingsRepository,
} from '../app-db/app.repositories';
import { AlarmsService } from '../alarms/alarms.service';
import { AppConfig } from '../config';
import { APP_CONFIG } from '../db/db.service';
import { HierarchyService } from '../hierarchy/hierarchy.service';
import { HistoryRepository } from '../history/history.repository';
import { ModbusTarget, writeSingleCoil, writeSingleRegister } from './modbus-write';

export const SETTING_KEY = 'alarm_outputs';
export const DEFAULT_REASSERT_MS = 60_000;
export const TEST_MIN_INTERVAL_MS = 1000;
/** After a failed write, do not retry on every alarm change faster than this. */
const RETRY_MS = 5000;

export type WriteFn = (out: AlarmOutput, on: boolean) => Promise<void>;

/** Real writer: FC05 for a coil, FC06 for a register. Nothing else exists. */
export const modbusWrite: WriteFn = async (out, on) => {
  const target: ModbusTarget = { host: out.host, port: out.port, unitId: out.unitId };
  if (out.kind === 'coil') await writeSingleCoil(target, out.address, on);
  else await writeSingleRegister(target, out.address, on ? out.onValue : out.offValue);
};

const normHost = (h: string): string => {
  const x = h
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  return x === 'localhost' || x === '::1' ? '127.0.0.1' : x;
};

interface Endpoint {
  host: string;
  port: number;
  unit?: number;
}

/** Reads `host:port` (optionally `tcp://` prefixed or `/unit` suffixed) out of free text; null if absent. */
export function parseEndpoint(text: string): Endpoint | null {
  const m = /^(?:[a-z]+:\/\/)?([^\s/:]+|\[[0-9a-f:.]+\]):(\d{1,5})(?:\/(\d{1,3}))?$/i.exec(
    text.trim(),
  );
  if (!m) return null;
  return { host: normHost(m[1]!), port: Number(m[2]), unit: m[3] ? Number(m[3]) : undefined };
}

interface Runtime {
  lastWritten: boolean | null;
  lastWriteAt: number | null;
  lastAttemptAt: number;
  lastError: string | null;
}

interface SiteOutputs {
  siteId: string;
  outputs: AlarmOutput[];
}

/**
 * Drives alarm outputs (EMS-DOC-001 owner-approved write exception). Disabled unless the API runs
 * with ALARM_OUTPUTS=on. Writes happen only on a change of the computed state and every 60 s as a
 * re-assert; failures are recorded in the status and never reach alarm evaluation.
 */
@Injectable()
export class AlarmOutputService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('AlarmOutputs');
  private readonly runtime = new Map<string, Runtime>();
  private readonly lastTest = new Map<string, number>();
  private timer: NodeJS.Timeout | undefined;
  private unsubscribe: (() => void) | undefined;
  private running = false;
  private rerun = false;
  /** Replaceable in tests. */
  writer: WriteFn = modbusWrite;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly settings: SettingsRepository,
    private readonly alarmRepo: AlarmRepository,
    private readonly hierarchyRepo: HierarchyRepository,
    private readonly hierarchy: HierarchyService,
    private readonly history: HistoryRepository,
    private readonly alarms: AlarmsService,
  ) {}

  get featureEnabled(): boolean {
    return this.config.alarmOutputs === 'on';
  }

  onModuleInit(): void {
    if (!this.featureEnabled) return;
    this.log.warn(
      'ALARM_OUTPUTS=on: the API may write Modbus coils/registers to configured outputs',
    );
    this.unsubscribe = this.alarms.onChange(() => void this.reconcile());
    const ms = this.config.alarmOutputReassertMs ?? DEFAULT_REASSERT_MS;
    if (ms > 0) {
      this.timer = setInterval(() => void this.reconcile(true), ms);
      this.timer.unref();
    }
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
    this.unsubscribe?.();
  }

  // ---- configuration -----------------------------------------------------------------------

  private async load(siteId: string): Promise<AlarmOutput[]> {
    const rec = await this.settings.get(siteId, SETTING_KEY);
    const v = (rec?.value as { v?: unknown } | undefined)?.v;
    return Array.isArray(v) ? (v as AlarmOutput[]) : [];
  }

  async list(siteId: string | undefined): Promise<AlarmOutputsResponse> {
    const site = await this.hierarchy.resolveSite(siteId);
    return { featureEnabled: this.featureEnabled, outputs: await this.load(site) };
  }

  /** Why an output may not be used, or null. Compares against meter connections and the deny list. */
  async conflict(o: Pick<AlarmOutput, 'host' | 'port' | 'unitId'>): Promise<string | null> {
    const host = normHost(o.host);
    const hit = (e: Endpoint | null): boolean =>
      e !== null &&
      e.host === host &&
      e.port === o.port &&
      (e.unit === undefined || e.unit === o.unitId);
    for (const d of await this.history.listDevices()) {
      const e = parseEndpoint(d.connection);
      if (e && hit({ ...e, unit: e.unit ?? d.unit_id }))
        return `${o.host}:${o.port} unit ${o.unitId} is the connection of meter "${d.id}"; alarm outputs never write to meters`;
    }
    for (const entry of this.config.alarmOutputDeny ?? []) {
      if (hit(parseEndpoint(entry)))
        return `${o.host}:${o.port} unit ${o.unitId} is on the ALARM_OUTPUT_DENY list`;
    }
    return null;
  }

  async replace(siteId: string | undefined, body: AlarmOutputsPut): Promise<AlarmOutputsResponse> {
    const site = await this.hierarchy.resolveSite(siteId);
    const issues: string[] = [];
    for (const o of body.outputs) {
      const c = await this.conflict(o);
      if (c) issues.push(`output "${o.id}": ${c}`);
    }
    if (issues.length > 0) throw new UnprocessableEntityException(issues.join('; '));
    await this.settings.put(site, SETTING_KEY, { v: body.outputs });
    const keep = new Set(body.outputs.map((o) => `${site}|${o.id}`));
    for (const k of [...this.runtime.keys()])
      if (k.startsWith(`${site}|`) && !keep.has(k)) this.runtime.delete(k);
    void this.reconcile();
    return { featureEnabled: this.featureEnabled, outputs: body.outputs };
  }

  // ---- status ------------------------------------------------------------------------------

  private statusOf(id: string, rt: Runtime | undefined): AlarmOutputStatus {
    const state: AlarmOutputState =
      rt?.lastError || rt?.lastWritten == null ? 'unknown' : rt.lastWritten ? 'on' : 'off';
    return {
      id,
      state,
      lastWriteAt: rt?.lastWriteAt ? new Date(rt.lastWriteAt).toISOString() : null,
      lastError: rt?.lastError ?? null,
    };
  }

  async status(siteId: string | undefined): Promise<AlarmOutputStatusResponse> {
    const site = await this.hierarchy.resolveSite(siteId);
    const outputs = await this.load(site);
    return {
      featureEnabled: this.featureEnabled,
      statuses: outputs.map((o) => this.statusOf(o.id, this.runtime.get(`${site}|${o.id}`))),
    };
  }

  // ---- manual test -------------------------------------------------------------------------

  async test(
    siteId: string | undefined,
    id: string,
    state: 'on' | 'off',
    now = Date.now(),
  ): Promise<AlarmOutputStatus> {
    if (!this.featureEnabled)
      throw new ConflictException(
        'Alarm outputs are disabled. Start the API with ALARM_OUTPUTS=on to allow writes.',
      );
    const site = await this.hierarchy.resolveSite(siteId);
    const out = (await this.load(site)).find((o) => o.id === id);
    if (!out) throw new NotFoundException(`alarm output "${id}" not found`);
    const key = `${site}|${id}`;
    const prev = this.lastTest.get(key);
    if (prev !== undefined && now - prev < TEST_MIN_INTERVAL_MS)
      throw new HttpException(
        'Test is limited to one call per second per output',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    this.lastTest.set(key, now);
    const c = await this.conflict(out);
    if (c) throw new UnprocessableEntityException(c);
    const err = await this.write(key, out, state === 'on', now);
    if (err) throw new BadGatewayException(`write failed: ${err}`);
    return this.statusOf(id, this.runtime.get(key));
  }

  // ---- evaluation --------------------------------------------------------------------------

  /** Writes one value and records the outcome. Returns the error message, or null on success. */
  private async write(
    key: string,
    out: AlarmOutput,
    on: boolean,
    now: number,
  ): Promise<string | null> {
    const rt = this.runtime.get(key) ?? {
      lastWritten: null,
      lastWriteAt: null,
      lastAttemptAt: 0,
      lastError: null,
    };
    this.runtime.set(key, rt);
    rt.lastAttemptAt = now;
    try {
      await this.writer(out, on);
      rt.lastWritten = on;
      rt.lastWriteAt = now;
      rt.lastError = null;
      return null;
    } catch (e) {
      rt.lastError = (e as Error).message;
      rt.lastWritten = null;
      this.log.warn(`write to output "${out.id}" failed: ${rt.lastError}`);
      return rt.lastError;
    }
  }

  private async desiredState(siteId: string, out: AlarmOutput): Promise<boolean> {
    const rows: AlarmRecord[] = await this.alarmRepo.listActive(siteId);
    if (out.mode === 'until_ack')
      rows.push(
        ...(await this.alarmRepo.page({ siteId, state: 'cleared', acknowledged: false }, 200)),
      );
    let pathOf: ((deviceId: string) => boolean) | undefined;
    if (out.trigger.nodeId) {
      const { nodes } = await this.hierarchyRepo.getCurrent(siteId);
      const node = nodes.find((n) => n.id === out.trigger.nodeId);
      if (!node) return false;
      const under = new Set(
        nodes.filter((n) => n.deviceId && n.path.startsWith(node.path)).map((n) => n.deviceId),
      );
      pathOf = (d) => (d === '' ? node.kind === 'site' : under.has(d));
    }
    return rows.some(
      (a) =>
        out.trigger.priorities.includes(a.priority) &&
        (!out.trigger.kinds?.length || out.trigger.kinds.includes(a.kind)) &&
        (!pathOf || pathOf(a.deviceId)) &&
        (a.state === 'active' || a.acknowledgedAt === null),
    );
  }

  /**
   * Computes the desired state of every enabled output and writes the ones that changed (all of
   * them when `reassert`). Never throws.
   */
  async reconcile(reassert = false): Promise<void> {
    if (!this.featureEnabled) return;
    if (this.running) {
      this.rerun = true;
      return;
    }
    this.running = true;
    try {
      do {
        this.rerun = false;
        await this.reconcileOnce(reassert);
      } while (this.rerun);
    } catch (e) {
      this.log.warn(`alarm output evaluation failed: ${(e as Error).message}`);
    } finally {
      this.running = false;
    }
  }

  private async reconcileOnce(reassert: boolean): Promise<void> {
    const now = Date.now();
    const sites: SiteOutputs[] = [];
    for (const siteId of await this.hierarchyRepo.listSiteIds())
      sites.push({ siteId, outputs: await this.load(siteId) });
    for (const { siteId, outputs } of sites) {
      for (const out of outputs) {
        if (!out.enabled) continue;
        const key = `${siteId}|${out.id}`;
        try {
          const want = await this.desiredState(siteId, out);
          const rt = this.runtime.get(key);
          const changed = rt?.lastWritten !== want;
          if (!changed && !reassert) continue;
          if (rt?.lastError && !reassert && now - rt.lastAttemptAt < RETRY_MS) continue;
          const c = await this.conflict(out);
          if (c) {
            const r = this.runtime.get(key) ?? {
              lastWritten: null,
              lastWriteAt: null,
              lastAttemptAt: now,
              lastError: null,
            };
            r.lastError = c;
            r.lastWritten = null;
            this.runtime.set(key, r);
            continue;
          }
          await this.write(key, out, want, now);
        } catch (e) {
          this.log.warn(`output "${out.id}" evaluation failed: ${(e as Error).message}`);
        }
      }
    }
  }
}
