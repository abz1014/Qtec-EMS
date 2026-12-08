#!/usr/bin/env node
// Replays one gated write per permission with each role's session and checks the API answers 403 for a role that
// lacks the permission and anything else for a role that holds it. The expectation comes from the real
// permission matrix (packages/contracts, built in the stack worktree named by run.json in the state folder), not from a copy.
//
// The probes use bodies that the API rejects after the permission check (empty or invalid documents, unknown
// ids), so a permitted role gets 400/404/409/428, never a write. Run login-state.mjs first.
//
//   node tools/qa/fullstack/role-replay.mjs [--base http://127.0.0.1:3231] [--state <dir>] [--contracts <dist/index.js>]
//
// Exit 0 when every cell matches, 1 otherwise. Prints a table; never prints cookies.
import { readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const STATE_DIR = 'D:/Qtec-EMS-wt/.x3q-state'; // fixed, outside every checkout
const args = new Map();
for (let i = 2; i < process.argv.length; i += 2)
  args.set(process.argv[i].replace(/^--/, ''), process.argv[i + 1]);

const state = resolve(args.get('state') ?? STATE_DIR);
const run = existsSync(join(state, 'run.json'))
  ? JSON.parse(readFileSync(join(state, 'run.json'), 'utf8'))
  : null;
const base = (args.get('base') ?? run?.baseUrl ?? 'http://127.0.0.1:3231').replace(/\/+$/, '');
const contracts = resolve(
  args.get('contracts') ?? join(run?.stackDir ?? '', 'packages', 'contracts', 'dist', 'index.js'),
);

const u = new URL(base);
if (u.hostname !== '127.0.0.1' || Number(u.port) < 3230 || Number(u.port) > 3239) {
  console.error(`refusing ${base}: X3.Q helpers only talk to 127.0.0.1:3230-3239`);
  process.exit(2);
}
if (!existsSync(contracts)) {
  console.error(`contracts build not found: ${contracts} (run up.ps1, or pass --contracts)`);
  process.exit(2);
}
const { ROLES, hasPermission, ROUTE_ACCESS } = createRequire(import.meta.url)(contracts);

const NIL = '00000000-0000-4000-8000-000000000000';
const libBody = (scope, kind = 'trend') => ({ kind, scope, name: 'x3q-role-probe', doc: {} });
// One probe per gated permission (plus the audit and user pages the plan names). `route` is the ROUTE_ACCESS key.
const PROBES = [
  {
    name: 'acknowledge',
    perm: 'alarms.ack',
    route: 'POST /alarms/ack',
    path: '/alarms/ack',
    body: { ids: [] },
  },
  {
    name: 'private view/trend',
    perm: 'library.write.private',
    route: 'POST /library/items',
    path: '/library/items',
    body: libBody('private'),
  },
  {
    name: 'shared view/trend',
    perm: 'library.write.shared',
    route: null,
    path: '/library/items',
    body: libBody('shared'),
  },
  {
    name: 'private alarm view',
    perm: 'library.write.private',
    route: null,
    path: '/library/items',
    body: libBody('private', 'alarm_view'),
  },
  {
    name: 'shared alarm view',
    perm: 'library.write.shared',
    route: null,
    path: '/library/items',
    body: libBody('shared', 'alarm_view'),
  },
  {
    name: 'alarm rule',
    perm: 'alarms.rules.write',
    route: 'POST /alarms/rules',
    path: '/alarms/rules',
    body: {},
  },
  {
    name: 'tariff',
    perm: 'settings.write',
    route: 'PUT /cost/tariff',
    method: 'PUT',
    path: '/cost/tariff',
    body: {},
  },
  {
    name: 'site settings',
    perm: 'settings.write',
    route: 'PUT /settings/site/:id',
    method: 'PUT',
    path: '/settings/site/showcase',
    body: { contractMdiKw: -1 },
  },
  {
    name: 'weather location',
    perm: 'settings.write',
    route: 'PUT /weather/location',
    method: 'PUT',
    path: '/weather/location',
    body: {},
  },
  {
    name: 'hierarchy',
    perm: 'hierarchy.write',
    route: 'PUT /hierarchy',
    method: 'PUT',
    path: '/hierarchy',
    body: {},
  },
  {
    name: 'device settings',
    perm: 'devices.settings.write',
    route: 'PUT /devices/:id/settings',
    method: 'PUT',
    path: '/devices/mtr-10/settings',
    body: {},
  },
  {
    name: '/setup/users (create)',
    perm: 'users.manage',
    route: 'POST /users',
    path: '/users',
    body: {},
  },
  {
    name: '/setup/users (list)',
    perm: 'users.manage',
    route: 'GET /users',
    method: 'GET',
    path: '/users',
  },
  { name: '/setup/audit', perm: 'audit.read', route: 'GET /audit', method: 'GET', path: '/audit' },
];

const stale = PROBES.filter((p) => p.route && !(p.route in ROUTE_ACCESS));
if (stale.length) {
  console.error(
    `probe routes missing from ROUTE_ACCESS (matrix changed? update PROBES): ${stale.map((p) => p.route).join(', ')}`,
  );
  process.exit(2);
}
const mismatched = PROBES.filter((p) => p.route && ROUTE_ACCESS[p.route] !== p.perm);
if (mismatched.length) {
  console.error(
    `probe permission differs from ROUTE_ACCESS: ${mismatched.map((p) => `${p.route} is ${ROUTE_ACCESS[p.route]}`).join(', ')}`,
  );
  process.exit(2);
}

function cookieOf(role) {
  const f = join(state, `state-${role}.json`);
  if (!existsSync(f)) throw new Error(`missing ${f}; run login-state.mjs first`);
  const c = JSON.parse(readFileSync(f, 'utf8')).cookies.find((x) => x.name === 'ems_session');
  return `ems_session=${c.value}`;
}

async function call(p, cookie) {
  const method = p.method ?? 'POST';
  const headers = { 'x-ems-csrf': '1' };
  if (cookie) headers.cookie = cookie;
  const init = { method, headers };
  if (method !== 'GET') {
    headers['content-type'] = 'application/json';
    init.body = JSON.stringify(p.body ?? {});
  }
  const res = await fetch(base + '/api/v1' + p.path, init);
  await res.arrayBuffer().catch(() => undefined);
  return res.status;
}

let bad = 0;
const rows = [];
for (const p of PROBES) {
  const cells = [];
  // Anonymous: always 401 (the session check comes before the role check).
  const anon = await call(p, null);
  if (anon !== 401) bad++;
  cells.push(anon === 401 ? 'anon 401' : `anon ${anon} (want 401) FAIL`);
  for (const role of ROLES) {
    const status = await call(p, cookieOf(role));
    const allowed = hasPermission(role, p.perm);
    const ok = allowed ? status !== 401 && status !== 403 : status === 403;
    if (!ok) bad++;
    cells.push(`${role} ${status}${ok ? '' : ` (want ${allowed ? 'not 401/403' : '403'}) FAIL`}`);
  }
  rows.push(`${p.name.padEnd(24)} ${p.perm.padEnd(24)} ${cells.join(' | ')}`);
}
console.log(`role replay against ${base}`);
for (const r of rows) console.log(r);
console.log(
  bad
    ? `FAIL: ${bad} cell(s) differ from permissions.ts`
    : 'PASS: every cell matches permissions.ts',
);
process.exit(bad ? 1 : 0);
