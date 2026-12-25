import {
  BillDateSchema,
  billingPeriodAt,
  billingSettingsOf,
  calendarDateProblem,
  ConnectionCreateSchema,
  ConnectionIncomersSchema,
  connectionIncomerDeviceIds,
  ConnectionUpdateSchema,
  DEFAULT_CONNECTION_NAME,
  permissionsForRole,
  SanctionedLoadCreateSchema,
  SanctionedLoadUpdateSchema,
  sanctionedLoadOn,
  siteIncomers,
  SITE_TIMEZONE,
  unassignedIncomerDeviceIds,
  addLabelDays,
  billingPeriodForDate,
  incomersInWindow,
  LONG_BILL_DAYS,
  SHORT_BILL_DAYS,
  zonedParts,
  type BillingIncomer,
  type BillingPeriod,
  type DemandCombination,
  type SanctionedLoad,
  type UtilityBillingResponse,
} from '@qtech-ems/contracts';
import * as engine from '../engine';
import { currentMockRole } from './auth';
import { mockHierarchy } from './hierarchy';
import { keepMockContractMdi, mockContractMdiKw, mockOneFigure } from './settings';
import { json, notFound, type MockHandler } from './types';

/**
 * /billing/sites/:siteId (F-4), the same checks, order and messages as the API's `billing.service.ts`. Kept for the
 * page's life. The demo site starts like an upgraded one: one connection, billing day 1, and the contract MDI as its
 * sanctioned load.
 */
const SITE = 'site1';

interface Row {
  id: string;
  name: string;
  billingDay: number | null;
  revision: number;
  deviceIds: string[];
  demandCombination: DemandCombination;
  billDates: string[];
  sanctionedLoads: SanctionedLoad[];
}

let rows: Row[] | null = null;
let retirements = new Map<string, string>();
let seq = 0;

/** Test hook: back to the upgraded demo site. */
export function resetMockBilling(): void {
  rows = null;
  retirements = new Map();
  seq = 0;
}

/** The retirement date of a retired meter (`PUT /devices/:id/retirement`). */
export function setMockRetirement(deviceId: string, retiredAt: string | null): void {
  if (retiredAt) retirements.set(deviceId, retiredAt);
  else retirements.delete(deviceId);
}

/** Test hook: somebody else saves the first connection, so the revision the page holds is stale. */
export function bumpMockBillingRevision(name?: string): void {
  const c = state()[0]!;
  c.revision += 1;
  if (name) c.name = name;
}

function state(): Row[] {
  if (!rows) {
    const kw = mockContractMdiKw();
    rows = [
      {
        id: 'conn-1',
        name: DEFAULT_CONNECTION_NAME,
        billingDay: 1,
        revision: 1,
        deviceIds: [],
        demandCombination: 'coincident',
        billDates: [],
        sanctionedLoads: kw === null ? [] : [{ id: 'load-1', startDate: null, kw }],
      },
    ];
  }
  return rows;
}

/** The load in force today on a site with one connection, or undefined. */
function figure(): number | null | undefined {
  const [c, ...more] = state();
  if (!c || more.length > 0) return undefined;
  const p = zonedParts(Date.now(), SITE_TIMEZONE);
  return sanctionedLoadOn(c.sanctionedLoads, `${p.y}-${pad(p.m)}-${pad(p.d)}`)?.kw ?? null;
}

mockOneFigure.read = figure;
mockOneFigure.reset = () => resetMockBilling();
mockOneFigure.write = (kw) => {
  const c = state()[0]!;
  if (figure() === undefined || figure() === kw) return;
  c.sanctionedLoads = kw === null ? [] : [{ id: `load-new-${++seq}`, startDate: null, kw }];
  c.revision += 1;
};

const pad = (n: number) => String(n).padStart(2, '0');

/** Every meter of the demo, with the retirement date of the retired ones. */
function meters() {
  const retired = mockHierarchy().retired.map((r) => r.id);
  const ids = new Set([...engine.listDevices().map((d) => d.id), ...retired]);
  return [...ids].map((id) => ({
    id,
    enabled: !retired.includes(id),
    retiredAt: retired.includes(id) ? (retirements.get(id) ?? null) : null,
  }));
}

const incomersFound = () => siteIncomers(mockHierarchy().nodes, meters());

/** The meter's name for a message. */
const nameOf = (id: string) =>
  engine.getDevice(id)?.name ?? mockHierarchy().retired.find((r) => r.id === id)?.name ?? id;

/** The utility incomers that count in [from, to). */
const counted = (from: number, to: number) =>
  incomersInWindow(mockHierarchy().nodes, meters(), from, to).utility;

const DAY_WORDS = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});
const dayWords = (date: string) => DAY_WORDS.format(new Date(`${date}T00:00:00Z`));

/** The API's warnings for the running bill and the bills next to a typed date that are too long or too short. */
function oddBills(c: Row, running: BillingPeriod): string[] {
  const bills = [
    running,
    ...c.billDates
      .flatMap((d) => [addLabelDays(d, -1), d])
      .filter((d) => calendarDateProblem(d) === null)
      .map((d) => billingPeriodForDate(billingSettingsOf(c), SITE_TIMEZONE, d)),
  ];
  return [...new Map(bills.map((b) => [b.startDate, b])).values()]
    .filter(
      (b) =>
        b.days > LONG_BILL_DAYS ||
        (b.days < SHORT_BILL_DAYS && b.startSource === 'entered' && b.endSource === 'entered'),
    )
    .sort((a, b) => a.startDate.localeCompare(b.startDate))
    .map(
      (b) =>
        `"${c.name}": the bill from ${dayWords(b.startDate)} to ${dayWords(b.lastDate)} is ${b.days} days long. ` +
        (b.days > LONG_BILL_DAYS
          ? 'Check whether a bill date is missing.'
          : 'Check whether a bill date is wrong.'),
    );
}

function view(): UtilityBillingResponse {
  const at = Date.now();
  const p = zonedParts(at, SITE_TIMEZONE);
  const today = `${p.y}-${pad(p.m)}-${pad(p.d)}`;
  const list = state();
  const found = incomersFound();
  const shape = list.map((c) => ({ id: c.id, assignedDeviceIds: c.deviceIds }));
  const running = new Set<string>();
  const warnings: string[] = [];
  const connections = list.map((c) => {
    const currentBill = billingPeriodAt(billingSettingsOf(c), SITE_TIMEZONE, at);
    const utility = counted(currentBill.start, currentBill.end);
    for (const d of utility) running.add(d);
    warnings.push(...oddBills(c, currentBill));
    return {
      id: c.id,
      name: c.name,
      billingDay: c.billingDay,
      demandCombination: c.demandCombination,
      revision: c.revision,
      assignedDeviceIds: [...c.deviceIds],
      incomerDeviceIds: connectionIncomerDeviceIds(utility, shape, c.id),
      billDates: [...c.billDates],
      sanctionedLoads: c.sanctionedLoads.map((l) => ({ ...l })),
      sanctionedLoadKw: sanctionedLoadOn(c.sanctionedLoads, today)?.kw ?? null,
      currentBill,
    };
  });
  const only = list.length === 1 ? list[0]!.id : null;
  const incomers: BillingIncomer[] = found.map((i) => ({
    ...i,
    assignable: i.supplyType === 'utility',
    connectionId:
      i.supplyType === 'utility'
        ? (list.find((c) => c.deviceIds.includes(i.deviceId))?.id ?? only)
        : null,
  }));
  for (const c of list) {
    if (c.demandCombination === 'separatePeaks') {
      warnings.push(
        `"${c.name}" is set to add each meter's own maximum demand. This is saved but changes no figure yet.`,
      );
    }
    for (const d of c.deviceIds) {
      if (found.some((x) => x.deviceId === d)) continue;
      warnings.push(
        `${nameOf(d)} is assigned to "${c.name}" but is not a main meter of this site, ` +
          'so no bill includes it.',
      );
      incomers.push({
        deviceId: d,
        supplyType: 'utility',
        assignable: false,
        retiredAt: retirements.get(d) ?? null,
        connectionId: null,
      });
    }
  }
  const unassignedDeviceIds = unassignedIncomerDeviceIds([...running].sort(), shape);
  for (const d of unassignedDeviceIds) {
    warnings.push(`${nameOf(d)} is not assigned to any connection, so no bill includes it.`);
  }
  return {
    siteId: SITE,
    timeZone: SITE_TIMEZONE,
    connections,
    incomers,
    unassignedDeviceIds,
    warnings,
  };
}

class Refused {
  constructor(
    readonly status: number,
    readonly message: string,
  ) {}
}
const ERRORS: Record<number, string> = {
  400: 'Bad Request',
  403: 'Forbidden',
  404: 'Not Found',
  409: 'Conflict',
};
const refuse = (status: number, message: string): never => {
  throw new Refused(status, message);
};

interface Schema<T> {
  safeParse(
    body: unknown,
  ):
    | { success: true; data: T }
    | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } };
}
const BAD_DATE = 'Enter a real date (year 2000 to 2100).';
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
function parse<T>(schema: Schema<T>, body: unknown): T {
  const p = schema.safeParse(body);
  if (p.success) return p.data;
  const words = p.error.issues.map(
    (i) =>
      FIELD_PROBLEMS[String(i.path[0])] ??
      'The request is not in the expected form. Reload the page and try again.',
  );
  return refuse(400, [...new Set(words)].join(' '));
}

const connection = (id: string): Row =>
  state().find((c) => c.id === id) ??
  refuse(404, 'This utility connection no longer exists. Reload the page.');
const current = (c: Row, revision: number) => {
  if (c.revision !== revision)
    refuse(409, 'Somebody else has changed this utility connection. Reload and try again.');
};
const freeName = (name: string, own?: string) => {
  if (state().some((r) => r.id !== own && r.name.toLowerCase() === name.toLowerCase()))
    refuse(409, `Another utility connection of this site is called "${name}".`);
};
const freeStart = (c: Row, startDate: string | null, own?: string) => {
  if (c.sanctionedLoads.some((l) => l.id !== own && l.startDate === startDate))
    refuse(
      409,
      startDate === null
        ? 'This connection already has a sanctioned load from the beginning.'
        : `This connection already has a sanctioned load from ${startDate}.`,
    );
};
const freeDate = (c: Row, date: string) => {
  if (c.billDates.includes(date))
    refuse(409, `The bill date ${dayWords(date)} is already entered.`);
};
const sortLoads = (c: Row) =>
  c.sanctionedLoads.sort((a, b) => (a.startDate ?? '').localeCompare(b.startDate ?? ''));
const loadOf = (c: Row, id: string) =>
  c.sanctionedLoads.find((l) => l.id === id) ??
  refuse(404, 'This sanctioned load no longer exists. Reload the page.');
const hasDate = (c: Row, date: string) => {
  if (!c.billDates.includes(date))
    refuse(404, `The bill date ${dayWords(date)} is no longer there. Reload the page.`);
};

const ROUTE =
  /^\/connections(?:\/([^/]+)(?:\/(incomers|sanctioned-loads|bill-dates)(?:\/([^/]+))?)?)?$/;

/** The revision a delete sends in its address. */
function revisionParam(raw: string | null): number {
  return raw && /^[1-9]\d{0,8}$/.test(raw)
    ? Number(raw)
    : refuse(400, 'The request is not in the expected form. Reload the page and try again.');
}

/** Returns a warning that only this answer carries. */
function write(rest: string, method: string, body: unknown, url: URL): string | undefined {
  const m = ROUTE.exec(rest) ?? refuse(404, 'Not found');
  const id = m[1] === undefined ? '' : decodeURIComponent(m[1]);
  const part = m[2];
  const sub = m[3] === undefined ? '' : decodeURIComponent(m[3]);
  const permission = part === 'bill-dates' ? 'billing.dates.write' : 'billing.manage';
  if (!permissionsForRole(currentMockRole()).includes(permission)) refuse(403, 'Insufficient role');

  if (!id) {
    const input = parse(ConnectionCreateSchema, body);
    freeName(input.name);
    const only = figure();
    if (only !== undefined) keepMockContractMdi(only);
    state().push({
      id: `conn-new-${++seq}`,
      name: input.name,
      billingDay: input.billingDay ?? null,
      demandCombination: input.demandCombination ?? 'coincident',
      revision: 1,
      deviceIds: [],
      billDates: [],
      sanctionedLoads: [],
    });
  } else if (!part && method === 'PUT') {
    const input = parse(ConnectionUpdateSchema, body);
    const c = connection(id);
    current(c, input.revision);
    freeName(input.name, id);
    const moved = (c.billingDay ?? 1) !== (input.billingDay ?? 1);
    c.name = input.name;
    c.billingDay = input.billingDay;
    c.demandCombination = input.demandCombination ?? c.demandCombination;
    c.revision += 1;
    if (moved)
      return (
        `The billing day of "${input.name}" changed. Bills without typed dates, past ones too, ` +
        'now start on the new day.'
      );
  } else if (!part) {
    const revision = revisionParam(url.searchParams.get('revision'));
    const c = connection(id);
    current(c, revision);
    if (state().length === 1) refuse(409, 'A site keeps at least one utility connection.');
    if (c.deviceIds.length > 0)
      refuse(
        409,
        `"${c.name}" still has meters assigned (${c.deviceIds.map(nameOf).join(', ')}). ` +
          'Take them off it first, then delete it.',
      );
    rows = state().filter((r) => r.id !== id);
  } else if (part === 'incomers') {
    const input = parse(ConnectionIncomersSchema, body);
    const found = incomersFound();
    const c = connection(id);
    current(c, input.revision);
    for (const d of input.deviceIds) {
      if (!found.some((x) => x.deviceId === d) && !c.deviceIds.includes(d))
        refuse(400, `${nameOf(d)} is not a main meter of this site.`);
      const other = state().find((r) => r.id !== id && r.deviceIds.includes(d));
      if (other)
        refuse(
          409,
          `${nameOf(d)} is already assigned to "${other.name}". A meter belongs to one bill at most.`,
        );
    }
    c.deviceIds = [...input.deviceIds].sort();
    c.revision += 1;
  } else if (part === 'sanctioned-loads') {
    writeLoad(id, sub, method, body, url);
  } else {
    writeDate(id, sub, method, body);
    connection(id).revision += 1;
  }
  return undefined;
}

function writeLoad(id: string, loadId: string, method: string, body: unknown, url: URL): void {
  if (method === 'POST') {
    const input = parse(SanctionedLoadCreateSchema, body);
    const c = connection(id);
    current(c, input.revision);
    freeStart(c, input.startDate);
    c.sanctionedLoads.push({ id: `load-new-${++seq}`, startDate: input.startDate, kw: input.kw });
    sortLoads(c);
    c.revision += 1;
  } else if (method === 'PUT') {
    const input = parse(SanctionedLoadUpdateSchema, body);
    const c = connection(id);
    const l = loadOf(c, loadId);
    current(c, input.revision);
    freeStart(c, input.startDate, l.id);
    l.startDate = input.startDate;
    l.kw = input.kw;
    sortLoads(c);
    c.revision += 1;
  } else {
    const revision = revisionParam(url.searchParams.get('revision'));
    const c = connection(id);
    const l = loadOf(c, loadId);
    current(c, revision);
    c.sanctionedLoads = c.sanctionedLoads.filter((x) => x !== l);
    c.revision += 1;
  }
}

/** Bill dates are sent without a revision, as to the API; a change still raises it. */
function writeDate(id: string, from: string, method: string, body: unknown): void {
  if (method !== 'POST' && calendarDateProblem(from)) refuse(400, BAD_DATE);
  if (method === 'DELETE') {
    const c = connection(id);
    hasDate(c, from);
    c.billDates = c.billDates.filter((d) => d !== from);
    return;
  }
  const { date } = parse(BillDateSchema, body);
  const c = connection(id);
  if (method === 'PUT') hasDate(c, from);
  if (method === 'POST' || date !== from) freeDate(c, date);
  c.billDates = [...c.billDates.filter((d) => method === 'POST' || d !== from), date].sort();
}

export const billingHandler: MockHandler = ({ path, method, body, url }) => {
  const m = /^\/billing\/sites\/([^/]+)(\/.*)?$/.exec(path);
  if (!m) return undefined;
  const siteId = decodeURIComponent(m[1]!);
  if (siteId !== SITE) return notFound('This site does not exist.');
  try {
    let once: string | undefined;
    if (m[2]) once = write(m[2], method, body, url);
    else if (method !== 'GET') return undefined;
    const state = view();
    if (once) state.warnings.push(once);
    return json(state);
  } catch (e) {
    if (!(e instanceof Refused)) throw e;
    return json({ statusCode: e.status, error: ERRORS[e.status], message: e.message }, e.status);
  }
};
