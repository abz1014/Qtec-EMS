import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  BillDateSchema,
  billingPeriodAt,
  billingSettingsOf,
  calendarDateProblem,
  ConnectionCreateSchema,
  ConnectionIncomersSchema,
  connectionIncomerDeviceIds,
  ConnectionUpdateSchema,
  SanctionedLoadCreateSchema,
  SanctionedLoadUpdateSchema,
  sanctionedLoadOn,
  siteIncomers,
  SITE_TIMEZONE,
  unassignedIncomerDeviceIds,
  zonedParts,
  type BillingIncomer,
  type SanctionedLoad,
  type UtilityBillingResponse,
  type UtilityConnection,
} from '@qtech-ems/contracts';
import {
  BillingRepository,
  type BillingTx,
  type ConnectionRow,
} from '../app-db/billing.repositories';
import { HierarchyRepository } from '../app-db/app.repositories';
import type { AuditInput } from '../auth/audit.service';
import { HistoryRepository } from '../history/history.repository';

/** What a write returns: the audit entry (old and new values) the controller records, and the new state. */
export interface Change {
  audit: AuditInput;
  result: UtilityBillingResponse;
}

/** The part of a contracts schema used here. */
interface Schema<T> {
  safeParse(
    body: unknown,
  ):
    | { success: true; data: T }
    | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } };
}

function parse<T>(schema: Schema<T>, body: unknown): T {
  const p = schema.safeParse(body);
  if (!p.success) {
    throw new BadRequestException(
      p.error.issues
        .map((i) => `${i.path.map(String).join('.') || 'body'}: ${i.message}`)
        .join('; '),
    );
  }
  return p.data;
}

const pad = (n: number) => String(n).padStart(2, '0');
const siteDate = (ms: number, tz: string) => {
  const p = zonedParts(ms, tz);
  return `${p.y}-${pad(p.m)}-${pad(p.d)}`;
};

/** The stored values of a connection, as the audit log keeps them. */
const snapshot = (c: ConnectionRow) => ({
  name: c.name,
  billingDay: c.billingDay,
  deviceIds: c.deviceIds,
  billDates: c.billDates,
  sanctionedLoads: c.sanctionedLoads.map(({ startDate, kw }) => ({ startDate, kw })),
});

/**
 * The utility connections of a site (F-4): incomers, billing day, sanctioned load and bill dates. It stores and
 * reports; it calculates no cost and no demand.
 */
@Injectable()
export class BillingService {
  constructor(
    private readonly repo: BillingRepository,
    private readonly hierarchy: HierarchyRepository,
    private readonly history: HistoryRepository,
  ) {}

  private async zoneOf(siteId: string): Promise<string> {
    const site = (await this.hierarchy.listSites()).find((s) => s.id === siteId);
    if (!site) throw new NotFoundException(`site "${siteId}" not found`);
    const tz = site.timezone || SITE_TIMEZONE;
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: tz });
      return tz;
    } catch {
      return SITE_TIMEZONE;
    }
  }

  private async incomersOf(siteId: string) {
    const [tree, supplies, devices] = await Promise.all([
      this.hierarchy.getCurrent(siteId),
      this.repo.supplyTypes(siteId),
      this.history.listDevices(),
    ]);
    const retired = devices
      .filter((d) => !d.enabled)
      .map((d) => ({
        deviceId: d.id,
        retiredAt: d.retired_at ? new Date(d.retired_at).toISOString() : null,
      }));
    return {
      found: siteIncomers(tree.nodes, supplies, retired),
      retired: new Map(retired.map((r) => [r.deviceId, r.retiredAt])),
    };
  }

  async get(siteId: string, at: number = Date.now()): Promise<UtilityBillingResponse> {
    const timeZone = await this.zoneOf(siteId);
    const rows = await this.repo.list(siteId);
    const { found, retired } = await this.incomersOf(siteId);
    const utility = found.filter((i) => i.supplyType === 'utility').map((i) => i.deviceId);
    const shape = rows.map((c) => ({ id: c.id, assignedDeviceIds: c.deviceIds }));
    const today = siteDate(at, timeZone);

    const connections: UtilityConnection[] = rows.map((c) => ({
      id: c.id,
      name: c.name,
      billingDay: c.billingDay,
      revision: c.revision,
      assignedDeviceIds: c.deviceIds,
      incomerDeviceIds: connectionIncomerDeviceIds(utility, shape, c.id),
      billDates: c.billDates,
      sanctionedLoads: c.sanctionedLoads,
      sanctionedLoadKw: sanctionedLoadOn(c.sanctionedLoads, today)?.kw ?? null,
      currentBill: billingPeriodAt(billingSettingsOf(c), timeZone, at),
    }));

    const feeds = new Map(connections.flatMap((c) => c.incomerDeviceIds.map((d) => [d, c.id])));
    const warnings: string[] = [];
    const incomers: BillingIncomer[] = found.map((i) => ({
      ...i,
      assignable: i.supplyType === 'utility',
      connectionId: feeds.get(i.deviceId) ?? null,
    }));
    for (const c of rows) {
      for (const d of c.deviceIds) {
        const i = found.find((x) => x.deviceId === d);
        if (i && i.supplyType === 'utility') continue;
        warnings.push(
          i
            ? `Meter "${d}" is assigned to "${c.name}" but is on a ${i.supplyType} supply: not counted`
            : `Meter "${d}" is assigned to "${c.name}" but is not a counted incomer of this site`,
        );
        if (!i) {
          incomers.push({
            deviceId: d,
            supplyType: 'utility',
            assignable: false,
            retiredAt: retired.get(d) ?? null,
            connectionId: null,
          });
        }
      }
    }
    const unassignedDeviceIds = unassignedIncomerDeviceIds(utility, shape);
    for (const d of unassignedDeviceIds) {
      warnings.push(`Utility incomer "${d}" is not assigned to a bill: it is in no bill`);
    }
    return { siteId, timeZone, connections, incomers, unassignedDeviceIds, warnings };
  }

  private connection(rows: ConnectionRow[], id: string): ConnectionRow {
    const c = rows.find((r) => r.id === id);
    if (!c) throw new NotFoundException(`utility connection "${id}" not found`);
    return c;
  }

  private current(c: ConnectionRow, revision: number) {
    if (c.revision !== revision) {
      throw new ConflictException(
        'Somebody else has changed this utility connection. Reload and try again.',
      );
    }
  }

  private freeName(rows: ConnectionRow[], name: string, own?: string) {
    if (rows.some((r) => r.id !== own && r.name.toLowerCase() === name.toLowerCase())) {
      throw new ConflictException(`Another utility connection of this site is called "${name}".`);
    }
  }

  private dateParam(raw: string): string {
    if (calendarDateProblem(raw))
      throw new BadRequestException('date: not a real date (YYYY-MM-DD)');
    return raw;
  }

  /** Runs one change under the site lock and returns its audit entry with the new state. */
  private async change(
    siteId: string,
    fn: (tx: BillingTx) => Promise<Omit<AuditInput, 'targetType'>>,
  ): Promise<Change> {
    await this.zoneOf(siteId);
    const audit = await this.repo.change(siteId, fn);
    return {
      audit: { ...audit, targetType: 'utility_connection', detail: { siteId, ...audit.detail } },
      result: await this.get(siteId),
    };
  }

  createConnection(siteId: string, body: unknown, by: string | null): Promise<Change> {
    const input = parse(ConnectionCreateSchema, body);
    const after = { name: input.name, billingDay: input.billingDay ?? null };
    return this.change(siteId, async (tx) => {
      this.freeName(await tx.list(), after.name);
      const id = randomUUID();
      await tx.insertConnection(id, after.name, after.billingDay, by);
      return { action: 'utility_connection_create', targetId: id, detail: { after } };
    });
  }

  updateConnection(siteId: string, id: string, body: unknown, by: string | null): Promise<Change> {
    const input = parse(ConnectionUpdateSchema, body);
    return this.change(siteId, async (tx) => {
      const rows = await tx.list();
      const c = this.connection(rows, id);
      this.current(c, input.revision);
      this.freeName(rows, input.name, id);
      await tx.updateConnection(id, input.name, input.billingDay, by);
      return {
        action: 'utility_connection_update',
        targetId: id,
        detail: {
          before: { name: c.name, billingDay: c.billingDay },
          after: { name: input.name, billingDay: input.billingDay },
        },
      };
    });
  }

  deleteConnection(siteId: string, id: string): Promise<Change> {
    return this.change(siteId, async (tx) => {
      const rows = await tx.list();
      const c = this.connection(rows, id);
      if (rows.length === 1) {
        throw new ConflictException('A site keeps at least one utility connection.');
      }
      await tx.deleteConnection(id);
      return { action: 'utility_connection_delete', targetId: id, detail: { before: snapshot(c) } };
    });
  }

  async setIncomers(siteId: string, id: string, body: unknown, by: string | null): Promise<Change> {
    const input = parse(ConnectionIncomersSchema, body);
    await this.zoneOf(siteId);
    const { found } = await this.incomersOf(siteId);
    return this.change(siteId, async (tx) => {
      const rows = await tx.list();
      const c = this.connection(rows, id);
      this.current(c, input.revision);
      for (const d of input.deviceIds) {
        const i = found.find((x) => x.deviceId === d);
        if (i && i.supplyType !== 'utility') {
          throw new BadRequestException(
            `Meter "${d}" is on a ${i.supplyType} supply: generator and solar incomers cannot be assigned to a bill`,
          );
        }
        // a meter that stopped being counted stays where it is; it cannot be newly assigned
        if (!i && !c.deviceIds.includes(d)) {
          throw new BadRequestException(`Meter "${d}" is not an incomer of this site`);
        }
      }
      for (const [d, other] of await tx.assignments(input.deviceIds)) {
        if (other === id) continue;
        const name = rows.find((r) => r.id === other)?.name ?? 'another site';
        throw new ConflictException(
          `Meter "${d}" is already assigned to "${name}": an incomer belongs to one bill at most`,
        );
      }
      const after = [...input.deviceIds].sort();
      await tx.setIncomers(id, after);
      await tx.touch(id, by);
      return {
        action: 'utility_incomers_update',
        targetId: id,
        detail: { before: { deviceIds: c.deviceIds }, after: { deviceIds: after } },
      };
    });
  }

  private freeStart(c: ConnectionRow, startDate: string | null, own?: string) {
    if (c.sanctionedLoads.some((l) => l.id !== own && l.startDate === startDate)) {
      throw new ConflictException(
        startDate === null
          ? 'This connection already has a sanctioned load from the beginning.'
          : `This connection already has a sanctioned load from ${startDate}.`,
      );
    }
  }

  private load(c: ConnectionRow, loadId: string): SanctionedLoad {
    const l = c.sanctionedLoads.find((x) => x.id === loadId);
    if (!l) throw new NotFoundException(`sanctioned load "${loadId}" not found`);
    return l;
  }

  addLoad(siteId: string, id: string, body: unknown, by: string | null): Promise<Change> {
    const input = parse(SanctionedLoadCreateSchema, body);
    return this.change(siteId, async (tx) => {
      const c = this.connection(await tx.list(), id);
      this.freeStart(c, input.startDate);
      const load = { id: randomUUID(), startDate: input.startDate, kw: input.kw };
      await tx.insertLoad(id, load, by);
      await tx.touch(id, by);
      return {
        action: 'sanctioned_load_create',
        targetId: id,
        detail: { loadId: load.id, after: { startDate: load.startDate, kw: load.kw } },
      };
    });
  }

  updateLoad(
    siteId: string,
    id: string,
    loadId: string,
    body: unknown,
    by: string | null,
  ): Promise<Change> {
    const input = parse(SanctionedLoadUpdateSchema, body);
    return this.change(siteId, async (tx) => {
      const c = this.connection(await tx.list(), id);
      const old = this.load(c, loadId);
      this.current(c, input.revision);
      this.freeStart(c, input.startDate, loadId);
      await tx.updateLoad({ id: loadId, startDate: input.startDate, kw: input.kw }, by);
      await tx.touch(id, by);
      return {
        action: 'sanctioned_load_update',
        targetId: id,
        detail: {
          loadId,
          before: { startDate: old.startDate, kw: old.kw },
          after: { startDate: input.startDate, kw: input.kw },
        },
      };
    });
  }

  deleteLoad(siteId: string, id: string, loadId: string, by: string | null): Promise<Change> {
    return this.change(siteId, async (tx) => {
      const c = this.connection(await tx.list(), id);
      const old = this.load(c, loadId);
      await tx.deleteLoad(loadId);
      await tx.touch(id, by);
      return {
        action: 'sanctioned_load_delete',
        targetId: id,
        detail: { loadId, before: { startDate: old.startDate, kw: old.kw } },
      };
    });
  }

  private freeDate(c: ConnectionRow, date: string) {
    if (c.billDates.includes(date)) {
      throw new ConflictException(`The bill date ${date} is already entered.`);
    }
  }

  private hasDate(c: ConnectionRow, date: string) {
    if (!c.billDates.includes(date)) {
      throw new NotFoundException(`bill date ${date} not found`);
    }
  }

  addDate(siteId: string, id: string, body: unknown, by: string | null): Promise<Change> {
    const { date } = parse(BillDateSchema, body);
    return this.change(siteId, async (tx) => {
      this.freeDate(this.connection(await tx.list(), id), date);
      await tx.insertDate(id, date, by);
      return { action: 'bill_date_create', targetId: id, detail: { after: { date } } };
    });
  }

  moveDate(
    siteId: string,
    id: string,
    from: string,
    body: unknown,
    by: string | null,
  ): Promise<Change> {
    this.dateParam(from);
    const { date } = parse(BillDateSchema, body);
    return this.change(siteId, async (tx) => {
      const c = this.connection(await tx.list(), id);
      this.hasDate(c, from);
      if (date !== from) this.freeDate(c, date);
      await tx.moveDate(id, from, date, by);
      return {
        action: 'bill_date_update',
        targetId: id,
        detail: { before: { date: from }, after: { date } },
      };
    });
  }

  deleteDate(siteId: string, id: string, date: string): Promise<Change> {
    this.dateParam(date);
    return this.change(siteId, async (tx) => {
      this.hasDate(this.connection(await tx.list(), id), date);
      await tx.deleteDate(id, date);
      return { action: 'bill_date_delete', targetId: id, detail: { before: { date } } };
    });
  }
}
