#!/usr/bin/env node
// Logs in as each X3.Q test user and writes a Playwright storage-state file per role:
//   .x3q/state-<role>.json   ({ cookies: [...], origins: [] })
// then checks GET /api/v1/auth/me returns the right role. Passwords come from .x3q/users.local.json (written by
// up.ps1) and are never printed; neither are the session tokens.
//
//   node tools/qa/fullstack/login-state.mjs [--base http://127.0.0.1:3231] [--users <users.local.json>] [--out <dir>]
//
// Output: one line per role, "<role> ok (me.role=<role>)" or "<role> FAIL <reason>". Exit 1 if any role failed.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '..', '..', '..');
const args = new Map();
for (let i = 2; i < process.argv.length; i += 2)
  args.set(process.argv[i].replace(/^--/, ''), process.argv[i + 1]);

const base = (args.get('base') ?? 'http://127.0.0.1:3231').replace(/\/+$/, '');
const out = resolve(args.get('out') ?? join(repo, '.x3q'));
const usersFile = resolve(args.get('users') ?? join(out, 'users.local.json'));
const COOKIE = 'ems_session';

const url = new URL(base);
if (url.hostname !== '127.0.0.1' || Number(url.port) < 3230 || Number(url.port) > 3239) {
  console.error(`refusing ${base}: X3.Q helpers only talk to 127.0.0.1:3230-3239`);
  process.exit(2);
}

const doc = JSON.parse(readFileSync(usersFile, 'utf8'));
mkdirSync(out, { recursive: true });
let failed = 0;

for (const [role, cred] of Object.entries(doc.users)) {
  try {
    const res = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-ems-csrf': '1' },
      body: JSON.stringify({ username: cred.username, password: cred.password }),
    });
    if (res.status !== 200) throw new Error(`login HTTP ${res.status}`);
    const sc = res.headers.getSetCookie().find((c) => c.startsWith(`${COOKIE}=`));
    if (!sc) throw new Error('no session cookie in the login response');
    const parts = sc.split(';').map((s) => s.trim());
    const value = parts[0].slice(COOKIE.length + 1);
    const maxAge = Number((parts.find((p) => /^max-age=/i.test(p)) ?? '').split('=')[1]);
    const me = await fetch(`${base}/api/v1/auth/me`, { headers: { cookie: `${COOKIE}=${value}` } });
    if (me.status !== 200) throw new Error(`/auth/me HTTP ${me.status}`);
    const body = await me.json();
    const got = body.role ?? body.user?.role;
    if (got !== role) throw new Error(`/auth/me role is "${got}", expected "${role}"`);
    const state = {
      cookies: [
        {
          name: COOKIE,
          value,
          domain: url.hostname,
          path: '/',
          expires: Number.isFinite(maxAge) ? Math.floor(Date.now() / 1000) + maxAge : -1,
          httpOnly: true,
          secure: false,
          sameSite: 'Strict',
        },
      ],
      origins: [],
    };
    writeFileSync(join(out, `state-${role}.json`), JSON.stringify(state, null, 2));
    console.log(`${role} ok (me.role=${got})`);
  } catch (e) {
    failed++;
    console.log(`${role} FAIL ${e.message}`);
  }
}
process.exit(failed ? 1 : 0);
