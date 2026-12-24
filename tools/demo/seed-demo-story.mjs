#!/usr/bin/env node
/**
 * Demo story generator (plan item B-7). Writes a seeded, repeatable demo data set into a PostgreSQL database that
 * the CALLER names. It never defaults to any database. The story and every number are neutral demo values (see
 * docs/demo/click-path.md); the EMS itself is meter-agnostic and the load names here are examples only.
 *
 * Usage (never put a DSN or a password on the command line):
 *   node tools/demo/seed-demo-story.mjs --dsn-file <file> --confirm-db <database name> [--site demo-plant]
 *                                       [--days 35] [--end <ISO time>] [--follow]
 *
 *   --dsn-file    (not --env-file: Node itself reads that flag) a file with a line  DATABASE_URL=postgres://user:password@host:port/dbname?sslmode=disable
 *                 (or set DATABASE_URL in the environment instead). The file is read, never printed.
 *   --confirm-db  must equal the database name inside the DSN. Nothing is written otherwise.
 *   --site        site id to create or refresh (default demo-plant).
 *
 * The database is for the demo only: the script refuses, before writing anything, a database that holds a site it did
 * not create, or a meter it did not create (ids other than dm-NN).
 *   --overwrite-tariff  replace the tariff of the database with the story tariff (otherwise a tariff that exists is kept).
 *   --days        days of history before the end time (7 to 90, default 35).
 *   --end         end of the history, default "now" rounded down to the minute. The same --end gives the same data.
 *   --follow      after the run keep writing a new reading every 5 seconds until Ctrl+C, and serve a stand-in live feed
 *                 (SSE, the collector's shape) on 127.0.0.1:9108 (--live-port to change it), so the meters look live.
 *
 * What it does, in one transaction: creates/updates the site, 8 meters and their tags, deletes the demo rows of
 * those meters and the alarms of the demo site (so a second run gives the same result, not double; only a live,
 * not yet acknowledged power factor alarm stays), writes counters, 1-minute samples, raw samples of the last 24 h,
 * events and a few past alarms, all of them acknowledged. After the commit it recomputes interval energy, refreshes the aggregates,
 * and sets the hierarchy (through the API CLI, only when it differs), the contract MDI, the emission factor and the
 * tariff. Needs the schema at version 16 or newer and a built API (pnpm -r build) for the hierarchy step.
 */
import http from 'node:http';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..');
const apiDir = path.join(repo, 'apps', 'api');
const apiRequire = createRequire(path.join(apiDir, 'package.json'));
const { Client } = apiRequire('pg');
const { TariffDocSchema } = apiRequire('@qtech-ems/contracts');

// ---------------------------------------------------------------------------------------------- story constants
// Neutral demo values. The owner adjusts them here (listed in the B-7 pull request, "Waiting for the owner").
const STORY = {
  siteName: 'Demo Plant',
  contractMdiKw: 1100,
  emissionFactor: 0.45, // kgCO2e per kWh (same as seed-demo.ps1)
  tariff: {
    schemaVersion: 1,
    currency: 'PKR',
    peakWindows: [{ startHour: 18, endHour: 22 }],
    peakRatePerKwh: 41,
    offPeakRatePerKwh: 32,
    mdiRatePerKw: 1250,
    fixedChargePerMonth: 150000,
  },
  lossFactor: 1.045, // incomer kW = feeders x this + fixedLossKw: the visible loss (about 5 %)
  fixedLossKw: 5,
  mdiAlarmPct: 90,
  pfAlarmMin: 0.9, // the default power factor rule
  voltageNominal: 230,
  voltageLowSetpoint: 207, // nominal 230 V minus the default 10 % tolerance
};
const SEED = 20261216;
const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const PKT = 5 * HOUR; // Asia/Karachi, no DST

/** Meters. Feeders are the loads; dm-01 is the site incomer (total). `kind` selects the load shape. */
const METERS = [
  { id: 'dm-01', name: 'Main incomer', unit: 1, base: 1_500_000_000, incomer: true },
  { id: 'dm-02', name: 'Production Line 1', unit: 2, base: 410_000_000, kind: 'shift', kw: 240, night: 0.15, pf: 0.95 },
  { id: 'dm-03', name: 'Production Line 2', unit: 3, base: 380_000_000, kind: 'shift', kw: 225, night: 0.15, pf: 0.94 },
  { id: 'dm-04', name: 'Compressors', unit: 4, base: 290_000_000, kind: 'compressor', kw: 140, night: 0.3, pf: 0.94 },
  { id: 'dm-05', name: 'HVAC', unit: 5, base: 330_000_000, kind: 'hvac', kw: 150, pf: 0.93 },
  { id: 'dm-06', name: 'Lighting', unit: 6, base: 95_000_000, kind: 'lighting', kw: 35, pf: 0.97 },
  { id: 'dm-07', name: 'Water Pumps', unit: 7, base: 120_000_000, kind: 'pump', kw: 50, pf: 0.93 },
  { id: 'dm-08', name: 'Warehouse', unit: 8, base: 70_000_000, kind: 'warehouse', kw: 40, pf: 0.95 },
];
const FEEDERS = METERS.filter((m) => !m.incomer);
const COMPRESSOR = 'dm-04';

const FEEDER_TAGS = [
  ['p_total', 'kW'],
  ['p_dmd_present', 'kW'],
  ['pf_total', ''],
  ['i_avg', 'A'],
];
const INCOMER_TAGS = [
  ['p_total', 'kW'],
  ['p_dmd_present', 'kW'],
  ['q_total', 'kVAR'],
  ['s_total', 'kVA'],
  ['pf_total', ''],
  ['i_avg', 'A'],
  ['v_an', 'V'],
  ['v_bn', 'V'],
  ['v_cn', 'V'],
  ['v_ln_avg', 'V'],
  ['freq', 'Hz'],
];
const COUNTER = ['e_act_del', 'Wh'];

const KNOWN_SCHEMA_VERSION = 16; // oldest schema this script needs; newer is fine
/** --end may be at most this many days from now (past or future): the refresh window follows --end and retention could drop other sites' summaries. Owner may change it. */
const MAX_END_OFFSET_DAYS = 30;
const ADVISORY_LOCK_KEY = 7_340_116; // one copy of this script per database
const MARKER_KEY = 'demo_story_marker'; // app.site_setting row the script sets on the site it creates

// ---------------------------------------------------------------------------------------------- small helpers
function fail(msg) {
  console.error(`seed-demo-story: ${msg}`);
  process.exit(1);
}
function parseArgs(argv) {
  const out = { site: 'demo-plant', days: 35, follow: false, livePort: 9108, overwriteTariff: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (/^postgres(ql)?:\/\//i.test(a)) fail('a DSN must not be given on the command line; use --dsn-file');
    const next = () => {
      const v = argv[++i];
      if (v === undefined) fail(`${a} needs a value`);
      return v;
    };
    if (a === '--dsn-file') out.dsnFile = next();
    else if (a === '--confirm-db') out.confirmDb = next();
    else if (a === '--site') out.site = next();
    else if (a === '--days') out.days = Number(next());
    else if (a === '--end') out.end = next();
    else if (a === '--follow') out.follow = true;
    else if (a === '--overwrite-tariff') out.overwriteTariff = true;
    else if (a === '--live-port') out.livePort = Number(next());
    else if (a === '--dsn' || a === '--password') fail(`${a} is not accepted; use --dsn-file`);
    else fail(`unknown argument ${a}`);
  }
  return out;
}
function readEnvFile(file) {
  const vars = {};
  for (const line of readFileSync(file, 'utf8').replace(/^﻿/, '').split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && !line.trim().startsWith('#')) vars[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return vars;
}
const uuid = (key) => {
  const h = createHash('sha1').update(`demo-story:${key}`).digest();
  h[6] = (h[6] & 0x0f) | 0x50;
  h[8] = (h[8] & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString('hex');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20, 32)}`;
};
function h32(a, b) {
  let h = (Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263) + SEED) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
const smooth = (x, a, b) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
/** Slow value noise in [-1, 1], one random value per 20 minutes, smoothly blended. */
function slow(seed, tMs) {
  const k = Math.floor(tMs / (20 * MIN));
  const f = smooth(tMs / (20 * MIN) - k, 0, 1);
  const a = h32(seed, k) * 2 - 1;
  const b = h32(seed, k + 1) * 2 - 1;
  return a + (b - a) * f;
}
const jitter = (seed, tMs) => h32(seed + 977, Math.floor(tMs / MIN)) * 2 - 1;
const localMidnight = (ms) => Math.floor((ms + PKT) / DAY) * DAY - PKT;
const dowOf = (ms) => (Math.floor((ms + PKT) / DAY) + 4) % 7; // 0 = Sunday
const hourOf = (ms) => (((ms + PKT) % DAY) + DAY) % DAY / HOUR;
const pad = (n) => String(n).padStart(2, '0');
const fmt = (ms) => {
  const d = new Date(ms + PKT);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} PKT`;
};

// ---------------------------------------------------------------------------------------------- the story clock
/** Story events anchored to the end time, so the story is always "recent" (peak day, voltage dip, comm gap). */
function storyEvents(endMs) {
  const today = localMidnight(endMs);
  let peakDay = today - 2 * DAY;
  for (let k = 2; k < 14; k++) {
    const d = today - k * DAY;
    if (dowOf(d) >= 1 && dowOf(d) <= 4) {
      peakDay = d;
      break;
    }
  }
  const yesterday = today - DAY;
  return {
    surge: { from: peakDay + 14 * HOUR + 5 * MIN, to: peakDay + 14 * HOUR + 35 * MIN },
    sag: { from: today - 2 * DAY + 10 * HOUR + 12 * MIN, to: today - 2 * DAY + 10 * HOUR + 15 * MIN },
    gap: { from: yesterday + 9 * HOUR + 20 * MIN, to: yesterday + 12 * HOUR + 40 * MIN },
    pfPast: { from: today - 4 * DAY + 16 * HOUR, to: today - 4 * DAY + 16 * HOUR + 40 * MIN },
    pfNow: { from: endMs - 18 * MIN, to: Infinity },
  };
}

// ---------------------------------------------------------------------------------------------- the load model
/** Share of a working day, 0..1: ramps up at 06:00-07:00, lunch dip, ramps down 21:30-23:00. */
function dayMask(h) {
  const lunch = smooth(h, 13, 13.25) * (1 - smooth(h, 13.75, 14));
  return smooth(h, 5.5, 7) * (1 - smooth(h, 21.5, 23)) * (1 - 0.22 * lunch);
}
function feederKw(m, idx, t, ev) {
  const h = hourOf(t);
  const dow = dowOf(t);
  const week = dow === 0 ? 0.45 : dow === 6 ? 0.85 : 1;
  const sg = slow(idx * 31 + 1, t);
  const jt = jitter(idx * 31 + 2, t);
  const surge = smooth(t, ev.surge.from, ev.surge.from + 5 * MIN) * (1 - smooth(t, ev.surge.to - 5 * MIN, ev.surge.to));
  let f;
  switch (m.kind) {
    case 'shift':
      f = (m.night + (1 - m.night) * dayMask(h)) * week * (1 + 0.04 * sg) * (1 + 0.18 * surge);
      break;
    case 'compressor': {
      const cycle = 1 + 0.1 * Math.sin((t / MIN) * (2 * Math.PI / 7));
      f = (m.night + (1 - m.night) * dayMask(h)) * week * cycle * (1 + 0.03 * sg) * (1 + 0.25 * surge);
      break;
    }
    case 'hvac': {
      const heat = Math.max(0, Math.cos(((h - 15) / 24) * 2 * Math.PI));
      f = (0.2 + 0.8 * heat ** 1.5) * (dow === 0 ? 0.7 : 1) * (1 + 0.05 * sg) * (1 + 0.2 * surge);
      break;
    }
    case 'lighting':
      f = (0.35 + 0.65 * (1 - dayMask(h) * 0.55)) * (dow === 0 ? 0.8 : 1) * (1 + 0.01 * sg);
      break;
    case 'pump':
      f = (0.65 + 0.35 * Math.sin((t / MIN) * (2 * Math.PI / 30))) * (1 + 0.03 * sg);
      break;
    default: // warehouse
      f = (0.15 + 0.85 * smooth(h, 6.5, 8) * (1 - smooth(h, 18, 19.5))) * (dow === 0 ? 0.3 : dow === 6 ? 0.6 : 1) * (1 + 0.04 * sg);
  }
  // a little day-to-day variation (plus or minus 3 %), so the daily bars are not all the same
  const dayVar = 1 + 0.03 * (h32(idx * 31 + 3, Math.floor((t + PKT) / DAY)) * 2 - 1);
  return Math.max(0.5, m.kw * f * dayVar * (1 + 0.012 * jt));
}
function feederPf(m, idx, t, ev) {
  let pf = m.pf + 0.012 * slow(idx * 31 + 5, t);
  if (m.id === COMPRESSOR) {
    for (const w of [ev.pfPast, ev.pfNow]) {
      if (t >= w.from && t < w.to) pf = 0.8 + 0.01 * slow(99, t);
    }
  }
  return Math.min(0.99, Math.max(0.5, pf));
}

/** All instantaneous values of one minute (the minute starting at t). Pure and deterministic. */
function modelAt(t, ev) {
  const feeders = {};
  let sumP = 0;
  let sumQ = 0;
  FEEDERS.forEach((m, i) => {
    const p = feederKw(m, i + 1, t, ev);
    const pf = feederPf(m, i + 1, t, ev);
    const q = p * Math.tan(Math.acos(pf));
    feeders[m.id] = { p, pf, q, s: p / pf };
    sumP += p;
    sumQ += q;
  });
  const p1 = sumP * STORY.lossFactor + STORY.fixedLossKw + 1.2 * jitter(7, t);
  // 0.02, not more: while the Compressors run at a low power factor the incomer must stay above 0.9, or the API raises a
  // second live alarm on it and the demo has two alarms to acknowledge instead of one.
  const q1 = sumQ * 1.02 + 0.02 * p1;
  const s1 = Math.hypot(p1, q1);
  const amps = (s) => (s * 1000) / (Math.sqrt(3) * 400);
  const sagK = t >= ev.sag.from && t < ev.sag.to ? Math.floor((t - ev.sag.from) / MIN) : -1;
  const sagV = [206, 204, 209][sagK] ?? null;
  const vBase = 230.4 - 0.0045 * p1 + 0.6 * slow(11, t) + 0.2 * jitter(12, t);
  const vn = (k, off) => {
    let v = vBase + off + 0.15 * jitter(20 + k, t);
    if (sagV !== null) v = k === 1 ? sagV : v - 6;
    return v;
  };
  const van = vn(0, -0.4);
  const vbn = vn(1, 0.3);
  const vcn = vn(2, 0.1);
  const incomer = {
    p: p1,
    pf: p1 / s1,
    q: q1,
    s: s1,
    i: amps(s1),
    van,
    vbn,
    vcn,
    vavg: (van + vbn + vcn) / 3,
    freq: 50 + 0.04 * slow(13, t) + 0.008 * jitter(14, t),
  };
  for (const m of FEEDERS) feeders[m.id].i = amps(feeders[m.id].s);
  return { feeders, incomer };
}
/** Tag values (key -> value) of one meter for one minute, plus its power in kW. */
function tagValues(m, mod, demand) {
  if (m.incomer) {
    const x = mod.incomer;
    return {
      p: x.p,
      v: {
        p_total: x.p,
        p_dmd_present: demand,
        q_total: x.q,
        s_total: x.s,
        pf_total: x.pf,
        i_avg: x.i,
        v_an: x.van,
        v_bn: x.vbn,
        v_cn: x.vcn,
        v_ln_avg: x.vavg,
        freq: x.freq,
      },
    };
  }
  const x = mod.feeders[m.id];
  return { p: x.p, v: { p_total: x.p, p_dmd_present: demand, pf_total: x.pf, i_avg: x.i } };
}
/** Spread of the minute (min and max around the average) per tag, so the 1-minute rows look like real aggregates. */
const SPREAD = { p_total: 0.012, p_dmd_present: 0.004, q_total: 0.012, s_total: 0.012, pf_total: 0.004, i_avg: 0.012, freq: 0.0002 };
function minMax(key, avg) {
  if (key.startsWith('v_')) return [avg - 0.35, avg + 0.35];
  const s = SPREAD[key] ?? 0.01;
  if (key === 'pf_total') return [Math.max(0, avg - s), Math.min(1, avg + s)];
  return [avg * (1 - s), avg * (1 + s)];
}

// ---------------------------------------------------------------------------------------------- the generator
class Generator {
  constructor(startMs, ev) {
    this.start = startMs;
    this.ev = ev;
    this.ring = new Map(METERS.map((m) => [m.id, []])); // last 15 minutes of kW per meter, for the demand register
    this.cum = new Map(METERS.map((m) => [m.id, m.base]));
    this.next = 0; // next minute index to generate
    this.pArr = new Map(METERS.map((m) => [m.id, []]));
  }
  inGap(m, t) {
    return m.id === COMPRESSOR && t >= this.ev.gap.from && t < this.ev.gap.to;
  }
  /** Rows of minute `mi`: { counter, s1m, raw } as arrays of [meterId, key, ms, ...]. */
  step(mi, withRaw) {
    const t = this.start + mi * MIN;
    const mod = modelAt(t, this.ev);
    const rows = { counter: [], s1m: [], raw: [] };
    for (const m of METERS) {
      const ring = this.ring.get(m.id);
      const first = tagValues(m, mod, 0);
      ring.push(first.p);
      if (ring.length > 15) ring.shift();
      const demand = ring.reduce((a, b) => a + b, 0) / ring.length;
      const { p, v } = tagValues(m, mod, demand);
      this.pArr.get(m.id).push(p);
      const e = this.cum.get(m.id);
      if (!this.inGap(m, t)) {
        rows.counter.push([m.id, COUNTER[0], t, Math.round(e)]);
        for (const [key] of m.incomer ? INCOMER_TAGS : FEEDER_TAGS) {
          const avg = v[key];
          const [lo, hi] = minMax(key, avg);
          rows.s1m.push([m.id, key, t, avg, lo, hi]);
          if (withRaw) rows.raw.push([m.id, key, t, avg]);
        }
      }
      this.cum.set(m.id, e + (p * 1000) / 60); // kW for one minute, in Wh (counter value of the next minute)
    }
    this.next = mi + 1;
    return rows;
  }
}

// ---------------------------------------------------------------------------------------------- database
const CHUNK = 40_000;
async function insertCounter(db, tagId, rows) {
  for (let i = 0; i < rows.length; i += CHUNK) {
    const part = rows.slice(i, i + CHUNK);
    await db.query(
      `INSERT INTO counter_reading (time, tag_id, value, quality)
       SELECT to_timestamp(t / 1000.0), i, v::numeric, 0
         FROM unnest($1::int[], $2::float8[], $3::text[]) AS u(i, t, v)
       ON CONFLICT (tag_id, time) DO NOTHING`,
      [part.map((r) => tagId.get(`${r[0]}/${r[1]}`)), part.map((r) => r[2]), part.map((r) => String(r[3]))],
    );
  }
}
async function insertS1m(db, tagId, rows) {
  for (let i = 0; i < rows.length; i += CHUNK) {
    const part = rows.slice(i, i + CHUNK);
    await db.query(
      `INSERT INTO sample_1m (bucket, tag_id, avg, min, max, n_good, n_total, quality)
       SELECT to_timestamp(t / 1000.0), i, a, lo, hi, 12, 12, 0
         FROM unnest($1::int[], $2::float8[], $3::float8[], $4::float8[], $5::float8[]) AS u(i, t, a, lo, hi)
       ON CONFLICT (tag_id, bucket) DO NOTHING`,
      [
        part.map((r) => tagId.get(`${r[0]}/${r[1]}`)),
        part.map((r) => r[2]),
        part.map((r) => r[3]),
        part.map((r) => r[4]),
        part.map((r) => r[5]),
      ],
    );
  }
}
async function insertRaw(db, tagId, rows) {
  for (let i = 0; i < rows.length; i += CHUNK) {
    const part = rows.slice(i, i + CHUNK);
    await db.query(
      `INSERT INTO sample (time, tag_id, value, quality)
       SELECT to_timestamp(t / 1000.0), i, v, 0
         FROM unnest($1::int[], $2::float8[], $3::float8[]) AS u(i, t, v)
       ON CONFLICT (tag_id, time) DO NOTHING`,
      [part.map((r) => tagId.get(`${r[0]}/${r[1]}`)), part.map((r) => r[2]), part.map((r) => r[3])],
    );
  }
}

function findRuns(times, pred) {
  const runs = [];
  let cur = null;
  times.forEach((t, i) => {
    const hit = pred(i);
    if (hit && !cur) cur = { from: t, i0: i, i1: i };
    else if (hit && cur) cur.i1 = i;
    else if (!hit && cur) {
      runs.push(cur);
      cur = null;
    }
  });
  if (cur) runs.push({ ...cur, open: true });
  return runs;
}

function hierarchyDoc() {
  const n = (id, parentId, kind, name, extra = {}) => ({ id, parentId, kind, name, ...extra });
  const mtr = (id, parent, name, dev, icon) => n(id, parent, 'meter', name, { deviceId: dev, icon });
  // The incomer sits directly under the site (owner answer 141): the site voltage and power factor charts read the
  // Total meter that is a direct child. It measures the site's total (isTotal), so the balance shows incomer minus the
  // feeders as the loss.
  return {
    nodes: [
      n('site', null, 'site', STORY.siteName),
      { ...mtr('incomer', 'site', 'Main incomer', 'dm-01', 'building'), isTotal: true },
      n('production', 'site', 'area', 'Production'),
      n('utilities', 'site', 'area', 'Utilities'),
      n('warehouse', 'site', 'area', 'Warehouse'),
      mtr('line-1', 'production', 'Production Line 1', 'dm-02', 'motor'),
      mtr('line-2', 'production', 'Production Line 2', 'dm-03', 'motor'),
      mtr('compressors', 'production', 'Compressors', 'dm-04', 'process'),
      mtr('hvac', 'utilities', 'HVAC', 'dm-05', 'fan'),
      mtr('lighting', 'utilities', 'Lighting', 'dm-06', 'lighting'),
      mtr('pumps', 'utilities', 'Water Pumps', 'dm-07', 'pump'),
      mtr('warehouse-load', 'warehouse', 'Warehouse', 'dm-08', 'building'),
    ],
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(args.site)) fail('--site must be lowercase letters, digits and dashes');
  if (!Number.isInteger(args.days) || args.days < 7 || args.days > 90) fail('--days must be a whole number from 7 to 90');
  if (args.follow && !(Number.isInteger(args.livePort) && args.livePort >= 1 && args.livePort <= 65535)) {
    fail('--live-port must be a whole number from 1 to 65535');
  }
  let dsn = process.env.DATABASE_URL;
  if (args.dsnFile) {
    // A file that was named must carry the DSN: never fall back to whatever DATABASE_URL the shell happens to hold.
    try {
      dsn = readEnvFile(args.dsnFile).DATABASE_URL;
    } catch (e) {
      fail(`cannot read the DSN file: ${e.code ?? 'error'}`);
    }
    if (!dsn) fail('the DSN file has no DATABASE_URL= line');
  }
  if (!dsn) fail('no DATABASE_URL: give --dsn-file <file> (a line DATABASE_URL=postgres://...) or set it in the environment');
  let dbName;
  try {
    dbName = decodeURIComponent(new URL(dsn).pathname.replace(/^\//, ''));
  } catch {
    fail('DATABASE_URL is not a valid URL');
  }
  if (!dbName) fail('DATABASE_URL names no database');
  if (args.confirmDb !== dbName) {
    fail(`--confirm-db must be given and must equal the database in the DSN (that database is "${dbName}"). Nothing was written.`);
  }

  const endMs = args.end ? Date.parse(args.end) : Math.floor(Date.now() / MIN) * MIN;
  if (!Number.isFinite(endMs)) fail('--end is not a valid time');
  if (Math.abs(endMs - Date.now()) > MAX_END_OFFSET_DAYS * DAY) {
    fail(`--end is more than ${MAX_END_OFFSET_DAYS} days from now (past or future). Use a time inside that range. Nothing was written.`);
  }
  const end = Math.floor(endMs / MIN) * MIN;
  const start = localMidnight(end - args.days * DAY);
  const total = (end - start) / MIN;
  const ev = storyEvents(end);

  const db = new Client({ connectionString: dsn });
  await db.connect();
  const log = (s) => console.log(s);
  try {
    const v = await db.query('SELECT version, dirty FROM schema_migrations');
    if (v.rows.length !== 1 || v.rows[0].dirty || Number(v.rows[0].version) < 16) {
      fail('the database schema is not at version 16 or newer (run db/scripts/apply-migrations.ps1 up first)');
    }
    if (Number(v.rows[0].version) > KNOWN_SCHEMA_VERSION) {
      console.log(`Note: the database schema is version ${v.rows[0].version}; this script needs version ${KNOWN_SCHEMA_VERSION} or newer and was written against ${KNOWN_SCHEMA_VERSION}. Newer migrations are expected.`);
    }
    // One copy at a time: a second copy would wipe and rewrite rows the first one is still writing.
    const lock = await db.query('SELECT pg_try_advisory_lock($1) AS ok', [ADVISORY_LOCK_KEY]);
    if (!lock.rows[0].ok) fail('another copy of this script is running against this database. Nothing was written.');
    // Demo-only guard (owner answers 135 and 138): the energy recompute, the tariff and the alarm clean-up below are not
    // safe beside real data, so a database with ANY site or meter this script did not create is refused before a write.
    const foreignSites = await db.query(
      `SELECT id FROM site s WHERE NOT EXISTS (SELECT 1 FROM app.site_setting m WHERE m.site_id = s.id AND m.key = $1) ORDER BY id`,
      [MARKER_KEY],
    );
    if (foreignSites.rowCount > 0) {
      fail(`this database holds a site the script did not create ("${foreignSites.rows[0].id}"). Use a database that is only for the demo. Nothing was written.`);
    }
    const foreignDevices = await db.query(`SELECT id FROM device WHERE id NOT LIKE 'dm-%' ORDER BY id`);
    if (foreignDevices.rowCount > 0) {
      fail(`this database holds a meter the script did not create ("${foreignDevices.rows[0].id}"). Use a database that is only for the demo. Nothing was written.`);
    }
    const clash = await db.query(`SELECT id FROM device WHERE site_id <> $1`, [args.site]);
    if (clash.rowCount > 0) fail('meter ids dm-NN already belong to another site; pick another --site or database');

    // The live-feed port is checked BEFORE any data is rewritten: if it is taken (a real collector, a second copy) we stop here.
    // The feed is then served right away with the story model's values for this moment (hold-over, refreshed every 5 s) while the
    // data is rewritten, so an API that is connected sees all 8 meters online and never an empty feed. An empty or missing feed
    // makes the API raise a comm-loss alarm per meter and a data-health alarm, and a feed that goes away and comes back makes it
    // raise a short comm-loss alarm per meter when it returns. Follow mode replaces the hold-over values with real readings.
    const live = args.follow ? await startLive(args.livePort) : null;
    let holdOver = null;
    if (live) {
      await live.open();
      const hold = () => {
        const t = Date.now();
        const mod = modelAt(Math.floor(t / MIN) * MIN, ev);
        for (const m of METERS) {
          const pNow = m.incomer ? mod.incomer.p : mod.feeders[m.id].p;
          const { v } = tagValues(m, mod, pNow);
          for (const [key] of m.incomer ? INCOMER_TAGS : FEEDER_TAGS) live.setLive(m.id, key, v[key], t);
        }
      };
      hold();
      holdOver = setInterval(hold, 5000);
    }

    log(`Database "${dbName}", site "${args.site}": ${args.days} days, ${fmt(start)} to ${fmt(end)} (${total} minutes)`);

    // Tariff versions (migration 0019): from then on the API reads app.tariff_version, so the seed must write and compare
    // version 1 there. A database with more than one version is never changed by --overwrite-tariff: refuse before
    // anything is written.
    const versionsTable = (await db.query("SELECT to_regclass('app.tariff_version') AS t")).rows[0].t !== null;
    if (versionsTable && args.overwriteTariff) {
      const n = Number((await db.query('SELECT count(*) AS n FROM app.tariff_version')).rows[0].n);
      if (n > 1) {
        throw new Error(
          `--overwrite-tariff refused: this database has ${n} tariff versions. The seed only replaces a single tariff. Delete the extra versions in Setup > Tariff (as an administrator) first, or leave the tariff as it is.`,
        );
      }
    }

    // --- generate in memory (chunks are written inside one transaction)
    const gen = new Generator(start, ev);
    await db.query('BEGIN');
    await db.query(
      `INSERT INTO site (id, name) VALUES ($1, $2) ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name`,
      [args.site, STORY.siteName],
    );
    await db.query(
      `INSERT INTO app.site_setting (site_id, key, value) VALUES ($1, $2, '{"v": true}'::jsonb) ON CONFLICT (site_id, key) DO NOTHING`,
      [args.site, MARKER_KEY],
    );
    for (const m of METERS) {
      await db.query(
        `INSERT INTO device (id, site_id, name, template, unit_id, connection, enabled, meta)
         VALUES ($1, $2, $3, 'schneider_pm5500', $4, 'demo-line', true, '{"demo": true}'::jsonb)
         ON CONFLICT (id) DO UPDATE SET site_id = EXCLUDED.site_id, name = EXCLUDED.name, enabled = true, meta = EXCLUDED.meta`,
        [m.id, args.site, m.name, m.unit],
      );
      for (const [key, unit] of [...(m.incomer ? INCOMER_TAGS : FEEDER_TAGS), COUNTER]) {
        await db.query(
          `INSERT INTO tag (device_id, key, unit, is_counter) VALUES ($1, $2, $3, $4)
           ON CONFLICT (device_id, key) DO UPDATE SET unit = EXCLUDED.unit, is_counter = EXCLUDED.is_counter`,
          [m.id, key, unit, key === COUNTER[0]],
        );
      }
    }
    // Migration 0022 stamps enabled_at = now() on insert, and Data Health counts a meter only from then: without this the
    // story's history (yesterday's communication gap included) has no availability figure.
    const hasEnabledAt = await db.query(
      `SELECT 1 FROM information_schema.columns WHERE table_name = 'device' AND column_name = 'enabled_at'`,
    );
    if (hasEnabledAt.rowCount > 0) {
      await db.query(`UPDATE device SET enabled_at = to_timestamp($1 / 1000.0) WHERE id LIKE 'dm-%'`, [start]);
    }
    const tagRows = await db.query(`SELECT id, device_id, key FROM tag WHERE device_id LIKE 'dm-%'`);
    const tagId = new Map(tagRows.rows.map((r) => [`${r.device_id}/${r.key}`, r.id]));
    const ids = tagRows.rows.map((r) => r.id);

    // --- wipe the demo rows of these meters (this is what makes a second run give the same data)
    // earliest AND latest demo row of an earlier run: the aggregate refresh below must cover days that fall out of the new
    // window at either end (the aggregates are materialized_only, so stale buckets would otherwise stay), in whole local days.
    const old = await db.query(
      `SELECT extract(epoch FROM least((SELECT min(time) FROM counter_reading WHERE tag_id = ANY($1)), (SELECT min(bucket) FROM sample_1m WHERE tag_id = ANY($1)))) * 1000 AS lo,
              extract(epoch FROM greatest((SELECT max(time) FROM counter_reading WHERE tag_id = ANY($1)), (SELECT max(bucket) FROM sample_1m WHERE tag_id = ANY($1)),
                                          (SELECT max(bucket) FROM energy_1m WHERE tag_id = ANY($1)))) * 1000 AS hi`,
      [ids],
    );
    const oldLo = old.rows[0].lo === null ? start : Number(old.rows[0].lo);
    const oldHi = old.rows[0].hi === null ? end : Number(old.rows[0].hi);
    const refreshFrom = localMidnight(Math.min(start, oldLo));
    const refreshTo = localMidnight(Math.max(end + MIN, oldHi + MIN)) + 2 * DAY; // next local midnight plus one day
    await db.query('DELETE FROM energy_1m WHERE tag_id = ANY($1)', [ids]);
    await db.query('DELETE FROM counter_reading WHERE tag_id = ANY($1)', [ids]);
    await db.query('DELETE FROM sample_1m WHERE tag_id = ANY($1)', [ids]);
    await db.query('DELETE FROM sample WHERE tag_id = ANY($1)', [ids]);
    await db.query(`DELETE FROM event WHERE device_id LIKE 'dm-%' OR detail->>'seed' = 'demo-story'`);
    // Every alarm of the demo site goes, the API's own rows from earlier sessions too, so that only acknowledged story
    // alarms are in the past (owner answer 142). The one kept is the live power factor alarm that nobody has
    // acknowledged: a running API holds it in memory and would not raise it again. Transitions go with the alarm.
    await db.query(
      `DELETE FROM app.alarm WHERE site_id = $1
          AND NOT (state = 'active' AND acknowledged_at IS NULL AND kind IN ('power_factor', 'pf_min') AND device_id = $2)`,
      [args.site, COMPRESSOR],
    );
    await db.query(
      `DELETE FROM app.incident i WHERE i.site_id = $1
          AND NOT EXISTS (SELECT 1 FROM app.alarm a WHERE a.incident_id = i.id)`,
      [args.site],
    );

    // --- the minutes
    const rawFrom = Math.max(start, end - DAY);
    const chunkMin = 2880;
    const demandOf = new Map(); // meter -> array of demand values, for the summary
    for (let mi = 0; mi < total; ) {
      const buf = { counter: [], s1m: [], raw: [] };
      const stop = Math.min(total, mi + chunkMin);
      for (; mi < stop; mi++) {
        const r = gen.step(mi, start + mi * MIN >= rawFrom);
        buf.counter.push(...r.counter);
        buf.s1m.push(...r.s1m);
        buf.raw.push(...r.raw);
      }
      await insertCounter(db, tagId, buf.counter);
      await insertS1m(db, tagId, buf.s1m);
      await insertRaw(db, tagId, buf.raw);
      process.stdout.write(`\r  minutes written: ${mi} / ${total}`);
    }
    process.stdout.write('\n');

    // --- the story from the numbers: peak, runs of low voltage / low power factor
    const times = Array.from({ length: total }, (_, i) => start + i * MIN);
    const p1 = gen.pArr.get('dm-01');
    const demand1 = p1.map((_, i) => {
      let s = 0;
      let c = 0;
      for (let k = Math.max(0, i - 14); k <= i; k++) {
        s += p1[k];
        c++;
      }
      return s / c;
    });
    demandOf.set('dm-01', demand1);
    const mdi = STORY.contractMdiKw;
    const runs = {
      demand: findRuns(times, (i) => (demand1[i] / mdi) * 100 >= STORY.mdiAlarmPct),
    };
    const alarms = [];
    const trans = [];
    const addAlarm = (a) => {
      const id = uuid(`${args.site}:alarm:${a.key}`);
      alarms.push({ ...a, id });
      trans.push({ alarmId: id, time: a.startedAt, kind: 'pickup', value: a.firstValue, actor: null, note: null });
      if (a.ackAt) trans.push({ alarmId: id, time: a.ackAt, kind: 'ack', value: null, actor: a.ackBy, note: a.ackNote });
      if (a.clearedAt) trans.push({ alarmId: id, time: a.clearedAt, kind: 'dropout', value: a.lastValue, actor: null, note: null });
    };
    for (const r of runs.demand) {
      const slice = demand1.slice(r.i0, r.i1 + 1);
      const peak = Math.max(...slice);
      addAlarm({
        key: `mdi-${r.from}`,
        kind: 'demand_mdi',
        device: 'dm-01',
        priority: 'medium',
        level: 'hi',
        category: 'energy',
        startedAt: r.from,
        clearedAt: r.open ? null : times[r.i1] + 4 * MIN,
        peak: (peak / mdi) * 100,
        firstValue: (slice[0] / mdi) * 100,
        lastValue: (slice[slice.length - 1] / mdi) * 100,
        threshold: STORY.mdiAlarmPct,
        unit: '%',
        tagKey: 'p_dmd_present',
        direction: 'high',
        ruleName: 'Demand vs contract MDI',
        detail: { contractMdiKw: mdi, peakKw: Math.round(peak) },
        ackAt: times[r.i1] + 6 * MIN,
        ackBy: 'Demo operator',
        ackNote: 'Peak noted, loads were staggered afterwards (demo note).',
      });
    }
    // voltage dip: from the incomer's own 1-minute values
    {
      const sagI = [];
      for (let t = ev.sag.from; t < ev.sag.to; t += MIN) sagI.push(Math.floor((t - start) / MIN));
      if (sagI.every((i) => i >= 0 && i < total)) {
        const vals = sagI.map((i) => modelAt(times[i], ev).incomer.vbn);
        addAlarm({
          key: 'sag',
          kind: 'voltage_ln',
          device: 'dm-01',
          priority: 'high',
          level: 'lo',
          category: 'power_quality',
          startedAt: ev.sag.from,
          clearedAt: ev.sag.to + MIN,
          peak: Math.min(...vals),
          firstValue: vals[0],
          lastValue: vals[vals.length - 1],
          threshold: STORY.voltageLowSetpoint,
          unit: 'V',
          tagKey: 'v_bn',
          direction: 'low',
          ruleName: 'Phase voltage',
          phase: 'L2',
          detail: { nominal: STORY.voltageNominal, phase: 'L2' },
          ackAt: ev.sag.to + 4 * MIN,
          ackBy: 'Demo operator',
          ackNote: 'Short dip on one phase, no action needed (demo note).',
        });
      }
    }
    // power factor of the compressors: one past run. The run that is still open at the end is NOT written as an alarm:
    // the API alarm engine raises it itself from the live feed (follow mode), so it is never doubled.
    for (const [key, w] of [['pf-past', ev.pfPast]]) {
      const a = Math.floor((w.from - start) / MIN);
      if (a < 0 || a >= total) continue;
      const open = w.to === Infinity;
      const b = open ? total - 1 : Math.floor((w.to - start) / MIN) - 1;
      const vals = [];
      for (let i = a; i <= b; i++) vals.push(modelAt(times[i], ev).feeders[COMPRESSOR].pf);
      addAlarm({
        key,
        kind: 'power_factor',
        device: COMPRESSOR,
        priority: 'low',
        level: '',
        category: 'power_quality',
        startedAt: w.from,
        clearedAt: open ? null : w.to + 2 * MIN,
        peak: Math.min(...vals),
        firstValue: vals[0],
        lastValue: vals[vals.length - 1],
        threshold: STORY.pfAlarmMin,
        unit: '',
        tagKey: 'pf_total',
        direction: 'low',
        ruleName: 'Power factor',
        detail: {},
        ackAt: w.to + 7 * MIN,
        ackBy: 'Demo operator',
        ackNote: 'Compressor power factor to be checked (demo note).',
      });
    }
    // communication loss of the compressors meter
    addAlarm({
      key: 'comm',
      kind: 'comm_loss',
      device: COMPRESSOR,
      priority: 'high',
      level: '',
      category: 'system_health',
      startedAt: ev.gap.from + 10_000,
      clearedAt: ev.gap.to,
      peak: null,
      firstValue: null,
      lastValue: null,
      threshold: null,
      unit: '',
      tagKey: null,
      direction: 'lost',
      ruleName: 'Communication loss',
      detail: {},
      ackAt: ev.gap.to + 5 * MIN,
      ackBy: 'Demo operator',
      ackNote: 'Meter was back by itself; cable checked (demo note).',
    });
    for (const a of alarms) {
      await db.query(
        `INSERT INTO app.alarm (id, site_id, rule_id, kind, device_id, priority, state, started_at, cleared_at, peak_value,
                last_value, threshold, unit, tag_key, direction, detail, acknowledged_at, acknowledged_by, ack_note, level,
                category, rule_revision, extreme_value, extreme_at, extreme_phase, last_pickup_at)
         VALUES ($1, $2, NULL, $3, $4, $5, $6, to_timestamp($7 / 1000.0), to_timestamp($8::float8 / 1000.0), $9, $10, $11, $12, $13, $14,
                 $15::jsonb, to_timestamp($16::float8 / 1000.0), $17, $18, $19, $20, 0, $9, to_timestamp($7 / 1000.0), $21, to_timestamp($7 / 1000.0))`,
        [
          a.id,
          args.site,
          a.kind,
          a.device,
          a.priority,
          a.clearedAt ? 'cleared' : 'active',
          a.startedAt,
          a.clearedAt ?? null,
          a.peak,
          a.lastValue,
          a.threshold,
          a.unit,
          a.tagKey,
          a.direction,
          JSON.stringify({ ruleName: a.ruleName, seed: 'demo-story', ...a.detail }),
          a.ackAt ?? null,
          a.ackBy ?? null,
          a.ackNote ?? null,
          a.level,
          a.category,
          a.phase ?? null,
        ],
      );
    }
    for (const x of trans) {
      await db.query(
        `INSERT INTO app.alarm_transition (alarm_id, site_id, time, kind, value, actor_name, note)
         VALUES ($1, $2, to_timestamp($3 / 1000.0), $4, $5, $6, $7)`,
        [x.alarmId, args.site, x.time, x.kind, x.value, x.actor, x.note],
      );
    }
    // events
    const events = [
      { t: start + 2 * HOUR, dev: null, kind: 'service_start', detail: { seed: 'demo-story', note: 'demo data' } },
      { t: ev.gap.from, dev: COMPRESSOR, kind: 'comm_fail', detail: { seed: 'demo-story' } },
      { t: ev.gap.to, dev: COMPRESSOR, kind: 'comm_restored', detail: { seed: 'demo-story' } },
    ];
    for (const e of events) {
      await db.query(
        `INSERT INTO event (id, time, device_id, kind, detail) VALUES ($1, to_timestamp($2 / 1000.0), $3, $4, $5::jsonb)`,
        [uuid(`${args.site}:event:${e.kind}:${e.t}`), e.t, e.dev, e.kind, JSON.stringify(e.detail)],
      );
    }
    // tariff (system setting, shared by the whole database): written only when none exists, or with --overwrite-tariff.
    // Validated with the API's own schema and audited like PUT /settings/tariff (tariff_update).
    const tariff = TariffDocSchema.parse(STORY.tariff);
    // With the versions table the tariff of the database is version 1 (what the API reads); tariff_doc is kept in step
    // as the API's old single save does. Without the table (schema before 0019) the setting is the tariff.
    const setting = await db.query("SELECT value FROM app.system_setting WHERE key = 'tariff_doc'");
    const versions = versionsTable
      ? await db.query('SELECT id, rates FROM app.tariff_version ORDER BY effective_from ASC NULLS FIRST')
      : null;
    const had = versionsTable ? versions.rowCount > 0 : setting.rowCount > 0;
    if (!had || args.overwriteTariff) {
      const before = versionsTable ? (versions.rows[0]?.rates ?? null) : (setting.rows[0]?.value?.v ?? null);
      await db.query(
        `INSERT INTO app.system_setting (key, value, updated_by) VALUES ('tariff_doc', $1::jsonb, 'seed-demo-story')
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [JSON.stringify({ v: tariff })],
      );
      if (versionsTable) {
        if (versions.rowCount === 0) {
          await db.query(
            `INSERT INTO app.tariff_version (id, effective_from, rates, created_at, created_by, updated_at, updated_by)
             VALUES (gen_random_uuid(), NULL, $1::jsonb, now(), 'seed-demo-story', now(), 'seed-demo-story')`,
            [JSON.stringify(tariff)],
          );
        } else {
          await db.query(
            `UPDATE app.tariff_version SET rates = $2::jsonb, updated_at = now(), updated_by = 'seed-demo-story' WHERE id = $1`,
            [versions.rows[0].id, JSON.stringify(tariff)],
          );
        }
      }
      await db.query(
        `INSERT INTO app.audit_event (action, actor_name, target_type, target_id, detail)
         VALUES ('tariff_update', 'seed-demo-story', 'system_setting', 'tariff_doc', $1::jsonb)`,
        [JSON.stringify({ before, after: tariff })],
      );
    } else {
      const cur = versionsTable ? { rows: [{ value: { v: versions.rows[0].rates } }] } : setting;
      const canon = (v) => JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x));
      const same = canon(cur.rows[0].value?.v) === canon(tariff);
      log(same ? 'The tariff in this database is already the story tariff.' : 'A different tariff already exists in this database and is kept (use --overwrite-tariff to replace it).');
    }
    await db.query('COMMIT');

    // --- derived data (outside the transaction: aggregate refresh cannot run inside one)
    // NOTE: ems_compute_energy has no meter filter: it recomputes interval energy of EVERY counter meter in this window.
    log('Computing interval energy (all counter meters of the database, story window) ...');
    for (let t = start; t < end + MIN; t += 7 * DAY) {
      await db.query('SELECT ems_compute_energy(to_timestamp($1 / 1000.0), to_timestamp($2 / 1000.0))', [t, Math.min(t + 7 * DAY, end + MIN)]);
    }
    log('Refreshing aggregates ...');
    for (const cagg of ['energy_1h', 'energy_1d', 'sample_1h', 'sample_1d']) {
      await db.query(`CALL refresh_continuous_aggregate('${cagg}', to_timestamp($1 / 1000.0), to_timestamp($2 / 1000.0))`, [refreshFrom, refreshTo]);
    }
    await db.query('ANALYZE tag; ANALYZE device;');

    // --- hierarchy and site settings through the API CLI (validated and audited like the screens)
    await applyHierarchyAndSettings(db, dsn, args.site);

    // --- summary
    const energy = (id) => (gen.pArr.get(id).reduce((a, b) => a + b, 0) / 60) | 0;
    const feederKwh = FEEDERS.reduce((a, m) => a + energy(m.id), 0);
    const incKwh = energy('dm-01');
    const peak = Math.max(...demand1);
    const peakAt = times[demand1.indexOf(peak)];
    log('');
    log('Story summary');
    log(`  incomer energy ${incKwh.toLocaleString('en')} kWh, feeders ${feederKwh.toLocaleString('en')} kWh, loss ${(((incKwh - feederKwh) / incKwh) * 100).toFixed(1)} %`);
    log(`  highest 15-minute demand ${peak.toFixed(0)} kW (${((peak / mdi) * 100).toFixed(1)} % of the contract ${mdi} kW) at ${fmt(peakAt)}`);
    log(`  communication gap (Compressors): ${fmt(ev.gap.from)} to ${fmt(ev.gap.to)}`);
    log(`  voltage dip (incomer): ${fmt(ev.sag.from)}; alarms written: ${alarms.length} (${alarms.filter((a) => !a.clearedAt).length} active)`);

    if (holdOver) clearInterval(holdOver);
    if (live) await follow(db, tagId, gen, start, ev, live);
  } catch (e) {
    try {
      await db.query('ROLLBACK');
    } catch {
      /* no open transaction */
    }
    throw e;
  } finally {
    await db.end().catch(() => {});
  }
}

async function applyHierarchyAndSettings(db, dsn, site) {
  const want = hierarchyDoc().nodes;
  const have = await db.query(
    `SELECT id, parent_id, kind, name, device_id, is_total FROM app.hierarchy_node WHERE site_id = $1 ORDER BY id`,
    [site],
  );
  const sig = (id, parent, kind, name, dev, total) => [id, parent ?? '', kind, name, dev ?? '', Boolean(total)].join('|');
  const a = want.map((x) => sig(x.id, x.parentId, x.kind, x.name, x.deviceId, x.isTotal)).sort().join('\n');
  const b = have.rows.map((x) => sig(x.id, x.parent_id, x.kind, x.name, x.device_id, x.is_total)).sort().join('\n');
  const env = { ...process.env, DATABASE_URL: dsn, DB_ENGINE: 'postgres' };
  const cli = (argv) =>
    spawnSync(process.execPath, [path.join(apiDir, 'dist', 'cli.js'), ...argv], { cwd: apiDir, env, encoding: 'utf8' });
  if (a === b) {
    console.log('Hierarchy already as in the story, not changed.');
  } else {
    const dir = mkdtempSync(path.join(tmpdir(), 'demo-story-'));
    try {
      const file = path.join(dir, 'hierarchy.json');
      writeFileSync(file, JSON.stringify({ siteId: site, nodes: want }));
      const r = cli(['hierarchy', 'import', file, '--site', site]);
      if (r.status !== 0) fail(`hierarchy import failed: ${(r.stderr || r.stdout || '').trim().split('\n').slice(-2).join(' | ')}`);
      console.log(r.stdout.trim());
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  const s = cli(['settings', 'set', '--site', site, '--emission-factor', String(STORY.emissionFactor), '--contract-mdi', String(STORY.contractMdiKw)]);
  if (s.status !== 0) fail(`settings set failed: ${(s.stderr || s.stdout || '').trim().split('\n').slice(-2).join(' | ')}`);
  console.log(s.stdout.trim());
}

/** Keeps writing readings every 5 seconds (raw sample, counter, and each finished minute) until Ctrl+C. */
/**
 * A tiny stand-in for the collector's /live/stream (same SSE shape), so the API's live tiles and alarm engine see the
 * demo meters as online. The port is PROBED here (rejects if it is taken, before any data is written); main() then calls open()
 * and serves hold-over values while the data is rewritten, so an API that is connected never reads an empty feed.
 * The API must read it: LIVE_URL=http://127.0.0.1:<port>/live/stream.
 */
async function startLive(port) {
  const portError = (e) => new Error(`live port ${port} is not available (${e.code}); a real collector or another copy may be using it. Use --live-port. Nothing was written.`);
  await new Promise((resolve, reject) => {
    const probe = http.createServer();
    probe.once('error', (e) => reject(portError(e)));
    probe.listen(port, '127.0.0.1', () => probe.close(resolve));
  });
  const state = {}; // device -> tag -> { value | int_str, quality, time }
  const clients = new Set();
  const body = () => JSON.stringify({ devices: Object.fromEntries(Object.entries(state).map(([id, tags]) => [id, { online: true, tags }])) });
  const server = http.createServer((req, res) => {
    if (req.url !== '/live/stream') {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    res.write(`event: snapshot\ndata: ${body()}\n\n`);
    clients.add(res);
    req.on('close', () => clients.delete(res));
  });
  let timer;
  return {
    port,
    async open() {
      await new Promise((resolve, reject) => {
        server.once('error', (e) => reject(portError(e)));
        server.listen(port, '127.0.0.1', resolve);
      });
      timer = setInterval(() => {
        for (const c of clients) c.write(`event: delta\ndata: ${body()}\n\n`);
      }, 1000);
    },
    setLive(dev, key, value, t) {
      const d = (state[dev] ??= {});
      const time = new Date(t).toISOString();
      d[key] = key === COUNTER[0] ? { int_str: String(value), quality: 'good', time } : { value, quality: 'good', time };
    },
    close() {
      clearInterval(timer);
      if (!server.listening) return;
      for (const c of clients) c.end();
      server.close();
    },
  };
}

async function follow(db, tagId, gen, start, ev, live) {
  const setLive = live.setLive;
  console.log(`Follow mode: a new reading every 5 seconds, live feed on http://127.0.0.1:${live.port}/live/stream. Press Ctrl+C to stop.`);
  let stop = false;
  process.on('SIGINT', () => {
    stop = true;
  });
  while (!stop) {
    const now = Date.now();
    const mc = Math.floor((now - start) / MIN);
    const buf = { counter: [], s1m: [], raw: [] };
    while (gen.next <= mc) {
      const r = gen.step(gen.next, false);
      buf.counter.push(...r.counter);
      buf.s1m.push(...r.s1m);
    }
    // the reading of this very moment: the minute's values and the counter prorated inside the minute
    const t = Math.floor(now / 5000) * 5000;
    const mi = Math.floor((t - start) / MIN);
    const mod = modelAt(start + mi * MIN, ev);
    for (const m of METERS) {
      const ring = gen.ring.get(m.id);
      const demand = ring.reduce((a, b) => a + b, 0) / (ring.length || 1);
      const { p, v } = tagValues(m, mod, demand);
      for (const [key] of m.incomer ? INCOMER_TAGS : FEEDER_TAGS) buf.raw.push([m.id, key, t, v[key]]);
      const e = gen.cum.get(m.id) - (p * 1000) / 60 + (p * 1000 * ((t - (start + mi * MIN)) / MIN)) / 60;
      buf.counter.push([m.id, COUNTER[0], t, Math.round(e)]);
    }
    for (const r of buf.raw) setLive(r[0], r[1], r[3], t);
    for (const r of buf.counter.slice(-METERS.length)) setLive(r[0], r[1], r[3], t);
    await insertCounter(db, tagId, buf.counter);
    await insertS1m(db, tagId, buf.s1m);
    await insertRaw(db, tagId, buf.raw);
    await new Promise((r) => setTimeout(r, 5000));
  }
  live.close();
  console.log('Stopped.');
}

main().catch((e) => {
  console.error(`seed-demo-story: failed: ${e.message}`);
  process.exit(1);
});
