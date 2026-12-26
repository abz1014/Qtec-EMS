import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  assignedByPlace,
  BillDateSchema,
  billingPeriodAt,
  billingSettingsOf,
  calendarDateProblem,
  incomersInWindow,
  LONG_BILL_DAYS,
  SHORT_BILL_DAYS,
  addLabelDays,
  billingPeriodForDate,
  type BillingPeriod,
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
import { MeterReplacementRepository } from '../app-db/meter-replacement.repositories';
import { HierarchyRepository } from '../app-db/app.repositories';
import type { AuditInput } from '../auth/audit.service';
import { HistoryRepository } from '../history/history.repository';

/** What a write returns: the audit entry the controller records at once, and how to read the new state after it. */
export interface Change {
  audit: AuditInput;
  show: () => Promise<UtilityBillingResponse>;
}

const DAY_WORDS = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});
/** "5 December 2026", as the bill page writes it. */
const dayWords = (date: string) => DAY_WORDS.format(new Date(`${date}T00:00:00Z`));

const BAD_DATE = 'Enter a real date (year 2000 to 2100).';
const BAD_REQUEST = 'The request is not in the expected form. Reload the page and try again.';
/** What to tell a person when a field is wrong. */
const FIELD_PROBLEMS: Record<string, string> = {
  name: 'Give the connection a name of 1 to 80 characters, without tabs or line breaks.',
  billingDay: 'The billing day is a number from 1 to 31, or empty.',
  demandCombination:
    "Choose how demand is added: minute by minute, or each meter's own maximum added.",
  deviceIds: 'Choose each meter once.',
  startDate: BAD_DATE,
  date: BAD_DATE,
  kw: 'The sanctioned load is a number of kW above 0, up to 10,000,000.',
};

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
      [
        ...new Set(p.error.issues.map((i) => FIELD_PROBLEMS[String(i.path[0])] ?? BAD_REQUEST)),
      ].join(' '),
    );
  }
  return p.data;
}

/** The revision a delete sends in its address (`?revision=`). */
function revisionParam(raw: unknown): number {
  const n = typeof raw === 'string' && /^[1-9]\d{0,8}$/.test(raw) ? Number(raw) : null;
  if (n === null) throw new BadRequestException(BAD_REQUEST);
  return n;
}

const pad = (n: number) => String(n).padStart(2, '0');
const siteDate = (ms: number, tz: string) => {
  const p = zonedParts(ms, tz);
  return `${p.y}-${pad(p.m)}-${pad(p.d)}`;
};

const SUPPLY_WORDS = { generator: 'a generator', solar: 'a solar', utility: 'a utility' } as const;

const movedText = (names: string[]) =>
  names.length === 1
    ? `${names[0]} now belongs to another site. Take it off this connection.`
    : `${names.join(', ')} now belong to another site. Take them off this connection.`;

/** Meters of this site's tree that moved away and are asked to be assigned here. */
const movedAwayText = (names: string[]) =>
  names.length === 1
    ? `${names[0]} now belongs to another site and cannot be assigned here. Remove it from this site's hierarchy.`
    : `${names.join(', ')} now belong to another site and cannot be assigned here. ` +
      "Remove them from this site's hierarchy.";

const stillInTreeText = (meter: string) =>
  `${meter} now belongs to another site but is still in this site's hierarchy. ` +
  'Remove it from the hierarchy.';

/** A refusal of the database that the checks here could not prevent, as a 4xx; anything else unchanged. */
function refusal(err: unknown): unknown {
  const { constraint } = (err ?? {}) as { constraint?: string };
  if (constraint === 'utility_connection_name_uq') {
    return new ConflictException('Another utility connection of this site has this name.');
  }
  if (constraint === 'utility_incomer_same_site') {
    return new BadRequestException('A meter now belongs to another site. Reload the page.');
  }
  return err;
}

const undatedText = (meter: string, connection?: string) =>
  `${meter} is retired but has no retirement date, so no bill includes it, not even past ones. ` +
  'Enter its retirement date on the Setup > Hierarchy page (Retired meters)' +
  (connection ? ` and keep it on "${connection}".` : '.');

/** The stored values of a connection, as the audit log keeps them. */
const snapshot = (c: ConnectionRow) => ({
  name: c.name,
  billingDay: c.billingDay,
  demandCombination: c.demandCombination,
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
    private readonly replacements: MeterReplacementRepository,
  ) {}

  private async zoneOf(siteId: string): Promise<string> {
    const site = (await this.hierarchy.listSites()).find((s) => s.id === siteId);
    if (!site) throw new NotFoundException('This site does not exist.');
    const tz = site.timezone || SITE_TIMEZONE;
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: tz });
      return tz;
    } catch {
      return SITE_TIMEZONE;
    }
  }

  private async incomersOf(siteId: string) {
    const [tree, devices, stored] = await Promise.all([
      this.hierarchy.getCurrent(siteId),
      this.history.listDevices(),
      this.replacements.list(siteId),
    ]);
    // replaced meters (F-11): an incomer means the place
    const links = stored === 'not_available' ? [] : stored.filter((l) => !l.undoneAt);
    const ended = new Set(links.map((l) => l.oldDeviceId));
    const meters = devices.map((d) => ({
      id: d.id,
      enabled: d.enabled,
      retiredAt: d.retired_at ? new Date(d.retired_at).toISOString() : null,
    }));
    const names = new Map(devices.map((d) => [d.id, d.name]));
    // disabled with no retirement date: never counted. Which of them would be a utility incomer with a date?
    const noDate = new Set(
      // a link ends its old meter, so that one needs no date
      meters.filter((d) => !d.enabled && !d.retiredAt && !ended.has(d.id)).map((d) => d.id),
    );
    const dated = meters.map((d) =>
      noDate.has(d.id) ? { ...d, retiredAt: '2000-01-01T00:00:00.000Z' } : d,
    );
    return {
      undated: new Set(
        siteIncomers(tree.nodes, dated, links)
          .filter((i) => i.supplyType === 'utility' && noDate.has(i.deviceId))
          .map((i) => i.deviceId),
      ),
      /** Every meter that may be assigned: all of history, never to be summed. */
      found: siteIncomers(tree.nodes, meters, links),
      links,
      /** The incomers that count in [from, to), and the places with no Total meter. */
      counted: (from: number, to: number) => incomersInWindow(tree.nodes, meters, from, to, links),
      retired: new Map(meters.filter((d) => !d.enabled).map((d) => [d.id, d.retiredAt])),
      /** The meter's name for a message. */
      name: (id: string) => names.get(id) ?? id,
    };
  }

  /**
   * The running bill and the bills next to a typed date that are longer than `LONG_BILL_DAYS` (answer 6, most
   * likely a bill date was forgotten) or shorter than `SHORT_BILL_DAYS` (most likely a date is wrong). A warning
   * only; nothing is filled in.
   */
  private oddBills(c: ConnectionRow, timeZone: string, running: BillingPeriod): string[] {
    const settings = billingSettingsOf(c);
    const bills = [
      running,
      ...c.billDates
        .flatMap((d) => [addLabelDays(d, -1), d])
        // the day before the first allowed year is not a date a bill can be asked for
        .filter((d) => calendarDateProblem(d) === null)
        .map((d) => billingPeriodForDate(settings, timeZone, d)),
    ];
    return (
      [...new Map(bills.map((b) => [b.startDate, b])).values()]
        // short only between two typed dates: a bill with a guessed end is short by the guess, not by a mistake
        .filter(
          (b) =>
            b.days > LONG_BILL_DAYS ||
            (b.days < SHORT_BILL_DAYS && b.startSource === 'entered' && b.endSource === 'entered'),
        )
        .sort((a, b) => a.startDate.localeCompare(b.startDate))
        .map(
          (b) =>
            `"${c.name}": the bill from ${dayWords(b.startDate)} to ${dayWords(b.lastDate)} is ` +
            `${b.days} days long. ` +
            (b.days > LONG_BILL_DAYS
              ? 'Check whether a bill date is missing.'
              : 'Check whether a bill date is wrong.'),
        )
    );
  }

  async get(siteId: string, at: number = Date.now()): Promise<UtilityBillingResponse> {
    const timeZone = await this.zoneOf(siteId);
    const rows = await this.repo.list(siteId);
    const { found, links, counted, retired, name, undated } = await this.incomersOf(siteId);
    const shape = assignedByPlace(
      rows.map((c) => ({ id: c.id, assignedDeviceIds: c.deviceIds })),
      links,
    );
    // meters whose row names another site now (the collector's site file changed)
    const elsewhere = await this.repo.otherSiteDevices(siteId);
    const today = siteDate(at, timeZone);
    const running = new Set<string>();
    const unmetered = new Set<string>();
    const warnings: string[] = [];

    const connections: UtilityConnection[] = rows.map((c) => {
      const currentBill = billingPeriodAt(billingSettingsOf(c), timeZone, at);
      const inBill = counted(currentBill.start, currentBill.end);
      for (const d of inBill.utility) running.add(d);
      for (const n of inBill.unmetered) unmetered.add(n);
      warnings.push(...this.oddBills(c, timeZone, currentBill));
      return {
        id: c.id,
        name: c.name,
        billingDay: c.billingDay,
        demandCombination: c.demandCombination,
        revision: c.revision,
        assignedDeviceIds: c.deviceIds,
        incomerDeviceIds: connectionIncomerDeviceIds(inBill.utility, shape, c.id),
        billDates: c.billDates,
        sanctionedLoads: c.sanctionedLoads,
        sanctionedLoadKw: sanctionedLoadOn(c.sanctionedLoads, today)?.kw ?? null,
        currentBill,
      };
    });
    for (const n of [...unmetered].sort()) {
      warnings.push(`"${n}" has meters but no Total meter, so no bill includes them.`);
    }

    const assignedTo = new Map(shape.flatMap((c) => c.assignedDeviceIds.map((d) => [d, c.id])));
    const only = rows.length === 1 ? rows[0]!.id : null;
    const incomers: BillingIncomer[] = found.map((i) => ({
      ...i,
      assignable: i.supplyType === 'utility' && !elsewhere.has(i.deviceId),
      connectionId: assignedTo.get(i.deviceId) ?? (i.supplyType === 'utility' ? only : null),
    }));
    for (const c of rows) {
      if (c.demandCombination === 'separatePeaks') {
        warnings.push(
          `"${c.name}" is set to add each meter's own maximum demand. This is saved but changes no figure yet.`,
        );
      }
      const moved = c.deviceIds.filter((d) => elsewhere.has(d));
      if (moved.length > 0) warnings.push(`"${c.name}": ${movedText(moved.map(name))}`);
      for (const d of c.deviceIds) {
        const i = found.find((x) => x.deviceId === d);
        if (i && i.supplyType === 'utility') continue;
        warnings.push(
          !i && elsewhere.has(d)
            ? // the other site's bills may well include a moved meter
              `${name(d)} is not in this site's bills.`
            : !i && undated.has(d)
              ? undatedText(name(d), c.name)
              : i
                ? `${name(d)} is assigned to "${c.name}" but is on ${SUPPLY_WORDS[i.supplyType]} supply, ` +
                  'so no bill includes it.'
                : `${name(d)} is assigned to "${c.name}" but is not a main meter of this site, ` +
                  'so no bill includes it.',
        );
        if (!i) {
          incomers.push({
            deviceId: d,
            supplyType: 'utility',
            assignable: false,
            retiredAt: retired.get(d) ?? null,
            connectionId: c.id,
          });
        }
      }
    }
    const assigned = new Set(shape.flatMap((c) => c.assignedDeviceIds));
    for (const i of found) {
      if (elsewhere.has(i.deviceId) && !assigned.has(i.deviceId)) {
        warnings.push(stillInTreeText(name(i.deviceId)));
      }
    }
    // disabled with no date: not in `found`, so reported here
    for (const d of undated) {
      if (assigned.has(d)) continue;
      warnings.push(elsewhere.has(d) ? stillInTreeText(name(d)) : undatedText(name(d)));
    }
    const unassignedDeviceIds = unassignedIncomerDeviceIds([...running].sort(), shape).filter(
      (d) => !elsewhere.has(d),
    );
    for (const d of unassignedDeviceIds) {
      warnings.push(`${name(d)} is not assigned to any connection, so no bill includes it.`);
    }
    return { siteId, timeZone, connections, incomers, unassignedDeviceIds, warnings };
  }

  private connection(rows: ConnectionRow[], id: string): ConnectionRow {
    const c = rows.find((r) => r.id === id);
    if (!c)
      throw new NotFoundException('This utility connection no longer exists. Reload the page.');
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
    if (calendarDateProblem(raw)) throw new BadRequestException(BAD_DATE);
    return raw;
  }

  /** Runs one change under the site lock and returns its audit entry with the new state. */
  private async change(
    siteId: string,
    fn: (tx: BillingTx) => Promise<Omit<AuditInput, 'targetType'>>,
  ): Promise<Change> {
    await this.zoneOf(siteId);
    const audit = await this.repo.change(siteId, fn).catch((err: unknown) => {
      throw refusal(err);
    });
    return {
      audit: { ...audit, targetType: 'utility_connection', detail: { siteId, ...audit.detail } },
      show: () => this.get(siteId),
    };
  }

  createConnection(siteId: string, body: unknown, by: string | null): Promise<Change> {
    const input = parse(ConnectionCreateSchema, body);
    const after = {
      name: input.name,
      billingDay: input.billingDay ?? null,
      demandCombination: input.demandCombination ?? 'coincident',
    };
    return this.change(siteId, async (tx) => {
      this.freeName(await tx.list(), after.name);
      const id = randomUUID();
      await tx.insertConnection(id, after, by);
      return {
        action: 'utility_connection_create',
        targetId: id,
        detail: { connection: after.name, after },
      };
    });
  }

  updateConnection(siteId: string, id: string, body: unknown, by: string | null): Promise<Change> {
    const input = parse(ConnectionUpdateSchema, body);
    let moved: string | null = null;
    const done = this.change(siteId, async (tx) => {
      const rows = await tx.list();
      const c = this.connection(rows, id);
      this.current(c, input.revision);
      this.freeName(rows, input.name, id);
      // no billing day means the 1st, so empty and 1 give the same bills
      if ((c.billingDay ?? 1) !== (input.billingDay ?? 1)) {
        moved =
          `The billing day of "${input.name}" changed. Bills without typed dates, past ones too, ` +
          'now start on the new day.';
      }
      const after = {
        name: input.name,
        billingDay: input.billingDay,
        demandCombination: input.demandCombination ?? c.demandCombination,
      };
      await tx.updateConnection(id, after, by);
      const { name, billingDay, demandCombination } = c;
      return {
        action: 'utility_connection_update',
        targetId: id,
        detail: { connection: name, before: { name, billingDay, demandCombination }, after },
      };
    });
    return done.then((change) => ({
      audit: change.audit,
      show: async () => {
        const result = await change.show();
        if (moved) result.warnings.push(moved);
        return result;
      },
    }));
  }

  async deleteConnection(siteId: string, id: string, rawRevision: unknown): Promise<Change> {
    const revision = revisionParam(rawRevision);
    await this.zoneOf(siteId);
    const { name } = await this.incomersOf(siteId);
    return this.change(siteId, async (tx) => {
      const rows = await tx.list();
      const c = this.connection(rows, id);
      this.current(c, revision);
      if (rows.length === 1) {
        throw new ConflictException('A site keeps at least one utility connection.');
      }
      if (c.deviceIds.length > 0) {
        throw new ConflictException(
          `"${c.name}" still has meters assigned (${c.deviceIds.map(name).join(', ')}). ` +
            'Take them off it first, then delete it.',
        );
      }
      await tx.deleteConnection(id);
      return {
        action: 'utility_connection_delete',
        targetId: id,
        detail: { connection: c.name, before: snapshot(c) },
      };
    });
  }

  async setIncomers(siteId: string, id: string, body: unknown, by: string | null): Promise<Change> {
    const input = parse(ConnectionIncomersSchema, body);
    await this.zoneOf(siteId);
    const { found, name, undated } = await this.incomersOf(siteId);
    return this.change(siteId, async (tx) => {
      const rows = await tx.list();
      const c = this.connection(rows, id);
      this.current(c, input.revision);
      const elsewhere = await tx.otherSiteDevices();
      const moved = input.deviceIds.filter(
        (d) =>
          elsewhere.has(d) &&
          (c.deviceIds.includes(d) || undated.has(d) || found.some((x) => x.deviceId === d)),
      );
      if (moved.length > 0) {
        const held = moved.filter((d) => c.deviceIds.includes(d));
        const asked = moved.filter((d) => !c.deviceIds.includes(d));
        throw new BadRequestException(
          [
            ...(held.length > 0 ? [movedText(held.map(name))] : []),
            ...(asked.length > 0 ? [movedAwayText(asked.map(name))] : []),
          ].join(' '),
        );
      }
      for (const d of input.deviceIds) {
        const i = found.find((x) => x.deviceId === d);
        if (i && i.supplyType !== 'utility') {
          throw new BadRequestException(
            `${name(d)} is on ${SUPPLY_WORDS[i.supplyType]} supply. ` +
              'Generator and solar meters cannot be assigned to a bill.',
          );
        }
        // a meter that stopped being counted stays where it is; it cannot be newly assigned
        if (!i && !c.deviceIds.includes(d)) {
          if (undated.has(d)) {
            throw new BadRequestException(
              `${name(d)} is retired and has no retirement date. ` +
                'Enter the date on the Setup > Hierarchy page first.',
            );
          }
          throw new BadRequestException(`${name(d)} is not a main meter of this site.`);
        }
      }
      for (const [d, other] of await tx.assignments(input.deviceIds)) {
        if (other === id) continue;
        const holder = rows.find((r) => r.id === other)?.name ?? 'another site';
        throw new ConflictException(
          `${name(d)} is already assigned to "${holder}". A meter belongs to one bill at most.`,
        );
      }
      const after = [...input.deviceIds].sort();
      await tx.setIncomers(id, after);
      await tx.touch(id, by);
      return {
        action: 'utility_incomers_update',
        targetId: id,
        detail: {
          connection: c.name,
          before: { deviceIds: c.deviceIds, meters: c.deviceIds.map(name) },
          after: { deviceIds: after, meters: after.map(name) },
        },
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
    if (!l) throw new NotFoundException('This sanctioned load no longer exists. Reload the page.');
    return l;
  }

  addLoad(siteId: string, id: string, body: unknown, by: string | null): Promise<Change> {
    const input = parse(SanctionedLoadCreateSchema, body);
    return this.change(siteId, async (tx) => {
      const c = this.connection(await tx.list(), id);
      this.current(c, input.revision);
      this.freeStart(c, input.startDate);
      const load = { id: randomUUID(), startDate: input.startDate, kw: input.kw };
      await tx.insertLoad(id, load, by);
      await tx.touch(id, by);
      return {
        action: 'sanctioned_load_create',
        targetId: id,
        detail: {
          connection: c.name,
          loadId: load.id,
          after: { startDate: load.startDate, kw: load.kw },
        },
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
          connection: c.name,
          loadId,
          before: { startDate: old.startDate, kw: old.kw },
          after: { startDate: input.startDate, kw: input.kw },
        },
      };
    });
  }

  deleteLoad(
    siteId: string,
    id: string,
    loadId: string,
    rawRevision: unknown,
    by: string | null,
  ): Promise<Change> {
    const revision = revisionParam(rawRevision);
    return this.change(siteId, async (tx) => {
      const c = this.connection(await tx.list(), id);
      const old = this.load(c, loadId);
      this.current(c, revision);
      await tx.deleteLoad(loadId);
      await tx.touch(id, by);
      return {
        action: 'sanctioned_load_delete',
        targetId: id,
        detail: { connection: c.name, loadId, before: { startDate: old.startDate, kw: old.kw } },
      };
    });
  }

  private freeDate(c: ConnectionRow, date: string) {
    if (c.billDates.includes(date)) {
      throw new ConflictException(`The bill date ${dayWords(date)} is already entered.`);
    }
  }

  private hasDate(c: ConnectionRow, date: string) {
    if (!c.billDates.includes(date)) {
      throw new NotFoundException(
        `The bill date ${dayWords(date)} is no longer there. Reload the page.`,
      );
    }
  }

  addDate(siteId: string, id: string, body: unknown, by: string | null): Promise<Change> {
    const { date } = parse(BillDateSchema, body);
    return this.change(siteId, async (tx) => {
      const c = this.connection(await tx.list(), id);
      this.freeDate(c, date);
      await tx.insertDate(id, date, by);
      await tx.touch(id, by);
      return {
        action: 'bill_date_create',
        targetId: id,
        detail: { connection: c.name, after: { date } },
      };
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
      await tx.touch(id, by);
      return {
        action: 'bill_date_update',
        targetId: id,
        detail: { connection: c.name, before: { date: from }, after: { date } },
      };
    });
  }

  deleteDate(siteId: string, id: string, date: string, by: string | null): Promise<Change> {
    this.dateParam(date);
    return this.change(siteId, async (tx) => {
      const c = this.connection(await tx.list(), id);
      this.hasDate(c, date);
      await tx.deleteDate(id, date);
      await tx.touch(id, by);
      return {
        action: 'bill_date_delete',
        targetId: id,
        detail: { connection: c.name, before: { date } },
      };
    });
  }
}
