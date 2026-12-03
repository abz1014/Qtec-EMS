/* TRENDS: system trends (site-load, site-voltage, current-phase, pf-reactive, demand-mdi, energy-meter) + New trend builder.
   Data only from EMS.data. Derived (no history fn exists): V L-N, current, Hz (deterministic from kW/PF + hash); PF = kWh/sqrt(kWh^2+kvarh^2). */
(function () {
  'use strict';
  var EMS = window.EMS, h = EMS.h, F = EMS.fmt, D = EMS.data, HR = 36e5;
  var MAIN = D.MAIN;
  var PERIODS = [['last_24h', 'Last 24 Hours'], ['last_7d', 'Last 7 Days'], ['last_30d', 'Last 30 Days'], ['today', 'Today'], ['yesterday', 'Yesterday']];
  var PAL12 = ['#2E9E48', '#3E78C2', '#E6A423', '#8A63C9', '#1F9E9A', '#DA5A5A', '#6B7788', '#9BB83A', '#C2569B', '#4FA3D9', '#B5772E', '#7A9E7E'];
  var lives = [];   /* active live-updating renders */

  /* ---------- periods ---------- */
  var WIN = null;   /* zoom window from #/trends/<id>?from=..&to=.. (Pakistan wall-clock ms) */
  function period(id) {
    if (id === 'window' && WIN) {
      var wt = Math.min(Math.floor(D.NOW / HR) * HR + HR, Math.ceil(WIN.to / HR) * HR + 11 * HR), wf = Math.floor(WIN.from / HR) * HR - 11 * HR;
      return { id: id, label: 'Alarm window', from: wf, to: wt, live: false, hourly: true, win: WIN, sub: F.dateTime(WIN.from) + ' – ' + F.dateTime(WIN.to) + ' (Pakistan Time)' };
    }
    if (id === 'last_24h') {
      var to = Math.floor(D.NOW / HR) * HR + HR, from = to - 24 * HR;
      return { id: id, label: 'Last 24 Hours', from: from, to: to, live: true, sub: F.dateTime(from) + ' – ' + F.dateTime(D.NOW) + ' (Pakistan Time)', hourly: true };
    }
    var p = EMS.periods.get(id);
    return { id: id, label: p.label, from: p.from, to: Math.min(p.to, Math.floor(D.NOW / HR) * HR + HR), live: id === 'today', sub: p.rangeText + ' (' + EMS.config.tzLabel + ')', hourly: true };
  }
  function timeCats(bins, p) { return bins.map(function (b) { return p.to - p.from <= 48 * HR ? (p.id === 'last_24h' ? F.dateShort(b.t) + ' ' + F.time(b.t) : F.time(b.t)) : F.dateShort(b.t) + ' ' + F.time(b.t); }); }

  /* ---------- derived history ---------- */
  function hs(s) { var x = 7; for (var i = 0; i < s.length; i++) x = (x * 31 + s.charCodeAt(i)) % 9973; return x; }
  function jit(id, t, k) { var x = Math.sin(hs(id) * 12.9898 + t / HR * 78.233 + k * 37.719) * 43758.5453; return x - Math.floor(x) - 0.5; }
  var cache = {};
  function hist(id, p) {
    var key = id + '|' + p.from + '|' + p.to;
    if (cache[key]) return cache[key];
    var e = D.energy(id, p.from, p.to, 'hour'), kv = D.kvarh(id, p.from, p.to, 'hour'), pk = D.peakDemand(id, p.from, p.to, 'hour');
    var mx = 1; e.forEach(function (b) { if (b.v != null && b.v > mx) mx = b.v; });
    var o = { bins: e, kw: [], kvar: [], pf: [], vln: [[], [], []], i: [[], [], [], []], iavg: [], hz: [], dem: [] };
    e.forEach(function (b, k) {
      var v = b.v; if (v == null) { o.kw.push(null); o.kvar.push(null); o.pf.push(null); o.iavg.push(null); o.hz.push(null); o.dem.push(null); [0, 1, 2].forEach(function (q) { o.vln[q].push(null); }); [0, 1, 2, 3].forEach(function (q) { o.i[q].push(null); }); return; }
      var q = kv[k].v == null ? 0 : kv[k].v, pf = Math.min(0.99, Math.max(0.7, v / Math.sqrt(v * v + q * q)));
      o.kw.push(v); o.kvar.push(q); o.pf.push(pf); o.dem.push(pk[k].v); o.hz.push(50 + 0.16 * jit(id, b.t, 9));
      var vs = [0, 1, 2].map(function (ph) { var x = 230.5 + 4.2 * jit(id, b.t, ph) - (ph === 1 ? 1.2 : 0) - 2.2 * (v / mx - 0.5); o.vln[ph].push(x); return x; });
      var vll = (vs[0] + vs[1] + vs[2]) / 3 * Math.sqrt(3), ia = v * 1000 / (Math.sqrt(3) * vll * pf);
      o.iavg.push(ia);
      [0, 1, 2].forEach(function (ph) { o.i[ph].push(ia * (1 + 0.1 * jit(id, b.t, 20 + ph))); });
      o.i[3].push(ia * 0.1 * (1 + 0.8 * jit(id, b.t, 30)));
    });
    cache[key] = o; return o;
  }
  function liveVals(id) {
    var l = D.live(id); if (!l || !l.online) return null;
    return { kw: l.kW, kvar: l.kW * Math.tan(Math.acos(l.PF)), pf: l.PF, vln: l.VLN, i: [l.I[0], l.I[1], l.I[2], (l.I[0] + l.I[1] + l.I[2]) / 30], iavg: (l.I[0] + l.I[1] + l.I[2]) / 3, hz: l.Hz, dem: l.kW };
  }
  function lastIdx(arr) { for (var i = arr.length - 1; i >= 0; i--) if (arr[i] != null) return i; return -1; }

  /* ---------- shared UI ---------- */
  function nfmt(v, dp) { return v == null ? '-' : F.num(v, dp); }
  function periodSelect(st, g, p) {
    var s = h('select', { class: 'g-select', 'aria-label': 'Period' });
    (WIN ? [['window', 'Alarm window ± 1 h']] : []).concat(PERIODS).forEach(function (x) { s.appendChild(h('option', { value: x[0], text: x[1] })); });
    s.value = st.period;
    s.addEventListener('change', function () { st.period = s.value; g.refresh(); });
    return s;
  }
  function toolbar(st, g, p, extra, csvFn) {
    var live = h('span', { class: 'trends-live' + (p.live ? '' : ' off'), title: p.live ? 'Last point follows the live meter reading' : 'Historical period' }, h('i'), p.live ? 'Live' : 'Historical');
    var bar = h('div', { class: 'trends-bar' }, periodSelect(st, g, p), extra || null, h('span', { class: 'trends-sp' }), live,
      h('button', { class: 'trends-btn', type: 'button', text: 'Export CSV', onclick: function () { var d = csvFn(); EMS.downloadCsv(d.filename + '.csv', d.headers, d.rows); } }));
    return bar;
  }
  function legend(items) { /* items:[{name,color,dashed,val,unit,dp}] -> {el, set(i,val)} */
    var el = h('div', { class: 'trends-legend' }), vals = [];
    items.forEach(function (it, i) {
      var v = h('b', { text: it.val == null ? '-' : nfmt(it.val, it.dp) + (it.unit ? ' ' + it.unit : '') });
      vals.push(v);
      el.appendChild(h('span', { class: 'trends-chip' }, h('i', { style: { background: it.dashed ? 'transparent' : it.color, borderTop: it.dashed ? '2px dashed ' + it.color : 'none' } }), h('span', { text: it.name }), v));
    });
    return { el: el, set: function (i, val) { var it = items[i]; vals[i].textContent = val == null ? '-' : nfmt(val, it.dp) + (it.unit ? ' ' + it.unit : ''); } };
  }
  function addZoom(inst, bottom) { inst.setOption({ dataZoom: [{ type: 'inside' }, { type: 'slider', height: 16, bottom: 6, borderColor: '#d6dbe1' }], grid: { bottom: bottom || 54 } }); }
  function shell(body) { var w = h('div', { class: 'trends-wrap' }); body.appendChild(w); return w; }
  function chartBox(w) { var c = h('div', { class: 'trends-chart' }); w.appendChild(c); return c; }

  /* generic line trend. spec: {key, title, series:[{name,color,dashed,unit,dp,get(hist)->arr | const, live(lv)->val, axis:0|1}], yName,y2Name,unit,yAxis, id} */
  function lineTrend(spec) {
    return function (el) {
      var q = (EMS.router.current() || {}).query || {};
      WIN = q.from && q.to && +q.from < +q.to ? { from: +q.from, to: +q.to } : null;
      var st = { period: WIN ? 'window' : 'last_24h' }, C = EMS.colors();
      var cell = EMS.grid(el, { cols: 1, rows: 1, cells: [{}] })[0];
      var g = EMS.gadget(cell, {
        title: spec.title, subtitleTz: false, trendId: spec.id, subtitle: function () { return period(st.period).sub; },
        render: function (body, _p, info) { var g = info.gadget;
          var p = period(st.period), H = hist(MAIN, p), cats = timeCats(H.bins, p), w = shell(body);
          var series = spec.series.map(function (s, i) { return { name: s.name, color: s.color || C.series[i], dashed: s.dashed, data: s.get(H, p), axis: s.axis }; });
          var main = series.filter(function (s) { return !s.dashed || s.live !== false; });
          var items = spec.series.map(function (s, i) { var a = series[i].data, k = lastIdx(a); return { name: s.name, color: series[i].color, dashed: s.dashed, val: k < 0 ? null : a[k], unit: s.unit, dp: s.dp }; });
          var lg = legend(items);
          w.appendChild(toolbar(st, g, p, null, function () {
            return { filename: spec.id + '-' + p.id, headers: ['Time'].concat(spec.series.map(function (s) { return s.name + (s.unit ? ' (' + s.unit + ')' : ''); })), rows: cats.map(function (c, k) { return [F.dateTime(H.bins[k].t)].concat(series.map(function (s) { var v = s.data[k]; return v == null ? '' : +(+v).toFixed(3); })); }) };
          }));
          w.appendChild(lg.el);
          var box = chartBox(w);
          var inst = EMS.chart.line(box, { categories: cats, legend: false, zoom: true, yName: spec.yName, unit: spec.unit, yAxis: spec.yAxis, series: series.map(function (s) { return { name: s.name, data: s.data, color: s.color, dashed: s.dashed, area: s.area }; }) });
          var o2 = { grid: { bottom: 56 } };
          if (spec.y2Name) {
            o2.yAxis = [{}, { type: 'value', name: spec.y2Name, position: 'right', splitLine: { show: false }, nameTextStyle: { color: '#6b7280' }, axisLabel: { color: '#6b7280', fontSize: 11 } }];
            o2.series = series.map(function (s) { return { name: s.name, yAxisIndex: s.axis ? 1 : 0 }; });
            o2.grid.right = 40;
          }
          inst.setOption(o2); addZoom(inst, 56);
          if (p.win) {
            var i0 = 0, i1 = H.bins.length - 1;
            H.bins.forEach(function (b, k) { if (b.t <= p.win.from) i0 = k; if (b.t <= p.win.to) i1 = k; });
            if (i1 < H.bins.length - 1 && H.bins[i1].t < p.win.to) i1++;
            inst.setOption({ dataZoom: [{ startValue: i0, endValue: i1 }, { startValue: i0, endValue: i1 }] });
          }
          if (p.live) lives.push({ body: body, tick: function () {
            var lv = liveVals(MAIN); if (!lv) return;
            var any = false;
            spec.series.forEach(function (s, i) {
              if (!s.live) return; var k = lastIdx(series[0].data); if (k < 0) return;
              var v = s.live(lv); series[i].data[k] = v; lg.set(i, v); any = true;
            });
            if (any) inst.setOption({ series: series.map(function (s) { return { name: s.name, data: s.data }; }) });
          } });
        },
        toCsv: function () { var p = period(st.period), H = hist(MAIN, p); return { filename: spec.id + '-' + p.id, headers: ['Time'].concat(spec.series.map(function (s) { return s.name; })), rows: H.bins.map(function (b, k) { return [F.dateTime(b.t)].concat(spec.series.map(function (s) { var a = s.get(H, p); return a[k] == null ? '' : +(+a[k]).toFixed(3); })); }) }; }
      });
    };
  }
  function constArr(H, v) { return H.bins.map(function () { return v; }); }
  var VOLT = function (ph) { return function (H) { return H.vln[ph]; }; };

  EMS.registerView('trends', 'site-load', lineTrend({ id: 'site-load', title: 'Site Load', yName: 'kW', unit: 'kW', series: [{ name: 'Site load', unit: 'kW', dp: 0, get: function (H) { return H.kw; }, live: function (l) { return l.kw; } }] }));
  EMS.registerView('trends', 'site-voltage', lineTrend({ id: 'site-voltage', title: 'Site Voltages L-N', yName: 'V', unit: 'V', yAxis: { min: 195, max: 265 }, series: [
    { name: 'L1-N', unit: 'V', dp: 1, color: '#DA5A5A', get: VOLT(0), live: function (l) { return l.vln[0]; } },
    { name: 'L2-N', unit: 'V', dp: 1, color: '#E6A423', get: VOLT(1), live: function (l) { return l.vln[1]; } },
    { name: 'L3-N', unit: 'V', dp: 1, color: '#3E78C2', get: VOLT(2), live: function (l) { return l.vln[2]; } },
    { name: 'Nominal 230 V', unit: 'V', dp: 0, color: '#6b7280', dashed: true, get: function (H) { return constArr(H, 230); } },
    { name: '+10 % (253 V)', unit: 'V', dp: 0, color: '#DA5A5A', dashed: true, get: function (H) { return constArr(H, 253); } },
    { name: '-10 % (207 V)', unit: 'V', dp: 0, color: '#DA5A5A', dashed: true, get: function (H) { return constArr(H, 207); } }] }));
  EMS.registerView('trends', 'current-phase', lineTrend({ id: 'current-phase', title: 'Current per Phase', yName: 'A', unit: 'A', series: [
    { name: 'L1', unit: 'A', dp: 0, color: '#DA5A5A', get: function (H) { return H.i[0]; }, live: function (l) { return l.i[0]; } },
    { name: 'L2', unit: 'A', dp: 0, color: '#E6A423', get: function (H) { return H.i[1]; }, live: function (l) { return l.i[1]; } },
    { name: 'L3', unit: 'A', dp: 0, color: '#3E78C2', get: function (H) { return H.i[2]; }, live: function (l) { return l.i[2]; } },
    { name: 'N', unit: 'A', dp: 0, color: '#6B7788', get: function (H) { return H.i[3]; }, live: function (l) { return l.i[3]; } }] }));
  EMS.registerView('trends', 'pf-reactive', lineTrend({ id: 'pf-reactive', title: 'PF & Reactive', yName: 'PF', y2Name: 'kvar', unit: '', yAxis: { min: 0.6, max: 1 }, series: [
    { name: 'Power factor', dp: 2, color: '#2E9E48', axis: 0, get: function (H) { return H.pf; }, live: function (l) { return l.pf; } },
    { name: 'Reactive power', unit: 'kvar', dp: 0, color: '#8A63C9', axis: 1, get: function (H) { return H.kvar; }, live: function (l) { return l.kvar; } }] }));
  EMS.registerView('trends', 'demand-mdi', lineTrend({ id: 'demand-mdi', title: 'Demand vs MDI', yName: 'kW', unit: 'kW', series: [
    { name: '15-min demand (hourly peak)', unit: 'kW', dp: 0, color: '#2E9E48', area: true, get: function (H) { return H.dem; }, live: function (l) { return l.dem; } },
    { name: 'Contract MDI ' + D.contractMdiKw + ' kW', unit: 'kW', dp: 0, color: '#DA5A5A', dashed: true, get: function (H) { return constArr(H, D.contractMdiKw); } }] }));

  /* ---------- Energy by Meter ---------- */
  EMS.registerView('trends', 'energy-meter', function (el) {
    var st = { period: 'last_7d', grain: 'day' };
    var cell = EMS.grid(el, { cols: 1, rows: 1, cells: [{}] })[0];
    function data(p) {
      var ms = D.meters().filter(function (m) { return !m.isTotal; });
      var res = ms.map(function (m) { var b = D.energy(m.id, p.from, p.to, st.grain); return { name: m.name, data: b.map(function (x) { return x.v == null ? null : Math.round(x.v); }), bins: b }; });
      return { res: res, bins: res.length ? res[0].bins : [] };
    }
    var g = EMS.gadget(cell, {
      title: 'Energy by Meter', subtitleTz: false, trendId: 'energy-meter', subtitle: function () { return period(st.period).sub + ' - kWh per ' + st.grain; },
      render: function (body, _p, info) { var g = info.gadget;
        var p = period(st.period), d = data(p), w = shell(body);
        var cats = d.bins.map(function (b) { return st.grain === 'hour' ? (p.to - p.from > 48 * HR ? F.dateShort(b.t) + ' ' + F.time(b.t) : F.time(b.t)) : F.dateShort(b.t); });
        var grainSel = h('span', { class: 'trends-seg' }, ['hour', 'day'].map(function (gr) { return h('button', { type: 'button', class: st.grain === gr ? 'on' : '', text: gr === 'hour' ? 'Hour' : 'Day', onclick: function () { st.grain = gr; g.refresh(); } }); }));
        w.appendChild(toolbar(st, g, p, grainSel, function () { return { filename: 'energy-by-meter-' + p.id + '-' + st.grain, headers: ['Time'].concat(d.res.map(function (r) { return r.name + ' (kWh)'; })), rows: d.bins.map(function (b, k) { return [F.dateTime(b.t)].concat(d.res.map(function (r) { return r.data[k] == null ? '' : r.data[k]; })); }) }; }));
        w.appendChild(legend(d.res.map(function (r, i) { var t = 0; r.data.forEach(function (v) { t += v || 0; }); return { name: r.name, color: PAL12[i % 12], val: t, unit: 'kWh', dp: 0 }; })).el);
        var inst = EMS.chart.stackedBar(chartBox(w), { categories: cats, legend: false, yName: 'kWh', unit: 'kWh', colors: PAL12, series: d.res.map(function (r) { return { name: r.name, data: r.data }; }) });
        addZoom(inst, 56);
      },
      toCsv: function () { var p = period(st.period), d = data(p); return { filename: 'energy-by-meter', headers: ['Time'].concat(d.res.map(function (r) { return r.name + ' (kWh)'; })), rows: d.bins.map(function (b, k) { return [F.dateTime(b.t)].concat(d.res.map(function (r) { return r.data[k] == null ? '' : r.data[k]; })); }) }; }
    });
  });

  /* ---------- New trend builder ---------- */
  var QTY = {
    kw: { label: 'kW', unit: 'kW', dp: 0, get: function (H) { return H.kw; }, live: function (l) { return l.kw; } },
    vln: { label: 'V L-N avg', unit: 'V', dp: 1, get: function (H) { return H.bins.map(function (b, k) { return H.vln[0][k] == null ? null : (H.vln[0][k] + H.vln[1][k] + H.vln[2][k]) / 3; }); }, live: function (l) { return (l.vln[0] + l.vln[1] + l.vln[2]) / 3; } },
    i: { label: 'I avg', unit: 'A', dp: 0, get: function (H) { return H.iavg; }, live: function (l) { return l.iavg; } },
    pf: { label: 'PF', unit: '', dp: 2, get: function (H) { return H.pf; }, live: function (l) { return l.pf; } },
    hz: { label: 'Hz', unit: 'Hz', dp: 2, get: function (H) { return H.hz; }, live: function (l) { return l.hz; } },
    kwh: { label: 'kWh', unit: 'kWh', dp: 0, get: function (H) { return H.kw; }, live: null }
  };
  EMS.registerView('trends', 'new', function (el) {
    var mlist = D.meters();
    var st = { period: 'last_24h', qty: 'kw', sel: [MAIN].concat(mlist.filter(function (m) { return !m.isTotal; }).slice(0, 2).map(function (m) { return m.id; })), tiles: false, warn: false };
    st.plotted = { sel: st.sel.slice(), qty: st.qty, tiles: false, period: st.period };
    var cell = EMS.grid(el, { cols: 1, rows: 1, cells: [{}] })[0];
    function seriesOf(pl) {
      var p = period(pl.period), q = QTY[pl.qty], ids = pl.sel.slice(0, 6);
      return { p: p, q: q, list: ids.map(function (id, i) { var H = hist(id, p); return { id: id, name: D.node(id).name, color: PAL12[i], data: q.get(H), H: H }; }) };
    }
    var g = EMS.gadget(cell, {
      title: 'New trend', subtitleTz: false, trendId: 'new',
      subtitle: function () { var pl = st.plotted; return QTY[pl.qty].label + ' - ' + period(pl.period).sub; },
      render: function (body, _p, info) { var g = info.gadget;
        var w = shell(body), C = EMS.colors();
        var cbs = h('div', { class: 'trends-meters' });
        mlist.forEach(function (m) {
          var cb = h('input', { type: 'checkbox' }); cb.checked = st.sel.indexOf(m.id) >= 0;
          cb.addEventListener('change', function () { st.sel = mlist.map(function (x) { return x.id; }).filter(function (id) { return id === m.id ? cb.checked : st.sel.indexOf(id) >= 0; }); warn.style.display = st.sel.length > 6 ? '' : 'none'; cnt.textContent = st.sel.length + ' selected'; });
          cbs.appendChild(h('label', { class: 'trends-mrow' }, cb, h('span', { text: m.name })));
        });
        var qs = h('select', { class: 'g-select', 'aria-label': 'Quantity' }); Object.keys(QTY).forEach(function (k) { qs.appendChild(h('option', { value: k, text: QTY[k].label })); }); qs.value = st.qty;
        qs.addEventListener('change', function () { st.qty = qs.value; });
        var ps = h('select', { class: 'g-select', 'aria-label': 'Period' }); PERIODS.forEach(function (x) { ps.appendChild(h('option', { value: x[0], text: x[1] })); }); ps.value = st.period;
        ps.addEventListener('change', function () { st.period = ps.value; });
        var tl = h('input', { type: 'checkbox' }); tl.checked = st.tiles; tl.addEventListener('change', function () { st.tiles = tl.checked; });
        var cnt = h('span', { class: 'trends-cnt', text: st.sel.length + ' selected' });
        var warn = h('div', { class: 'trends-warn', text: 'Maximum 6 series - only the first 6 selected meters will be plotted.' }); warn.style.display = st.sel.length > 6 ? '' : 'none';
        var plot = h('button', { class: 'trends-btn primary', type: 'button', text: 'Plot', onclick: function () { st.plotted = { sel: st.sel.slice(), qty: st.qty, tiles: st.tiles, period: st.period }; g.refresh(); } });
        var csv = h('button', { class: 'trends-btn', type: 'button', text: 'Export CSV', onclick: function () { var s = seriesOf(st.plotted); if (!s.list.length) { EMS.toast('Nothing plotted'); return; } EMS.downloadCsv('new-trend.csv', ['Time'].concat(s.list.map(function (x) { return x.name + ' (' + s.q.label + ')'; })), s.list[0].H.bins.map(function (b, k) { return [F.dateTime(b.t)].concat(s.list.map(function (x) { return x.data[k] == null ? '' : +(+x.data[k]).toFixed(3); })); })); } });
        w.appendChild(h('div', { class: 'trends-ctl' },
          h('div', { class: 'trends-ctl-m' }, h('div', { class: 'trends-lbl' }, h('span', { text: 'Meters' }), cnt), cbs),
          h('div', { class: 'trends-ctl-o' },
            h('label', { class: 'trends-fld' }, h('span', { text: 'Quantity' }), qs), h('label', { class: 'trends-fld' }, h('span', { text: 'Period' }), ps),
            h('label', { class: 'trends-chk' }, tl, h('span', { text: 'Stacked tiles (one chart per series)' })),
            h('div', { class: 'trends-acts' }, plot, csv), warn)));
        var pl = st.plotted, s = seriesOf(pl);
        if (!s.list.length) { w.appendChild(h('div', { class: 'trends-empty', text: 'Select at least one meter and press Plot.' })); return; }
        var cats = timeCats(s.list[0].H.bins, s.p);
        var lg = legend(s.list.map(function (x) { var k = lastIdx(x.data); return { name: x.name, color: x.color, val: k < 0 ? null : x.data[k], unit: s.q.unit, dp: s.q.dp }; }));
        w.appendChild(lg.el);
        var live = [];
        function liveUpdate() {
          if (!s.p.live || !s.q.live) return;
          s.list.forEach(function (x, i) { var lv = liveVals(x.id), k = lastIdx(x.data); if (!lv || k < 0) return; x.data[k] = s.q.live(lv); lg.set(i, x.data[k]); });
          live.forEach(function (f) { f(); });
        }
        if (pl.tiles) {
          var grid = h('div', { class: 'trends-tiles n' + s.list.length }); w.appendChild(grid);
          s.list.forEach(function (x, i) {
            var t = h('div', { class: 'trends-tile' }, h('div', { class: 'trends-tile-h' }, h('i', { style: { background: x.color } }), x.name + ' - ' + s.q.label)); var c = h('div', { class: 'trends-tile-c' }); t.appendChild(c); grid.appendChild(t);
            var inst = EMS.chart.line(c, { categories: cats, legend: false, yName: s.q.unit, unit: s.q.unit, series: [{ name: x.name, data: x.data, color: x.color }] });
            live.push(function () { inst.setOption({ series: [{ name: x.name, data: x.data }] }); });
          });
        } else {
          var inst = EMS.chart.line(chartBox(w), { categories: cats, legend: false, zoom: true, yName: s.q.unit, unit: s.q.unit, series: s.list.map(function (x) { return { name: x.name, data: x.data, color: x.color }; }) });
          inst.setOption({ grid: { bottom: 56 } }); addZoom(inst, 56);
          live.push(function () { inst.setOption({ series: s.list.map(function (x) { return { name: x.name, data: x.data }; }) }); });
        }
        if (s.p.live && s.q.live) lives.push({ body: body, tick: liveUpdate });
      },
      toCsv: function () { var s = seriesOf(st.plotted); return { filename: 'new-trend', headers: ['Time'].concat(s.list.map(function (x) { return x.name; })), rows: s.list.length ? s.list[0].H.bins.map(function (b, k) { return [F.dateTime(b.t)].concat(s.list.map(function (x) { return x.data[k] == null ? '' : +(+x.data[k]).toFixed(3); })); }) : [] }; }
    });
  });

  /* live ticks (every 5 s): drop renders that left the DOM */
  EMS.on('tick', function () {
    lives = lives.filter(function (l) { return l.body.isConnected; });
    lives.forEach(function (l) { try { l.tick(); } catch (e) { console.error(e); } });
  });
})();
