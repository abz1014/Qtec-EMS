/* Q-Tech EMS mockup - ONE seeded deterministic demo data generator. No gadget may hold literal numbers.
   Time convention: every timestamp is Pakistan wall-clock stored as UTC ms. Ranges are [from, to) (to exclusive).
   Selection rules (binding): empty selection = site total meter (isTotal root); ancestor wins over its own descendants;
   retired meters never count in any total or meter count. */
(function (w) {
  'use strict';
  var EMS = w.EMS;
  var DAY = 864e5, HR = 36e5;
  var START = Date.UTC(2024, 10, 1);          /* 25 months of history: 01 Nov 2024 ... */
  var NOW = Date.UTC(2026, 11, 3, 14);        /* ... to 03 Dec 2026 14:00 (exclusive) */
  var N = (NOW - START) / HR;
  var SEED = 20261203;

  function hash(a, b) {
    var h = Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263) + SEED | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h = h ^ (h >>> 16);
    return (h >>> 0) / 4294967296;
  }
  function smooth(x, a, b) { var t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); }

  /* ---------- hierarchy ---------- */
  var MAIN = 'm01';
  var tariff = { currency: 'PKR', offpeakRate: 32, peakRate: 41, peakHours: [18, 22], mdiRatePerKw: 1250, fixedPerMonth: 150000 };
  var contractMdiKw = 1100;
  var leafDefs = [
    { id: 'm02', name: 'Press Line 1', parent: 'area-a', icon: 'motor', kw: 112, shape: 'shift', pf: 0.88 },
    { id: 'm03', name: 'Press Line 2', parent: 'area-a', icon: 'motor', kw: 104, shape: 'shift', pf: 0.87 },
    { id: 'm04', name: 'Compressor B1', parent: 'area-b', icon: 'process', kw: 128, shape: 'shift', pf: 0.85 },
    { id: 'm05', name: 'Extruder B2', parent: 'area-b', icon: 'process', kw: 118, shape: 'shift', pf: 0.89 },
    { id: 'm06', name: 'Cooling Fan B3', parent: 'area-b', icon: 'fan', kw: 48, shape: 'hvac', pf: 0.9, offline: true },
    { id: 'm07', name: 'HVAC Chillers', parent: 'utilities', icon: 'fan', kw: 150, shape: 'hvac', pf: 0.86 },
    { id: 'm08', name: 'Lighting', parent: 'utilities', icon: 'lighting', kw: 44, shape: 'lighting', pf: 0.95 },
    { id: 'm09', name: 'Water Pumps', parent: 'utilities', icon: 'pump', kw: 56, shape: 'pump', pf: 0.84 },
    { id: 'm10', name: 'Warehouse Lighting', parent: 'warehouse', icon: 'lighting', kw: 36, shape: 'warehouse', pf: 0.94 },
    { id: 'm11', name: 'Loading Dock', parent: 'warehouse', icon: 'building', kw: 30, shape: 'warehouse', pf: 0.92 },
    { id: 'm12', name: 'Old Boiler Feed (retired)', parent: 'utilities', icon: 'pump', kw: 0, shape: 'pump', pf: 0.85, retired: true }
  ];
  var nodes = {}, order = [];
  function addNode(n) { n.children = []; nodes[n.id] = n; order.push(n.id); if (n.parent) nodes[n.parent].children.push(n.id); return n; }
  addNode({ id: 'utility', name: 'Utility 11 kV', type: 'utility', parent: null, metered: false });
  addNode({ id: 'xfmr', name: 'Transformer 11/0.4 kV', type: 'transformer', parent: 'utility', metered: false });
  addNode({ id: MAIN, name: 'Main Incomer', type: 'incomer', parent: 'xfmr', isTotal: true, metered: true, icon: 'building', meter: true });
  addNode({ id: 'area-a', name: 'Area A', type: 'area', parent: MAIN });
  addNode({ id: 'area-b', name: 'Area B', type: 'area', parent: MAIN });
  addNode({ id: 'utilities', name: 'Utilities', type: 'area', parent: MAIN });
  addNode({ id: 'warehouse', name: 'Warehouse', type: 'area', parent: MAIN });
  leafDefs.forEach(function (d, i) {
    addNode({ id: d.id, name: d.name, type: 'meter', parent: d.parent, icon: d.icon, meter: true, metered: true, retired: !!d.retired, offline: !!d.offline, shape: d.shape, kw: d.kw, pf: d.pf, idx: i + 1, unit: i + 2, gateway: i < 5 ? 'GW-1' : 'GW-2' });
  });
  nodes[MAIN].unit = 1; nodes[MAIN].gateway = 'GW-1'; nodes[MAIN].idx = 0;
  var leaves = leafDefs.filter(function (d) { return !d.retired; }).map(function (d) { return d.id; });

  function activeChildren(id) { return nodes[id].children.filter(function (c) { return !nodes[c].retired; }); }
  function leafIdsOf(id) {
    var n = nodes[id]; if (n.retired) return [];
    if (n.type === 'meter') return [id];
    var out = []; activeChildren(id).forEach(function (c) { out = out.concat(leafIdsOf(c)); });
    return out;
  }
  function isAncestor(a, b) { var p = nodes[b] && nodes[b].parent; while (p) { if (p === a) return true; p = nodes[p].parent; } return false; }
  function treeOf(id) {
    var n = nodes[id];
    return { id: n.id, name: n.name, type: n.type, isTotal: !!n.isTotal, meter: !!n.meter, retired: !!n.retired, icon: n.icon || null, online: n.meter ? !n.offline : null, children: n.children.map(treeOf) };
  }

  /* ---------- hourly generator ---------- */
  var STARTYEAR = new Date(START).getUTCFullYear();
  var kwhArr = {}, kvarArr = {}, lossArr = new Float64Array(N), spike = new Float64Array(N), isPk = new Uint8Array(N);
  function dowF(shape) {
    return { shift: [0.38, 1, 1.02, 1.02, 1, 0.95, 0.72], hvac: [0.6, 1, 1, 1, 1, 1, 0.8], lighting: [0.7, 1, 1, 1, 1, 1, 0.9], pump: [1, 1, 1, 1, 1, 1, 1], warehouse: [0.2, 1, 1, 1, 1, 1, 0.6] }[shape];
  }
  function shapeVal(shape, hr, doy) {
    var c = 2 * Math.PI / 365;
    switch (shape) {
      case 'shift': return (0.42 + 0.58 * (smooth(hr, 5.5, 8) - smooth(hr, 20, 23))) * (1 + 0.04 * Math.cos(c * (doy - 100)));
      case 'hvac': return (0.45 + 0.55 * Math.exp(-Math.pow((hr - 15) / 5.5, 2))) * (1 + 0.55 * Math.cos(c * (doy - 196)));
      case 'lighting': return (0.3 + 0.7 * (smooth(hr, 5.5, 7.5) * 0.6 + smooth(hr, 17, 19) * 0.4 + 0.0)) * (1 + 0.3 * Math.cos(c * (doy - 355)));
      case 'pump': return (0.85 + 0.15 * Math.sin(2 * Math.PI * (hr - 6) / 24)) * (1 + 0.25 * Math.cos(c * (doy - 190)));
      default: return (0.25 + 0.75 * (smooth(hr, 7, 9) - smooth(hr, 18, 20))) * (1 + 0.1 * Math.cos(c * (doy - 330)));
    }
  }
  (function gen() {
    var cfgs = leafDefs.map(function (d) { kwhArr[d.id] = new Float64Array(N); kvarArr[d.id] = new Float64Array(N); return d; });
    for (var h = 0; h < N; h++) {
      var ms = START + h * HR, d = new Date(ms), hr = d.getUTCHours(), dow = d.getUTCDay();
      var doy = (Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - Date.UTC(d.getUTCFullYear(), 0, 0)) / DAY;
      var dayIdx = Math.floor(h / 24), growth = 1 + 0.035 * (h / 8760);
      lossArr[h] = 0.03 + 0.02 * hash(999, h);
      spike[h] = 0.02 + 0.07 * hash(31, h);
      isPk[h] = (hr >= tariff.peakHours[0] && hr < tariff.peakHours[1]) ? 1 : 0;
      for (var i = 0; i < cfgs.length; i++) {
        var c = cfgs[i]; if (c.retired) continue;
        var noise = 1 + 0.10 * (hash(i + 1, h) - 0.5) + 0.06 * (hash(i + 51, dayIdx) - 0.5);
        var kw = c.kw * shapeVal(c.shape, hr, doy) * dowF(c.shape)[dow] * growth * noise;
        kwhArr[c.id][h] = kw;
        var pf = Math.min(0.99, Math.max(0.7, c.pf + 0.04 * Math.sin(2 * Math.PI * hr / 24) + 0.03 * (hash(i + 90, h) - 0.5)));
        kvarArr[c.id][h] = kw * Math.tan(Math.acos(pf));
      }
    }
  })();
  function zeros() { return new Float64Array(N); }
  function sumArrays(list) { var out = zeros(); list.forEach(function (a) { for (var h = 0; h < N; h++) out[h] += a[h]; }); return out; }
  var seriesCache = {};
  /* hourly kWh / kvarh for a single node (group = sum of non-retired children; main = leaves + 3-5 % loss) */
  function nodeSeries(id) {
    if (seriesCache[id]) return seriesCache[id];
    var n = nodes[id], kwh, kvar;
    if (n.retired) { kwh = zeros(); kvar = zeros(); }
    else if (n.type === 'meter') { kwh = kwhArr[id]; kvar = kvarArr[id]; }
    else {
      var lids = leafIdsOf(id);
      kwh = sumArrays(lids.map(function (l) { return kwhArr[l]; })); kvar = sumArrays(lids.map(function (l) { return kvarArr[l]; }));
      if (id === MAIN || id === 'xfmr' || id === 'utility') { for (var h = 0; h < N; h++) { kwh[h] *= 1 + lossArr[h]; kvar[h] *= 1 + lossArr[h]; } }
    }
    return (seriesCache[id] = mk(kwh, kvar));
  }
  function mk(kwh, kvar) {
    var cum = new Float64Array(N + 1), cumPk = new Float64Array(N + 1), cumKv = new Float64Array(N + 1);
    for (var h = 0; h < N; h++) { cum[h + 1] = cum[h] + kwh[h]; cumPk[h + 1] = cumPk[h] + (isPk[h] ? kwh[h] : 0); cumKv[h + 1] = cumKv[h] + kvar[h]; }
    return { kwh: kwh, kvar: kvar, cum: cum, cumPk: cumPk, cumKv: cumKv };
  }

  /* ---------- selection ---------- */
  /* resolve(sel): sel = nodeId | nodeId[] | null/undefined/[] -> array of node ids.
     empty -> [main]; retired dropped; any id that has a selected ancestor dropped (ancestor wins); de-duplicated. */
  function resolve(sel) {
    var ids = sel == null ? [] : Array.isArray(sel) ? sel.slice() : [sel];
    ids = ids.filter(function (id, i) { return nodes[id] && !nodes[id].retired && ids.indexOf(id) === i; });
    if (!ids.length) return [MAIN];
    ids = ids.filter(function (id) { return !ids.some(function (o) { return o !== id && isAncestor(o, id); }); });
    return ids.length ? ids : [MAIN];
  }
  var aggCache = {};
  function agg(sel) {
    var ids = resolve(sel), key = ids.slice().sort().join('|');
    if (aggCache[key]) return aggCache[key];
    if (ids.length === 1) return (aggCache[key] = nodeSeries(ids[0]));
    var ss = ids.map(nodeSeries);
    return (aggCache[key] = mk(sumArrays(ss.map(function (s) { return s.kwh; })), sumArrays(ss.map(function (s) { return s.kvar; }))));
  }

  /* ---------- bins ---------- */
  function floorTo(t, grain) {
    var d = new Date(t);
    switch (grain) {
      case 'hour': return Math.floor(t / HR) * HR;
      case 'day': return Math.floor(t / DAY) * DAY;
      case 'week': return Math.floor(t / DAY) * DAY - d.getUTCDay() * DAY;
      case 'month': return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
      case 'year': return Date.UTC(d.getUTCFullYear(), 0, 1);
    }
  }
  function nextOf(t, grain) {
    var d = new Date(t);
    switch (grain) {
      case 'hour': return t + HR;
      case 'day': return t + DAY;
      case 'week': return t + 7 * DAY;
      case 'month': return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
      case 'year': return Date.UTC(d.getUTCFullYear() + 1, 0, 1);
    }
  }
  function labelOf(t, grain) {
    var F = EMS.fmt;
    switch (grain) { case 'hour': return F.pad(new Date(t).getUTCHours()) + ':00'; case 'day': case 'week': return F.dateShort(t); case 'month': return F.mon(t); case 'year': return '' + new Date(t).getUTCFullYear(); default: return 'Total'; }
  }
  function bins(from, to, grain) {
    if (!grain || grain === 'total') return [{ t: from, t0: from, t1: to, label: 'Total' }];
    var out = [], cur = from;
    while (cur < to) {
      var s = floorTo(cur, grain), e = nextOf(s, grain);
      out.push({ t: s, t0: Math.max(s, from), t1: Math.min(e, to), label: labelOf(s, grain) });
      cur = e;
    }
    return out;
  }
  function hIdx(ms) { return Math.max(0, Math.min(N, Math.floor((ms - START) / HR))); }
  function mapBins(from, to, grain, fn) {
    var out = bins(from, to, grain).map(function (b) { var o = { t: b.t, label: b.label, t0: b.t0, t1: b.t1 }; fn(b, o, hIdx(b.t0), hIdx(b.t1)); return o; });
    return grain && grain !== 'total' ? out : out[0];
  }
  function hasData(i0, i1) { return i1 > i0; }

  /* ---------- public query functions ---------- */
  /* energy(sel, from, to, grain) -> [{t,label,v}] ; grain 'total' -> number (kWh). v=null for bins with no data yet. */
  function energy(sel, from, to, grain) {
    var s = agg(sel), r = mapBins(from, to, grain, function (b, o, i0, i1) { o.v = hasData(i0, i1) ? s.cum[i1] - s.cum[i0] : null; });
    return grain === 'total' || !grain ? (r.v == null ? 0 : r.v) : r;
  }
  function kvarh(sel, from, to, grain) {
    var s = agg(sel), r = mapBins(from, to, grain, function (b, o, i0, i1) { o.v = hasData(i0, i1) ? s.cumKv[i1] - s.cumKv[i0] : null; });
    return grain === 'total' || !grain ? (r.v == null ? 0 : r.v) : r;
  }
  /* peakDemand -> [{t,label,v(kW),at(ms)}] ; 'total' -> {v, at} */
  function peakDemand(sel, from, to, grain) {
    var s = agg(sel);
    var r = mapBins(from, to, grain, function (b, o, i0, i1) {
      var best = null, at = null;
      for (var h = i0; h < i1; h++) { var v = s.kwh[h] * (1 + spike[h]); if (best == null || v > best) { best = v; at = START + h * HR; } }
      o.v = best; o.at = at;
    });
    return r;
  }
  function daysIn(y, m) { return new Date(Date.UTC(y, m + 1, 0)).getUTCDate(); }
  /* cost -> {offpeak,peak,mdi,fixed,total} (PKR) ; with grain -> [{t,label,offpeak,peak,mdi,fixed,total}] */
  function cost(sel, from, to, grain) {
    var s = agg(sel);
    var r = mapBins(from, to, grain, function (b, o, i0, i1) {
      var tot = s.cum[i1] - s.cum[i0], pk = s.cumPk[i1] - s.cumPk[i0];
      o.offpeak = (tot - pk) * tariff.offpeakRate; o.peak = pk * tariff.peakRate;
      var mdi = 0, fixed = 0, t = b.t0;
      while (t < b.t1) {
        var d = new Date(t), mEnd = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1), e = Math.min(mEnd, b.t1);
        var frac = (e - t) / (daysIn(d.getUTCFullYear(), d.getUTCMonth()) * DAY);
        var pkKw = 0, j0 = hIdx(t), j1 = hIdx(e);
        for (var h = j0; h < j1; h++) { var v = s.kwh[h] * (1 + spike[h]); if (v > pkKw) pkKw = v; }
        mdi += pkKw * tariff.mdiRatePerKw * frac; fixed += tariff.fixedPerMonth * frac;
        t = e;
      }
      o.mdi = mdi; o.fixed = fixed; o.total = o.offpeak + o.peak + o.mdi + o.fixed;
    });
    return r;
  }
  /* carbon -> tCO2e (0.4 kg/kWh); same shape as energy() */
  function carbon(sel, from, to, grain) {
    var e = energy(sel, from, to, grain), f = EMS.config.co2Factor / 1000;
    if (grain === 'total' || !grain) return e * f;
    return e.map(function (b) { return { t: b.t, label: b.label, v: b.v == null ? null : b.v * f }; });
  }

  /* ---------- live ---------- */
  var tickN = 0, subs = [], timer = null;
  function clockNow() { /* demo date 03 Dec 2026 + real Pakistan time of day */
    var p = new Date(Date.now() + 5 * HR); return Date.UTC(2026, 11, 3) + (p.getUTCHours() * 3600 + p.getUTCMinutes() * 60 + p.getUTCSeconds()) * 1000;
  }
  function live(meterId) {
    var n = nodes[meterId]; if (!n || !n.meter || n.retired) return null;
    var i = n.idx;
    if (n.offline) return { kW: 0, VLL: 0, VLN: [0, 0, 0], I: [0, 0, 0], PF: 0, Hz: 0, online: false, lastSeen: NOW - 6.8 * HR };
    var s = nodeSeries(meterId), base = s.kwh[N - 1] * 1.04;
    var kW = base * (1 + 0.06 * (hash(i + 7, tickN) - 0.5));
    var VLN = [0, 1, 2].map(function (p) { return 230.5 + 3.2 * (hash(i * 3 + p, tickN + 400) - 0.5) - (p === 1 ? 1.2 : 0); });
    var VLL = (VLN[0] + VLN[1] + VLN[2]) / 3 * Math.sqrt(3);
    var PF = Math.min(0.99, Math.max(0.7, n.type === 'incomer' ? 0.9 : n.pf + 0.02 * (hash(i + 70, tickN) - 0.5)));
    var Iavg = kW * 1000 / (Math.sqrt(3) * VLL * PF);
    var I = [0, 1, 2].map(function (p) { return Iavg * (1 + 0.05 * (hash(i * 5 + p, tickN + 900) - 0.5) * 2); });
    return { kW: kW, VLL: VLL, VLN: VLN, I: I, PF: PF, Hz: 50 + 0.08 * (hash(5, tickN) - 0.5), online: true, lastSeen: clockNow() };
  }
  function onTick(cb) {
    subs.push(cb);
    return function () { subs = subs.filter(function (f) { return f !== cb; }); };
  }
  timer = setInterval(function () { tickN++; subs.slice().forEach(function (f) { try { f(tickN); } catch (e) { console.error(e); } }); EMS.emit('tick', tickN); }, 5000);

  /* ---------- alarms ---------- */
  var TYPE_LABEL = { voltage_ln: 'Voltage L-N', frequency: 'Frequency', power_factor: 'Power factor', demand_mdi: 'Demand / MDI', comm_loss: 'Communication loss', system: 'System event' };
  var alarmList = [];
  (function genAlarms() {
    function mname(id) { return nodes[id].name; }
    var raw = [];
    function add(o) { o.kind = o.kind || 'alarm'; o.typeLabel = TYPE_LABEL[o.type]; o.meterName = o.meterId ? mname(o.meterId) : 'System'; raw.push(o); }
    /* currently active (2 H, 2 M, 2 L) */
    add({ type: 'comm_loss', meterId: 'm06', priority: 'H', time: NOW - 6.8 * HR, active: true, acked: false, message: 'No response from meter (timeout)', value: null, limit: null, unit: '' });
    add({ type: 'demand_mdi', meterId: MAIN, priority: 'H', time: NOW - 2.5 * HR, active: true, acked: false, message: 'Demand above 90 % of contract MDI', value: 1035, limit: 0.9 * contractMdiKw, unit: 'kW' });
    add({ type: 'power_factor', meterId: 'm07', priority: 'M', time: NOW - 5.2 * HR, active: true, acked: false, message: 'Power factor below 0.90', value: 0.84, limit: 0.9, unit: '' });
    add({ type: 'voltage_ln', meterId: 'm05', priority: 'M', time: NOW - 0.4 * HR, active: true, acked: false, message: 'Voltage L-N low (phase B)', value: 216.2, limit: 218.5, unit: 'V', durationS: 45, magnitudePct: 216.2 / 230 * 100 });
    add({ type: 'power_factor', meterId: 'm04', priority: 'L', time: NOW - 9.1 * HR, active: true, acked: true, ackedBy: 'operator', ackedAt: NOW - 8 * HR, message: 'Power factor below 0.90', value: 0.86, limit: 0.9, unit: '' });
    add({ type: 'frequency', meterId: MAIN, priority: 'L', time: NOW - 1.3 * HR, active: true, acked: false, message: 'Frequency low', value: 49.62, limit: 49.7, unit: 'Hz' });
    /* ITIC voltage events (9 inside, 3 outside the envelope) */
    var vol = [[8, 85], [12, 92], [6.5, 84], [20, 93], [9, 88], [7, 109], [15, 94], [30, 95], [5.5, 83], [7, 72], [22, 86], [6, 117]];
    vol.forEach(function (v, k) {
      var m = leafIds()[Math.floor(hash(k, 11) * 10)], outside = k >= 9;
      add({ type: 'voltage_ln', meterId: m, priority: outside ? 'H' : (v[1] < 90 ? 'M' : 'L'), time: NOW - (1.5 + k * 55 + hash(k, 12) * 30) * HR, active: false, acked: true, ackedBy: 'operator', message: v[1] > 100 ? 'Voltage L-N high' : 'Voltage L-N low', value: +(230 * v[1] / 100).toFixed(1), limit: v[1] > 100 ? 241.5 : 218.5, unit: 'V', durationS: v[0], magnitudePct: v[1] });
    });
    /* other history */
    var kinds = [['power_factor', 'M', 'Power factor below 0.90', 0.82 + 0, 0.9, ''], ['power_factor', 'L', 'Power factor below 0.90', 0.87, 0.9, ''], ['demand_mdi', 'M', 'Demand above 85 % of contract MDI', 960, 935, 'kW'], ['demand_mdi', 'H', 'Demand above 90 % of contract MDI', 1012, 990, 'kW'], ['frequency', 'M', 'Frequency low', 49.55, 49.7, 'Hz'], ['comm_loss', 'H', 'No response from meter (timeout)', null, null, '']];
    for (var k = 0; k < 14; k++) {
      var kd = kinds[k % kinds.length], mid = kd[0] === 'demand_mdi' || kd[0] === 'frequency' ? MAIN : (kd[0] === 'comm_loss' ? (hash(k, 3) < 0.5 ? 'm06' : 'm11') : leafIds()[Math.floor(hash(k, 5) * 10)]);
      add({ type: kd[0], meterId: mid, priority: kd[1], time: NOW - (14 + hash(k, 21) * 26 * 24) * HR, active: false, acked: hash(k, 22) < 0.9, ackedBy: 'operator', message: kd[2], value: kd[3] == null ? null : +(kd[3] * (1 + 0.02 * (hash(k, 23) - 0.5))).toFixed(kd[5] === 'kW' ? 0 : 2), limit: kd[4], unit: kd[5] });
    }
    /* system events */
    ['Collector service started', 'Configuration changed (tariff table)', 'User signed in', 'Report generated (Energy Usage)', 'Backup completed', 'Collector service restarted', 'Meter template updated', 'User signed out', 'Data gap repaired', 'Meter counter reset detected (m06), delta discarded', 'Collector watchdog restarted polling after stall', 'Meter counter reset detected (m11), delta discarded', 'Collector watchdog: no data for 5 min, recovered'].forEach(function (m, k) {
      add({ kind: 'event', type: 'system', meterId: null, priority: 'L', time: NOW - (3 + k * 71 + hash(k, 41) * 40) * HR, active: false, acked: true, message: m, value: null, limit: null, unit: '' });
    });
    raw.sort(function (a, b) { return a.time - b.time; });
    raw.forEach(function (a, i) {
      a.id = 'A-' + (1001 + i);
      if (!a.active) a.clearedAt = a.time + (a.durationS ? a.durationS * 1000 : (20 + hash(i, 61) * 200) * 60000);
      if (a.acked && !a.ackedAt) a.ackedAt = (a.clearedAt || a.time) + 10 * 60000;
      if (a.kind === 'alarm' && !a.durationS && !a.active) a.durationS = Math.round((a.clearedAt - a.time) / 1000);
    });
    alarmList = raw;
  })();
  function leafIds() { return leaves; }
  /* alarms(filter): {kind:'alarm'|'event', active, acked, priority, type, meterId, from, to, limit} newest first */
  function alarms(f) {
    f = f || {};
    var out = alarmList.filter(function (a) {
      return (f.kind == null || a.kind === f.kind) && (f.active == null || a.active === f.active) && (f.acked == null || a.acked === f.acked) && (f.priority == null || a.priority === f.priority) &&
        (f.type == null || a.type === f.type) && (f.meterId == null || a.meterId === f.meterId) && (f.from == null || a.time >= f.from) && (f.to == null || a.time < f.to);
    }).sort(function (a, b) { return b.time - a.time; });
    return f.limit ? out.slice(0, f.limit) : out;
  }
  function activeCounts() { var c = { H: 0, M: 0, L: 0 }; alarms({ kind: 'alarm', active: true }).forEach(function (a) { c[a.priority]++; }); return c; }
  function ackAlarm(id, user) {
    alarmList.forEach(function (a) { if (a.id === id && !a.acked) { a.acked = true; a.ackedBy = user || 'operator'; a.ackedAt = clockNow(); } });
    EMS.emit('alarms:changed');
  }

  /* ---------- misc ---------- */
  function weather() {
    return { location: 'Lahore (example)', condition: 'Partly cloudy', icon: 'partly', tempC: 19, feelsC: 18, windKmh: 11, windDirDeg: 300, windDirLabel: 'West-north-west', today: { high: 23, low: 9 }, yesterday: { high: 22, low: 10 }, tomorrow: { high: 25, low: 10 }, rainChancePct: 10, yesterdayRainMm: 0, updatedMinAgo: 4 };
  }
  function meters() { return leafDefs.concat([]).map(function (d) { return nodes[d.id]; }).filter(function (n) { return !n.retired; }); }
  function allMeters() { return [nodes[MAIN]].concat(leafDefs.map(function (d) { return nodes[d.id]; })).map(meterInfo); }
  function meterInfo(n) {
    var area = n.parent && nodes[n.parent].type === 'area' ? nodes[n.parent].name : (n.isTotal ? 'Site' : '');
    return { id: n.id, name: n.name, parent: n.parent, area: area, icon: n.icon, isTotal: !!n.isTotal, retired: !!n.retired, online: !n.offline, unit: n.unit, gateway: n.gateway, model: 'Generic Modbus meter (example)', lastSeen: n.offline ? NOW - 6.8 * HR : null };
  }
  function activeMeters() { return allMeters().filter(function (m) { return !m.retired; }); }
  function health() { var m = activeMeters(); return Math.round(100 * m.filter(function (x) { return x.online; }).length / m.length); }

  /* ---------- selfCheck ---------- */
  function selfCheck() {
    var d = [], ok = true;
    function chk(name, pass, info) { d.push({ name: name, ok: !!pass, info: info || '' }); if (!pass) ok = false; }
    function close(a, b) { return Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b)); }
    /* children + loss = incomer, every hour; loss within 3-5 % */
    var mainS = nodeSeries(MAIN), worst = 0, minL = 1, maxL = 0, bad = 0;
    for (var h = 0; h < N; h++) {
      var sum = 0; for (var i = 0; i < leaves.length; i++) sum += kwhArr[leaves[i]][h];
      var loss = mainS.kwh[h] / sum - 1; worst = Math.max(worst, Math.abs(mainS.kwh[h] - sum * (1 + lossArr[h])));
      if (loss < minL) minL = loss; if (loss > maxL) maxL = loss; if (loss < 0.0299 || loss > 0.0501) bad++;
    }
    chk('incomer = sum(leaves) + loss, all hours', worst < 1e-6, 'max abs diff ' + worst.toExponential(2));
    chk('loss within 3-5 %', bad === 0, (minL * 100).toFixed(2) + ' - ' + (maxL * 100).toFixed(2) + ' %');
    /* grain agreement */
    [[Date.UTC(2026, 0, 1), Date.UTC(2027, 0, 1), 'year'], [Date.UTC(2026, 10, 1), Date.UTC(2026, 11, 1), 'month'], [Date.UTC(2026, 10, 22), Date.UTC(2026, 11, 6), 'week']].forEach(function (r) {
      var tot = energy(MAIN, r[0], r[1], 'total');
      ['hour', 'day', 'week', 'month'].forEach(function (g) {
        var s = energy(MAIN, r[0], r[1], g).reduce(function (a, b) { return a + (b.v || 0); }, 0);
        chk('total(' + r[2] + ') == sum by ' + g, close(tot, s), EMS.fmt.num(tot, 1) + ' kWh');
      });
    });
    /* costs additive in energy parts, carbon factor */
    var c = cost(MAIN, Date.UTC(2026, 10, 4), Date.UTC(2026, 11, 4), 'total');
    chk('cost total = parts', close(c.total, c.offpeak + c.peak + c.mdi + c.fixed), EMS.fmt.pkr(c.total));
    chk('carbon = kWh x 0.4 / 1000', close(carbon(MAIN, START, NOW, 'total'), energy(MAIN, START, NOW, 'total') * 0.0004));
    /* rule 1: empty selection = site total meter */
    var a0 = START, a1 = NOW;
    chk('rule 1: empty selection = total meter (null/undefined/[])', close(energy(null, a0, a1, 'total'), energy(MAIN, a0, a1, 'total')) && close(energy([], a0, a1, 'total'), energy(MAIN, a0, a1, 'total')) && close(energy(undefined, a0, a1, 'total'), energy(MAIN, a0, a1, 'total')) && resolve(null)[0] === MAIN && nodes[resolve(null)[0]].isTotal === true);
    chk('rule 1: empty selection is NOT sum of all meters', !close(energy(null, a0, a1, 'total'), leaves.reduce(function (a, l) { return a + energy(l, a0, a1, 'total'); }, 0)), 'total meter includes losses');
    /* rule 2: ancestor wins */
    var pair = energy(['area-a', 'm02'], a0, a1, 'total'), anc = energy('area-a', a0, a1, 'total');
    chk('rule 2: ancestor + own descendant = ancestor only', close(pair, anc) && resolve(['m02', 'area-a']).join() === 'area-a');
    chk('rule 2: main + any node = main only', close(energy([MAIN, 'm07', 'utilities'], a0, a1, 'total'), energy(MAIN, a0, a1, 'total')));
    chk('rule 2: unrelated siblings add', close(energy(['m02', 'm03'], a0, a1, 'total'), energy('m02', a0, a1, 'total') + energy('m03', a0, a1, 'total')));
    /* rule 3: retired never counted */
    var ret = allMeters().filter(function (m) { return m.retired; });
    chk('rule 3: demo has a retired meter', ret.length >= 1, ret.map(function (m) { return m.id; }).join());
    chk('rule 3: retired meter excluded from meter counts', meters().every(function (m) { return !m.retired; }) && activeMeters().every(function (m) { return !m.retired; }) && activeMeters().length === allMeters().length - ret.length, activeMeters().length + ' active of ' + allMeters().length);
    chk('rule 3: retired meter contributes nothing to totals', close(energy(['m12'], a0, a1, 'total'), energy(MAIN, a0, a1, 'total')) && close(energy(['m12', 'm02'], a0, a1, 'total'), energy('m02', a0, a1, 'total')) && close(energy('utilities', a0, a1, 'total'), energy(['m07', 'm08', 'm09'], a0, a1, 'total')));
    chk('rule 3: retired meter not in area leaf set', leafIdsOf('utilities').indexOf('m12') < 0 && leafIdsOf(MAIN).indexOf('m12') < 0 && live('m12') === null);
    chk('health uses active meters only', health() === Math.round(100 * 10 / 11), health() + ' %');
    return { ok: ok, details: d };
  }

  EMS.data = {
    START: START, NOW: NOW, HOURS: N, MAIN: MAIN, contractMdiKw: contractMdiKw, tariff: tariff,
    hierarchy: treeOf('utility'), nodes: nodes, node: function (id) { return nodes[id] || null; },
    meters: function () { return activeMeters(); },          /* active meters only (retired never counted) */
    allMeters: allMeters,                                    /* includes the retired one, flagged retired:true */
    leafMeterIds: function () { return leaves.slice(); }, leafIdsOf: leafIdsOf, resolve: resolve, isAncestor: isAncestor,
    energy: energy, kvarh: kvarh, peakDemand: peakDemand, cost: cost, carbon: carbon, bins: bins,
    live: live, onTick: onTick, alarms: alarms, activeCounts: activeCounts, ackAlarm: ackAlarm, typeLabels: TYPE_LABEL,
    weather: weather, health: health, clockNow: clockNow, selfCheck: selfCheck
  };
})(window);
