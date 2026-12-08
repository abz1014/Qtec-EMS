#!/usr/bin/env node
// Role proxy for the X3.Q tester: one local port per role, each forwarding to the API with that role's session, so the
// tester drives the web app as viewer / operator / engineer without ever holding a password or a session cookie.
//
//   node tools/qa/fullstack/role-proxy.mjs [--admin] [--base http://127.0.0.1:3231] [--users <users.local.json>]
//
//   3235 viewer, 3236 operator, 3237 engineer, 3238 admin (only with --admin)
//
// What it does
//  - Logs in every role at start (POST /api/v1/auth/login), reading users.local.json from the state folder inside this
//    process only, keeps each session cookie in memory, and injects it on every forwarded request (SSE included).
//  - Removes every Set-Cookie from responses and drops any Cookie header the client sent, so the browser never holds
//    or sends a session.
//  - Refuses (403) auth/login, auth/logout, auth/password, a user password reset and session revocation, so the shared
//    session and the credentials cannot be changed through it.
//  - Logs in again when the API answers 401 (at most once per 5 s per role) and retries a request once.
//  - Rewrites Host, Origin and Referer to the API's own so the API's CSRF and same-origin checks see a same-origin
//    request, but only after checking them: a Host, Origin or Referer that is not 127.0.0.1 / localhost on the proxy port
//    is refused with 403 (DNS rebinding, cross-site pages).
//  - Refuses every non-GET under /api/v1/users (also for admin), so the x3q-* accounts cannot be changed or disabled.
//  - A failing or aborted request never takes the proxy down; an aborted client aborts the upstream request.
//  - Binds to 127.0.0.1 only and forwards only to 127.0.0.1:3230-3239.
//  - Prints nothing but start, port and re-login lines (role names only). No password, cookie or token is ever logged,
//    put in an error message or sent in a response header; request paths and bodies are not logged either.
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const STATE_DIR = 'D:/Qtec-EMS-wt/.x3q-state'; // fixed, outside every checkout
const COOKIE = 'ems_session';
const PORTS = { viewer: 3235, operator: 3236, engineer: 3237, admin: 3238 };
const RELOGIN_MIN_MS = 5000;

const argv = process.argv.slice(2);
const withAdmin = argv.includes('--admin');
const opt = (name) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const base = (opt('base') ?? 'http://127.0.0.1:3231').replace(/\/+$/, '');
const usersFile = resolve(opt('users') ?? join(STATE_DIR, 'users.local.json'));

const baseUrl = new URL(base);
const apiPort = Number(baseUrl.port);
if (baseUrl.hostname !== '127.0.0.1' || apiPort < 3230 || apiPort > 3239) {
  console.error('refusing the base URL: the role proxy only talks to 127.0.0.1:3230-3239');
  process.exit(2);
}
const apiHost = `127.0.0.1:${apiPort}`;

const doc = JSON.parse(readFileSync(usersFile, 'utf8'));
const roles = Object.keys(PORTS).filter((r) => (r !== 'admin' || withAdmin) && doc.users?.[r]);
if (roles.length === 0) {
  console.error('no role found in the users file');
  process.exit(2);
}

// role -> { username, password } (closure only; never exported, never logged) and role -> { cookie, at }
const creds = new Map(roles.map((r) => [r, { u: doc.users[r].username, p: doc.users[r].password }]));
const sessions = new Map();
const loginInFlight = new Map();

function readCookie(res) {
  const sc = res.headers.getSetCookie().find((c) => c.startsWith(`${COOKIE}=`));
  return sc ? sc.split(';')[0] : null;
}

async function login(role) {
  const c = creds.get(role);
  const res = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-ems-csrf': '1' },
    body: JSON.stringify({ username: c.u, password: c.p }),
  });
  await res.arrayBuffer().catch(() => undefined);
  if (res.status !== 200) throw new Error(`login for ${role} answered HTTP ${res.status}`);
  const cookie = readCookie(res);
  if (!cookie) throw new Error(`login for ${role} returned no session`);
  sessions.set(role, { cookie, at: Date.now() });
}

// One login at a time per role; a login younger than RELOGIN_MIN_MS is reused (a burst of 401s logs in once).
// `stale` is the cookie that just failed; if the stored one differs, another request already refreshed it.
function ensureSession(role, stale) {
  const cur = sessions.get(role);
  if (cur && cur.cookie !== stale) return Promise.resolve();
  if (cur && Date.now() - cur.at < RELOGIN_MIN_MS) return Promise.resolve();
  if (!loginInFlight.has(role)) {
    const p = login(role)
      .then(() => {
        if (stale) console.log(`[role-proxy] ${role}: session renewed`);
      })
      .finally(() => loginInFlight.delete(role));
    loginInFlight.set(role, p);
  }
  return loginInFlight.get(role);
}

// Routes the tester must not reach. Matched on the decoded, dot-segment-normalised, lower-cased path.
function blocked(method, rawUrl) {
  let path;
  try {
    path = decodeURIComponent(new URL(rawUrl, 'http://x').pathname).toLowerCase();
  } catch {
    return true;
  }
  path = path.replace(/\/{2,}/g, '/').replace(/\/+$/, '');
  if (/^\/api\/v1\/auth\/(login|logout|password)$/.test(path)) return true;
  if (/^\/api\/v1\/users\/[^/]+\/password$/.test(path)) return true;
  if (/^\/api\/v1\/users(\/|$)/.test(path) && method !== 'GET' && method !== 'HEAD') return true;
  if (/^\/api\/v1\/auth\/sessions(\/|$)/.test(path) && method !== 'GET' && method !== 'HEAD') return true;
  return false;
}

const HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'te', 'trailer']);

function forward(req, body, cookie, onRes, onErr) {
  const headers = {};
  for (const [k, v] of Object.entries(req.headers)) {
    if (HOP.has(k) || k === 'cookie' || k === 'host' || k === 'content-length') continue;
    headers[k] = v;
  }
  headers.host = apiHost;
  headers.cookie = cookie;
  if (headers.origin !== undefined) headers.origin = `http://${apiHost}`;
  if (headers.referer !== undefined) {
    try {
      const r = new URL(headers.referer);
      headers.referer = `http://${apiHost}${r.pathname}${r.search}`;
    } catch {
      delete headers.referer;
    }
  }
  if (body.length) headers['content-length'] = String(body.length);
  const up = http.request(
    { host: '127.0.0.1', port: apiPort, method: req.method, path: req.url, headers },
    onRes,
  );
  up.on('error', onErr);
  up.end(body);
  return up;
}

function deny(res, status, message) {
  if (res.headersSent) return res.destroy();
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify({ error: message }));
}

function handler(role, port) {
  const okHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const okOrigins = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`]);
  const originOk = (v) => okOrigins.has(v.toLowerCase());
  const refererOk = (v) => {
    try {
      return okOrigins.has(new URL(v).origin);
    } catch {
      return false;
    }
  };
  const serve = async (req, res) => {
    if (!okHosts.has(String(req.headers.host ?? '').toLowerCase())) return deny(res, 403, 'Host not allowed');
    if (blocked(req.method, req.url)) return deny(res, 403, 'blocked by the X3.Q role proxy');
    const o = req.headers.origin;
    if (o !== undefined && !originOk(String(o))) return deny(res, 403, 'Origin not allowed');
    const rf = req.headers.referer;
    if (rf !== undefined && !refererOk(String(rf))) return deny(res, 403, 'Referer not allowed');

    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);

    try {
      await ensureSession(role);
    } catch (e) {
      return deny(res, 502, `role proxy cannot sign in as ${role}`);
    }

    let current = null;
    res.on('close', () => current?.destroy());
    const attempt = (cookie, retry) => {
      if (res.destroyed) return;
      const onErr = () => deny(res, 502, 'API unreachable');
      current = forward(req, body, cookie, (up) => {
        if (up.statusCode === 401 && retry) {
          up.resume();
          ensureSession(role, cookie).then(
            () => attempt(sessions.get(role).cookie, false),
            () => deny(res, 502, `role proxy cannot sign in as ${role}`),
          );
          return;
        }
        const out = {};
        for (const [k, v] of Object.entries(up.headers)) {
          if (k === 'set-cookie' || HOP.has(k)) continue;
          out[k] = v;
        }
        res.writeHead(up.statusCode ?? 502, out);
        res.flushHeaders();
        up.on('error', () => res.destroy());
        res.on('close', () => up.destroy());
        up.pipe(res);
      }, onErr);
    };
    attempt(sessions.get(role).cookie, true);
  };
  return async (req, res) => {
    try {
      await serve(req, res);
    } catch {
      try {
        deny(res, 502, 'role proxy request failed');
      } catch {
        res.destroy();
      }
    }
  };
}

process.on('unhandledRejection', (e) => console.error(`[role-proxy] unhandled rejection: ${e?.code ?? 'unknown'}`));
process.on('uncaughtException', (e) => console.error(`[role-proxy] uncaught exception: ${e?.code ?? 'unknown'}`));

// The API may still be starting: retry the first logins for up to 60 s, then give up with a message that names no secret.
const startDeadline = Date.now() + 60000;
for (const r of roles) {
  for (;;) {
    try {
      await login(r);
      break;
    } catch (e) {
      if (Date.now() > startDeadline) {
        console.error(`[role-proxy] cannot sign in as ${r}: ${e instanceof Error ? e.message : 'failed'}`);
        process.exit(1);
      }
      await new Promise((ok) => setTimeout(ok, 1000));
    }
  }
}
for (const r of roles) {
  const port = PORTS[r];
  const srv = http.createServer(handler(r, port));
  srv.keepAliveTimeout = 5000;
  srv.on('clientError', (_e, sock) => sock.destroy());
  await new Promise((ok, fail) => {
    srv.once('error', fail);
    srv.listen(port, '127.0.0.1', ok);
  });
  console.log(`[role-proxy] ${r} on http://127.0.0.1:${port}/`);
}
console.log('[role-proxy] ready');
