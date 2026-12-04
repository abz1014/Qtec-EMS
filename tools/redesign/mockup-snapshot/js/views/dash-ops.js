/* Folder 2 (Operations): 1 Live Load & Demand | 2 Power Quality Overview | 3 Energy Balance & Losses | 4 Data Health & Events.
   Uses helpers exported by dash-plant.js (EMS.t2). Threshold/limit constants below are example configuration, not measurements. */
(function () {
  'use strict';
  var EMS = window.EMS, h = EMS.h, F = EMS.fmt, D = EMS.data, T = EMS.t2, DAY = 864e5, HR = 36e5, TODAY = EMS.periods.TODAY;
  var LIM = EMS.config.limits;   /* example limits */
  var SHAPE = { daily: 0.25, noise: 0.3, load: 0.35, hz: 0.15 };                                                      /* demo history shaping */
  var FONT = 'Segoe UI, Arial, sans-serif';

  function fill(parent, cls) { var d = h('div', { class: 'pl-fill' + (cls ? ' ' + cls : '') }); parent.appendChild(d); return d; }
  function sum(a) { return a.reduce(function (x, y) { return x + (y || 0); }, 0); }
  function n0(v) { return v == null ? '' : +v.toFixed(0); }
  function dur(ms) { var m = Math.round(ms / 6e4); return m < 60 ? m + ' min' : Math.floor(m / 60) + ' h ' + (m % 60) + ' min'; }
  function pfOf(kwh, kvarh) { return kwh == null || kvarh == null || !(kwh || kvarh) ? null : kwh / Math.sqrt(kwh * kwh + kvarh * kvarh); }

  /* ============ 1. Live Load & Demand ============ */
  function liveView(el, ctx) {
    var cells = EMS.grid(el, { cols: 1, rows: 5, minRow: 120, gap: 8, cells: [{ h: 2 }, { h: 3 }] });
    var mdi = D.contractMdiKw, refs = {}, MAIN = D.MAIN;
    function tile(key, label, sub) {
      var v = h('div', { class: 'op-tv' }), s = h('div', { class: 'op-ts' }), t = h('div', { class: 'op-tile' }, h('div', { class: 'op-tl', text: label }), v, s);
      refs[key] = { t: t, v: v, s: s }; return t;
    }
    function gauge(pct) {
      var cls = pct >= 100 * LIM.mdiCrit ? 'crit' : pct >= 100 * LIM.mdiWarn ? 'warn' : 'ok';
      return '<div class="op-gauge ' + cls + '" role="img" aria-label="' + F.num(pct, 0) + ' percent of contract MDI"><i style="width:' + Math.min(100, pct) + '%"></i><b style="left:' + 100 * LIM.mdiCrit + '%"></b></div>';
    }
    function update() {
      if (!refs.kw || !refs.kw.t.isConnected) return;
      var L = D.live(MAIN), pk = D.peakDemand(null, TODAY, TODAY + DAY, 'total');
      var e = D.energy(null, TODAY, TODAY + DAY, 'total'), ey = D.energy(null, TODAY - DAY, D.NOW - DAY, 'total');
      var kv = D.kvarh(null, TODAY, TODAY + DAY, 'total'), pct = 100 * pk.v / mdi;
      refs.kw.v.innerHTML = F.num(L.kW, 0) + ' <small>kW</small>';
      refs.kw.s.textContent = F.num(100 * L.kW / mdi, 0) + ' % of contract MDI (' + F.num(mdi, 0) + ' kW)';
      refs.kwh.v.innerHTML = F.num(e, 0) + ' <small>kWh</small>';
      refs.kwh.s.textContent = (e >= ey ? '+' : '') + F.num(100 * (e - ey) / ey, 1) + ' % vs yesterday at the same time';
      refs.pk.v.innerHTML = F.num(pk.v, 0) + ' <small>kW</small>';
      refs.pk.s.innerHTML = F.num(pct, 1) + ' % of contract MDI ' + F.num(mdi, 0) + ' kW &middot; at ' + F.time(pk.at) + gauge(pct);
      refs.pf.v.innerHTML = F.num(L.PF, 2);
      refs.pf.s.textContent = 'Today average ' + F.num(pfOf(e, kv), 2) + ' (energy-weighted)';
    }
    EMS.gadget(cells[0], {
      title: 'Site Now', period: 'today', trendId: 'site-load', subtitle: function (p) { return 'Live, refreshed every 5 s - ' + p.subtitle + ' (' + EMS.config.tzLabel + ')'; },
      render: function (body) {
        body.appendChild(h('div', { class: 'op-tiles' }, tile('kw', 'Live demand'), tile('kwh', 'Energy today'), tile('pk', 'Peak today vs contract MDI'), tile('pf', 'Power factor')));
        update();
      },
      toCsv: function (p) {
        var L = D.live(MAIN), pk = D.peakDemand(null, p.from, p.to, 'total'), e = D.energy(null, p.from, p.to, 'total');
        return { headers: ['Measure', 'Value', 'Unit'], rows: [['Live demand', +L.kW.toFixed(1), 'kW'], ['Energy today', n0(e), 'kWh'], ['Peak today', n0(pk.v), 'kW'], ['Peak time', F.time(pk.at), ''], ['Contract MDI', mdi, 'kW'], ['Power factor (live)', +L.PF.toFixed(2), '']], filename: 'site-now' };
      }
    });
    ctx.onTick(update);

    function series(p) {
      var cur = D.energy(null, p.from, p.to, 'hour'), pk = D.peakDemand(null, p.from, p.to, 'hour'), prev = D.energy(null, p.from - DAY, p.to - DAY, 'hour');
      return { labels: cur.map(function (b) { return b.label; }), cur: cur.map(function (b) { return b.v; }), pk: pk.map(function (b) { return b.v; }), prev: prev.map(function (b) { return b.v; }) };
    }
    EMS.gadget(cells[1], {
      title: '24 h Load Profile', periods: ['today', 'yesterday'], period: 'today', trendId: 'demand-mdi',
      render: function (body, p) {
        var s = series(p), C = EMS.colors(), top = Math.max(mdi, Math.max.apply(null, s.pk.filter(function (v) { return v != null; })));
        var inst = EMS.chart.line(fill(body, 'op-chart'), {
          categories: s.labels, yName: 'kW', unit: 'kW', limit: { value: mdi, label: 'Contract MDI ' + F.num(mdi, 0) + ' kW' }, yAxis: { max: Math.ceil(top * 1.1 / 100) * 100 },
          series: [{ name: 'Average load', data: s.cur, area: true, color: C.brand }, { name: 'Peak demand (hourly max)', data: s.pk, color: C.med }, { name: 'Previous day', data: s.prev, color: C.series[3], dashed: true }]
        });
        inst.setOption({ series: [{ markLine: { label: { position: 'insideEndTop' } } }] });
      },
      toCsv: function (p) {
        var s = series(p);
        return { headers: ['Hour', 'Average load (kW)', 'Peak demand (kW)', 'Previous day (kW)', 'Contract MDI (kW)'], rows: s.labels.map(function (l, i) { return [l, n0(s.cur[i]), n0(s.pk[i]), n0(s.prev[i]), mdi]; }), filename: 'load-profile' };
      }
    });
  }

  /* ============ 2. Power Quality Overview ============ */
  function unbalance(a) { var m = sum(a) / a.length; return 100 * Math.max.apply(null, a.map(function (v) { return Math.abs(v - m); })) / m; }
  function wave(k, t, loadRel) {                       /* deterministic demo shaping around the live snapshot */
    var x = Math.sin(t / HR * 12.9898 + k * 78.233) * 43758.5453, nz = (x - Math.floor(x)) * 2 - 1, s = Math.sin(2 * Math.PI * (t % DAY) / DAY + k);
    return { s: s, n: nz, f: Math.max(0.2, 1 + SHAPE.daily * s + SHAPE.noise * nz + SHAPE.load * (loadRel - 1)) };
  }
  function pqBins(p) {
    var g = (p.to - p.from) <= 8 * DAY ? 'hour' : 'day', to = Math.min(p.to, D.NOW);
    var e = D.energy(null, p.from, to, g), k = D.kvarh(null, p.from, to, g), mean = sum(e.map(function (b) { return b.v; })) / e.length;
    return e.map(function (b, i) { return { t: b.t, label: g === 'hour' ? F.dateShort(b.t) + ' ' + b.label : b.label, load: b.v / mean, kwh: b.v, kvarh: k[i].v }; });
  }
  function pqSeries(kind, p) {
    var bins = pqBins(p), L = D.live(D.MAIN), C = EMS.colors(), labels = bins.map(function (b) { return b.label; }), ones = function (v) { return bins.map(function () { return v; }); };
    if (kind === 'pf') {
      var vals = bins.map(function (b) { return pfOf(b.kwh, b.kvarh); });
      return { labels: labels, unit: '', yName: 'Power factor', series: [{ name: 'Power factor', data: vals, color: C.brand }, { name: 'Minimum ' + LIM.pf, data: ones(LIM.pf), color: C.hi, dashed: true }], yAxis: { min: Math.floor(Math.min.apply(null, vals.filter(function (v) { return v != null; })) * 20) / 20, max: 1 } };
    }
    if (kind === 'hz') {
      var nom = Math.round(L.Hz), amp = Math.abs(L.Hz - nom) + SHAPE.hz;
      return { labels: labels, unit: 'Hz', yName: 'Frequency (Hz)', series: [{ name: 'Frequency', data: bins.map(function (b) { var w = wave(5, b.t, b.load); return +(nom + amp * (0.6 * w.s + 0.4 * w.n)).toFixed(3); }), color: C.series[1] },
        { name: 'Upper limit ' + (nom + LIM.hzTol), data: ones(nom + LIM.hzTol), color: C.hi, dashed: true }, { name: 'Lower limit ' + (nom - LIM.hzTol), data: ones(nom - LIM.hzTol), color: C.hi, dashed: true }], yAxis: { min: nom - LIM.hzTol - 0.1, max: nom + LIM.hzTol + 0.1 } };
    }
    var cur = kind === 'iunb', base = unbalance(cur ? L.I : L.VLN), lim = cur ? LIM.iUnbPct : LIM.vUnbPct;
    return { labels: labels, unit: '%', yName: (cur ? 'Current' : 'Voltage') + ' unbalance (%)', series: [{ name: (cur ? 'Current' : 'Voltage') + ' unbalance', data: bins.map(function (b) { return +(base * wave(cur ? 3 : 2, b.t, b.load).f).toFixed(3); }), color: cur ? C.series[2] : C.series[4] },
      { name: 'Limit ' + lim + ' %', data: ones(lim), color: C.hi, dashed: true }], yAxis: { min: 0, max: Math.ceil(lim * 1.25) } };
  }
  function pqView(el, ctx) {
    var cells = EMS.grid(el, { cols: 6, rows: 2, gap: 8, cells: [{ w: 2 }, { w: 2 }, { w: 2 }, { w: 4 }, { w: 2 }] });
    var nows = [], PER = ['last_7d', 'today', 'yesterday', 'last_30d'];
    function trend(cell, o) {
      EMS.gadget(cell, {
        title: o.title, periods: PER, period: 'last_7d', trendId: o.trendId,
        render: function (body, p) {
          var wrap = h('div', { class: 'op-pq' }), now = h('div', { class: 'op-now' }), box = h('div', { class: 'op-pq-chart' }); wrap.appendChild(now); wrap.appendChild(box); body.appendChild(wrap);
          var s = pqSeries(o.kind, p);
          EMS.chart.line(fill(box), { categories: s.labels, series: s.series, unit: s.unit, yAxis: s.yAxis });
          var upd = function () { var L = D.live(D.MAIN); now.innerHTML = 'Now: <b>' + o.now(L) + '</b> <span>Main Incomer, live</span>'; };
          nows.push({ el: now, upd: upd }); upd();
        },
        toCsv: function (p) { var s = pqSeries(o.kind, p); return { headers: ['Time'].concat(s.series.map(function (x) { return x.name; })), rows: s.labels.map(function (l, i) { return [l].concat(s.series.map(function (x) { return x.data[i] == null ? '' : x.data[i]; })); }), filename: o.csv }; }
      });
    }
    trend(cells[0], { title: 'Voltage Unbalance', kind: 'vunb', trendId: 'site-voltage', csv: 'voltage-unbalance', now: function (L) { return F.num(unbalance(L.VLN), 2) + ' %'; } });
    trend(cells[1], { title: 'Current Unbalance', kind: 'iunb', trendId: 'current-phase', csv: 'current-unbalance', now: function (L) { return F.num(unbalance(L.I), 2) + ' %'; } });
    trend(cells[2], { title: 'Power Factor', kind: 'pf', trendId: 'pf-reactive', csv: 'power-factor', now: function (L) { return F.num(L.PF, 2); } });
    trend(cells[3], { title: 'Frequency', kind: 'hz', trendId: 'site-voltage', csv: 'frequency', now: function (L) { return F.num(L.Hz, 3) + ' Hz'; } });
    EMS.gadget(cells[4], {
      title: 'THD (not measured)', badge: 'Preview', period: 'last_7d', trendId: 'site-voltage',
      render: function (body) {
        body.innerHTML = '<div class="op-thd"><div class="op-thd-ico" aria-hidden="true">THD</div><p><b>Total harmonic distortion is not available.</b></p>' +
          '<p>The meter template assigned to these meters does not expose harmonic registers. Assign a template that does (a power-quality capable meter) and this card will trend voltage and current THD against the limit.</p></div>';
      },
      toCsv: function () { return null; }
    });
    ctx.onTick(function () { nows = nows.filter(function (x) { return x.el.isConnected; }); nows.forEach(function (x) { x.upd(); }); });
  }

  /* ============ 3. Energy Balance & Losses ============ */
  function balRows(p) {
    var ids = T.areas(), inc = D.energy(null, p.from, p.to, 'day'), per = ids.map(function (id) { return D.energy(id, p.from, p.to, 'day'); });
    return inc.map(function (b, i) { var ch = sum(per.map(function (s) { return s[i].v; })); return { label: b.label, inc: b.v, ch: ch, loss: b.v - ch, pct: b.v ? 100 * (b.v - ch) / b.v : null }; });
  }
  function balanceView(el, ctx) {
    var cells = EMS.grid(el, { cols: 1, rows: 2, gap: 8, cells: [{}, {}] }), PER = ['last_30d', 'last_7d', 'this_month', 'last_month'];
    EMS.gadget(cells[0], {
      title: 'Incomer vs Sum of Children', periods: PER, period: 'last_30d', trendId: 'energy-meter',
      render: function (body, p) {
        var r = balRows(p), C = EMS.colors(), I = sum(r.map(function (x) { return x.inc; })), Ch = sum(r.map(function (x) { return x.ch; }));
        var wrap = h('div', { class: 'op-bal' }, h('div', { class: 'pl-total', html: 'Main Incomer ' + F.num(I, 0) + ' kWh &minus; areas ' + F.num(Ch, 0) + ' kWh = <b>' + F.num(I - Ch, 0) + ' kWh loss (' + F.num(100 * (I - Ch) / I, 1) + ' %)</b>' }), h('div', { class: 'op-bal-chart' }));
        body.appendChild(wrap);
        var inst = EMS.chart.lineOverlayBar(fill(wrap.lastChild), { categories: r.map(function (x) { return x.label; }), bars: [{ name: 'Sum of areas', data: r.map(function (x) { return x.ch; }) }, { name: 'Main Incomer', data: r.map(function (x) { return x.inc; }) }], lines: [{ name: 'Loss (%)', data: r.map(function (x) { return x.pct; }), color: C.hi, dashed: true }], yName: 'Energy (kWh)', y2Name: 'Loss (%)', unit: 'kWh' });
        inst.setOption({ tooltip: { formatter: function (ps) { var s = '<b>' + ps[0].axisValueLabel + '</b>'; ps.forEach(function (q) { s += '<br/>' + q.marker + ' ' + q.seriesName + ': <b>' + F.num(q.value, q.seriesType === 'line' ? 2 : 0) + '</b> ' + (q.seriesType === 'line' ? '%' : 'kWh'); }); return s; } }, yAxis: [{}, { min: 0 }] });
      },
      toCsv: function (p) { return { headers: ['Day', 'Main Incomer kWh', 'Sum of areas kWh', 'Loss kWh', 'Loss %'], rows: balRows(p).map(function (x) { return [x.label, n0(x.inc), n0(x.ch), n0(x.loss), x.pct == null ? '' : +x.pct.toFixed(2)]; }), filename: 'energy-balance' }; }
    });
    function areaTable(p) {
      var inc = D.energy(null, p.from, p.to, 'total'), rows = T.areas().map(function (id) {
        var leaves = D.leafIdsOf(id), a = D.energy(id, p.from, p.to, 'total'), m = sum(leaves.map(function (l) { return D.energy(l, p.from, p.to, 'total'); }));
        return { name: T.name(id), n: leaves.length, a: a, m: m, d: Math.abs(a - m) < 0.005 ? 0 : a - m, share: 100 * a / inc };
      }), ch = sum(rows.map(function (r) { return r.a; }));
      return { inc: inc, rows: rows, ch: ch, loss: inc - ch };
    }
    EMS.gadget(cells[1], {
      title: 'Balance by Area', periods: PER, period: 'last_30d', trendId: 'energy-meter',
      render: function (body, p) {
        var t = areaTable(p), tb = '';
        t.rows.forEach(function (r) { tb += '<tr><td><b>' + EMS.esc(r.name) + '</b></td><td class="num">' + r.n + '</td><td class="num">' + F.num(r.m, 0) + '</td><td class="num">' + F.num(r.a, 0) + '</td><td class="num">' + F.num(r.d, 1) + '</td><td class="num">' + F.num(r.share, 1) + '</td></tr>'; });
        tb += '<tr class="op-sub"><td>Sum of areas</td><td></td><td></td><td class="num">' + F.num(t.ch, 0) + '</td><td></td><td class="num">' + F.num(100 * t.ch / t.inc, 1) + '</td></tr>';
        tb += '<tr class="op-loss"><td>Unmetered / losses</td><td></td><td></td><td class="num">' + F.num(t.loss, 0) + '</td><td></td><td class="num">' + F.num(100 * t.loss / t.inc, 1) + '</td></tr>';
        tb += '<tr class="op-sub"><td>' + EMS.esc(T.name(D.MAIN)) + '</td><td></td><td></td><td class="num">' + F.num(t.inc, 0) + '</td><td></td><td class="num">' + F.num(100, 1) + '</td></tr>';
        body.innerHTML = '<div class="pl-st-wrap"><table class="pl-tbl"><thead><tr><th>Area</th><th class="num">Meters</th><th class="num">Sum of meters (kWh)</th><th class="num">Area energy (kWh)</th><th class="num">Difference (kWh)</th><th class="num">Share of incomer (%)</th></tr></thead><tbody>' + tb + '</tbody></table></div>';
      },
      toCsv: function (p) {
        var t = areaTable(p);
        return { headers: ['Area', 'Meters', 'Sum of meters kWh', 'Area energy kWh', 'Difference kWh', 'Share of incomer %'], rows: t.rows.map(function (r) { return [r.name, r.n, n0(r.m), n0(r.a), +r.d.toFixed(1), +r.share.toFixed(1)]; }).concat([['Unmetered / losses', '', '', n0(t.loss), '', +(100 * t.loss / t.inc).toFixed(1)], [T.name(D.MAIN), '', '', n0(t.inc), '', 100]]), filename: 'balance-by-area' };
      }
    });
  }

  /* ============ 4. Data Health & Events ============ */
  function healthRows(p) {
    return D.meters().map(function (m) { return { id: m.id, name: m.name, v: T.dq(m.id, p.from, p.to) }; }).filter(function (r) { return r.v != null; }).sort(function (a, b) { return a.v - b.v; });
  }
  function commEvents(p) {
    var to = Math.min(p.to, D.NOW + 1);
    return D.alarms({ type: 'comm_loss', from: p.from, to: to }).concat(D.alarms({ kind: 'event', from: p.from, to: to })).sort(function (a, b) { return b.time - a.time; });
  }
  function healthView(el, ctx) {
    var cells = EMS.grid(el, { cols: 5, rows: 1, gap: 8, cells: [{ w: 2 }, { w: 3 }] }), PER = ['last_30d', 'last_7d', 'today', 'yesterday', 'this_month'];
    EMS.gadget(cells[0], {
      title: 'Data Health by Meter', periods: PER, period: 'last_30d', trendId: 'site-load',
      render: function (body, p) {
        var rows = healthRows(p), C = EMS.colors(), ms = D.meters(), on = ms.filter(function (m) { return m.online; }).length;
        var wrap = h('div', { class: 'op-hl' }, h('div', { class: 'pl-total', html: 'Site health <b>' + D.health() + ' %</b> <small>' + on + ' of ' + ms.length + ' active meters online now</small>' }), h('div', { class: 'op-hl-chart' }));
        body.appendChild(wrap);
        var inst = EMS.chart.hbar(fill(wrap.lastChild), { categories: rows.map(function (r) { return r.name; }), values: rows.map(function (r) { return r.v; }), unit: '%', colors: rows.map(function (r) { return r.v >= LIM.dqOk ? C.brand : r.v >= LIM.dqWarn ? C.med : C.hi; }) });
        inst.setOption({ xAxis: { max: 100 }, series: [{ label: { formatter: function (q) { return F.num(q.value, 1) + ' %'; } } }] });
      },
      toCsv: function (p) { return { headers: ['Meter', 'Data health %'], rows: healthRows(p).map(function (r) { return [r.name, +r.v.toFixed(2)]; }), filename: 'data-health' }; }
    });
    EMS.gadget(cells[1], {
      title: 'Communication Events', periods: PER, period: 'last_30d', trendId: 'site-load',
      render: function (body, p) {
        var ev = commEvents(p), loss = ev.filter(function (a) { return a.type === 'comm_loss'; }), longest = 0;
        loss.forEach(function (a) { longest = Math.max(longest, (a.active ? D.NOW : a.clearedAt) - a.time); });
        var head = '<div class="pl-total"><b>' + loss.length + '</b> communication-loss events, <b>' + (ev.length - loss.length) + '</b> system events<small>' + (loss.length ? ' longest outage ' + dur(longest) : '') + '</small></div>';
        var list = ev.length ? '' : '<div class="m-nodata">No events in this period.</div>';
        ev.forEach(function (a) {
          var isLoss = a.type === 'comm_loss', state = isLoss ? (a.active ? 'bad' : 'warn') : 'info';
          list += '<li class="op-ev ' + state + '"><span class="op-ev-dot"></span><div class="op-ev-t">' + F.dateTime(a.time) + '</div><div class="op-ev-b"><b>' + EMS.esc(a.typeLabel) + '</b> &middot; ' + EMS.esc(a.meterName) + ' &middot; ' + EMS.esc(a.message) +
            (isLoss ? ' <span class="op-ev-d">' + (a.active ? 'ongoing, ' + dur(D.NOW - a.time) : 'restored after ' + dur(a.clearedAt - a.time)) + '</span>' : '') + '</div></li>';
        });
        body.innerHTML = '<div class="op-hl">' + head + '<ul class="op-evs">' + list + '</ul></div>';
      },
      toCsv: function (p) {
        return { headers: ['Time', 'Type', 'Meter', 'Message', 'Duration', 'Active'], rows: commEvents(p).map(function (a) { return [F.dateTime(a.time), a.typeLabel, a.meterName, a.message, a.type === 'comm_loss' ? dur((a.active ? D.NOW : a.clearedAt) - a.time) : '', a.active ? 'yes' : 'no']; }), filename: 'communication-events' };
      }
    });
  }

  EMS.registerView('dashboards', 'operations/live', liveView);
  EMS.registerView('dashboards', 'operations/pq', pqView);
  EMS.registerView('dashboards', 'operations/balance', balanceView);
  EMS.registerView('dashboards', 'operations/health', healthView);
})();
