/* Device page  #/diagrams/device/<meterId>  - tabs: Volts/Amps, Power Quality, Energy & Demand, Logs, Setup (read-only).
   Everything is derived from EMS.data (live(), energy(), kvarh(), alarms(), node()). */
(function () {
  'use strict';
  var EMS = window.EMS, h = EMS.h, F = EMS.fmt, esc = EMS.esc;
  var DAY = 864e5, CT_STD = [100, 150, 200, 250, 300, 400, 600, 800, 1000, 1500, 2000, 2500, 3000];

  function avg(a) { return a.reduce(function (s, v) { return s + v; }, 0) / a.length; }
  function ll(a, b) { return Math.sqrt(a * a + b * b + a * b); }              /* 120 deg apart */
  function unbal(a) { var m = avg(a), mx = Math.max.apply(null, a.map(function (v) { return Math.abs(v - m); })); return m ? 100 * mx / m : 0; }
  function inN(I) { var a = I[0], b = I[1], c = I[2]; return Math.sqrt(Math.max(0, a * a + b * b + c * c - a * b - b * c - c * a)); }
  function dayStart() { return Math.floor(EMS.data.clockNow() / DAY) * DAY; }
  function monthStart() { var d = new Date(EMS.data.clockNow()); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1); }
  function prioPill(p) { return '<span class="dg-prio p-' + p + '">' + ({ H: 'High', M: 'Medium', L: 'Low' }[p] || p) + '</span>'; }

  function tile(label, id, sub) { return '<div class="dg-tile"><span>' + label + '</span><b id="' + id + '">—</b>' + (sub ? '<em>' + sub + '</em>' : '') + '</div>'; }

  /* 15-minute demand profile for today, derived from hourly kWh with a small deterministic intra-hour shape that keeps each hour's mean */
  function profile15(id) {
    var D = EMS.data, from = dayStart(), hrs = D.energy(id, from, D.NOW, 'hour'), seed = 0, k, out = { labels: [], v: [] };
    for (k = 0; k < id.length; k++) seed = (seed * 31 + id.charCodeAt(k)) % 997;
    hrs.forEach(function (b, i) {
      if (b.v == null) return;
      var j = [0, 1, 2, 3].map(function (q) { return Math.sin((seed + 1) * 12.9898 + (i * 4 + q) * 78.233) * 43758.5453 % 1; }).map(function (x) { return 0.05 * (Math.abs(x) - 0.5) * 2; });
      var m = avg(j), vals = j.map(function (x) { return b.v * (1 + x - m); });
      vals.forEach(function (v, q) { out.labels.push(F.pad(i) + ':' + F.pad(q * 15)); out.v.push(+v.toFixed(1)); });
    });
    return out;
  }
  function ctFor(id) { /* smallest standard CT that carries 1.25 x the highest hourly kW of the last 30 days */
    var D = EMS.data, to = D.NOW, pk = D.peakDemand(id, to - 30 * DAY, to, 'total').v, I = pk * 1000 / (Math.sqrt(3) * 400 * 0.85) * 1.25;
    return CT_STD.filter(function (c) { return c >= I; })[0] || CT_STD[CT_STD.length - 1];
  }

  function notFound(el, id) {
    var c = h('div', { class: 'gadget dg-dev' }, h('div', { class: 'g-head' }, h('div', { class: 'g-titles' }, h('h2', { class: 'g-title', text: 'Meter not found' }))),
      h('div', { class: 'g-body dg-pad' }, h('p', { text: 'No active meter "' + id + '" in the hierarchy (it may be retired).' }), h('a', { class: 'btn-ghost dg-back', href: '#/diagrams/one-line', text: '← One-line Diagram' })));
    el.appendChild(c);
  }

  function render(el, ctx) {
    var D = EMS.data, id = ctx.params.meterId, node = id && D.node(id);
    if (!node || !node.meter || node.retired) { notFound(el, id || ''); return; }
    var info = D.allMeters().filter(function (m) { return m.id === id; })[0] || {};
    var area = EMS.dg.areaName(id);
    var statusEl = h('span', { class: 'dg-pill' });
    var tabs = [['va', 'Volts / Amps'], ['pq', 'Power Quality'], ['ed', 'Energy & Demand'], ['logs', 'Logs'], ['setup', 'Setup']];
    var panel = h('div', { class: 'dg-panel' }), tabBar = h('div', { class: 'dg-tabs', role: 'tablist' }), cur = null, btns = {};
    var head = h('div', { class: 'dg-dev-head' },
      h('div', null,
        h('nav', { class: 'dg-crumb', 'aria-label': 'Breadcrumb' }, h('a', { href: '#/diagrams/one-line', text: 'One-line Diagram' }), h('span', { text: '›' }), h('a', { href: '#/diagrams/one-line', title: 'Show on the one-line diagram', text: area || 'Site' }), h('span', { text: '›' }), h('b', { text: node.name })),
        h('div', { class: 'dg-dev-title' }, h('img', { src: 'assets/icons/sld/meter.svg', alt: '', width: 30, height: 30 }), h('h2', { class: 'g-title', text: node.name }), statusEl)),
      h('a', { class: 'btn-ghost dg-back', href: '#/diagrams/one-line', text: '← Back to One-line Diagram' }));
    var card = h('div', { class: 'gadget dg-dev' }, head, tabBar, panel);
    el.appendChild(card);
    tabs.forEach(function (t) {
      var b = h('button', { type: 'button', class: 'dg-tab', role: 'tab', text: t[1], onclick: function () { show(t[0]); } }); btns[t[0]] = b; tabBar.appendChild(b);
    });
    function live() { return D.live(id); }
    function setStatus() { var L = live(), on = !!(L && L.online); statusEl.className = 'dg-pill ' + (on ? 'ok' : 'bad'); statusEl.textContent = on ? 'Online' : 'Offline'; }
    setStatus(); ctx.onTick(setStatus);
    /* a tab's live callback stops when its panel is replaced */
    function tickTab(fn) { var token = cur; fn(); ctx.onTick(function () { if (cur === token && panel.isConnected) fn(); }); }
    function offlineBanner() { var L = live(); return L && !L.online ? '<div class="dg-banner">Meter offline - last seen ' + F.dateTime(L.lastSeen) + ' (' + EMS.dg.since(D.clockNow() - L.lastSeen) + ' ago). Live values are not available.</div>' : ''; }
    function $(sel) { return panel.querySelector(sel); }
    function set(sel, v) { var e = $(sel); if (e) e.textContent = v; }

    var T = {};
    T.va = function () {
      panel.innerHTML = '<div id="dg-off"></div><div class="dg-tiles">' + tile('Power', 'v-kw') + tile('Voltage L-L (avg)', 'v-ll') + tile('Current (avg)', 'v-ia') + tile('Power factor', 'v-pf') + tile('Frequency', 'v-hz') + '</div>' +
        '<table class="dg-tbl"><thead><tr><th>Phase</th><th>Voltage L-N (V)</th><th>Pair</th><th>Voltage L-L (V)</th><th>Current (A)</th></tr></thead><tbody>' +
        ['L1', 'L2', 'L3'].map(function (p, i) { return '<tr><th>' + p + '</th><td id="vn' + i + '"></td><td>' + p + '-' + ['L2', 'L3', 'L1'][i] + '</td><td id="vl' + i + '"></td><td id="ia' + i + '"></td></tr>'; }).join('') +
        '<tr><th>N</th><td>—</td><td>—</td><td>—</td><td id="ia3"></td></tr></tbody></table><div class="dg-note">L-L voltages and neutral current are derived from the three phase values (120° phasors).</div>';
      tickTab(function () {
        var L = live(), on = L && L.online;
        $('#dg-off').innerHTML = offlineBanner();
        var d = function (v, dp, u) { return on ? F.num(v, dp) + (u ? ' ' + u : '') : '—'; };
        set('#v-kw', d(L && L.kW, 1, 'kW')); set('#v-ll', d(L && L.VLL, 1, 'V')); set('#v-ia', d(L && avg(L.I), 1, 'A')); set('#v-pf', d(L && L.PF, 2)); set('#v-hz', d(L && L.Hz, 2, 'Hz'));
        [0, 1, 2].forEach(function (i) {
          set('#vn' + i, d(L && L.VLN[i], 1)); set('#vl' + i, d(L && ll(L.VLN[i], L.VLN[(i + 1) % 3]), 1)); set('#ia' + i, d(L && L.I[i], 1));
        });
        set('#ia3', d(L && inN(L.I), 1));
      });
    };
    T.pq = function () {
      panel.innerHTML = '<div id="dg-off"></div><div class="dg-tiles">' + tile('Voltage unbalance', 'p-vu') + tile('Current unbalance', 'p-iu') + tile('Power factor', 'p-pf') + tile('Frequency', 'p-hz') +
        '<div class="dg-tile"><span>THD (V / I)</span><b>—</b><em class="dg-badge-nm">not measured by template</em></div></div>' +
        '<div class="dg-charts"><div class="dg-ch"><h3>Power factor today (hourly, from kWh and kvarh)</h3><div class="dg-c" id="c-pf"></div></div>' +
        '<div class="dg-ch"><h3>Frequency (live samples, 5 s)</h3><div class="dg-c" id="c-hz"></div></div>' +
        '<div class="dg-ch"><h3>Voltage unbalance (live samples, 5 s)</h3><div class="dg-c" id="c-vu"></div></div></div>';
      var from = dayStart(), kwh = D.energy(id, from, D.NOW, 'hour'), kv = D.kvarh(id, from, D.NOW, 'hour');
      var pf = kwh.map(function (b, i) { var q = kv[i].v; return b.v == null ? null : +(b.v / Math.sqrt(b.v * b.v + q * q)).toFixed(3); });
      var cPf = EMS.chart.line($('#c-pf'), { categories: kwh.map(function (b) { return b.label; }), series: [{ name: 'Power factor', data: pf, area: true }], yName: 'PF', unit: '', yAxis: { min: 0.7, max: 1 } });
      var tsL = [], hz = [], vu = [];
      var cHz = EMS.chart.line($('#c-hz'), { categories: [], series: [{ name: 'Frequency', data: [] }], yName: 'Hz', unit: 'Hz', yAxis: { scale: true } });
      var cVu = EMS.chart.line($('#c-vu'), { categories: [], series: [{ name: 'Voltage unbalance', data: [], color: '#3e78c2' }], yName: '%', unit: '%', yAxis: { scale: true, min: 0 } });
      function push(ch, cats, data) { ch.setOption({ xAxis: { data: cats }, series: [{ data: data, showSymbol: data.length < 4 }] }); }
      tickTab(function () {
        var L = live(), on = L && L.online;
        $('#dg-off').innerHTML = offlineBanner();
        set('#p-vu', on ? F.num(unbal(L.VLN), 2) + ' %' : '—'); set('#p-iu', on ? F.num(unbal(L.I), 2) + ' %' : '—');
        set('#p-pf', on ? F.num(L.PF, 2) : '—'); set('#p-hz', on ? F.num(L.Hz, 2) + ' Hz' : '—');
        if (on) {
          tsL.push(F.timeSec(D.clockNow())); hz.push(+L.Hz.toFixed(3)); vu.push(+unbal(L.VLN).toFixed(2));
          if (tsL.length > 60) { tsL.shift(); hz.shift(); vu.shift(); }
          push(cHz, tsL.slice(), hz.slice()); push(cVu, tsL.slice(), vu.slice());
        }
      });
    };
    T.ed = function () {
      var isMain = !!node.isTotal;
      panel.innerHTML = '<div class="dg-tiles">' + tile('Active energy today', 'e-t') + tile('Active energy this month', 'e-m') + tile('Active energy since 01 Nov 2024', 'e-a') +
        tile('Reactive energy today', 'k-t') + tile('Reactive energy this month', 'k-m') + tile('Reactive energy since 01 Nov 2024', 'k-a') + '</div>' +
        '<div class="dg-tiles dg-tiles2">' + tile('Peak demand today', 'd-pk', '') + tile('Peak demand this month', 'd-pm', '') + tile(isMain ? 'Today peak vs contract MDI' : 'Today peak, share of contract MDI', 'd-pp', 'contract MDI ' + F.num(D.contractMdiKw, 0) + ' kW') + tile(isMain ? 'Month peak vs contract MDI' : 'Month peak, share of contract MDI', 'd-mp') + '</div>' +
        '<div class="dg-ch dg-wide"><h3>15-minute demand profile today (kW)</h3><div class="dg-c dg-tall" id="c-dp"></div></div>' +
        '<div class="dg-note">The 15-minute profile is derived from the hourly energy data of the demo generator.</div>';
      var ds = dayStart(), ms = monthStart(), n = D.NOW;
      set('#e-t', F.num(D.energy(id, ds, n, 'total'), 0) + ' kWh'); set('#e-m', F.num(D.energy(id, ms, n, 'total'), 0) + ' kWh'); set('#e-a', F.num(D.energy(id, D.START, n, 'total'), 0) + ' kWh');
      set('#k-t', F.num(D.kvarh(id, ds, n, 'total'), 0) + ' kvarh'); set('#k-m', F.num(D.kvarh(id, ms, n, 'total'), 0) + ' kvarh'); set('#k-a', F.num(D.kvarh(id, D.START, n, 'total'), 0) + ' kvarh');
      var pr = profile15(id), mx = Math.max.apply(null, pr.v), at = pr.labels[pr.v.indexOf(mx)];
      var pm = D.peakDemand(id, ms, n, 'total');
      set('#d-pk', F.num(mx, 1) + ' kW at ' + at); set('#d-pp', F.num(100 * mx / D.contractMdiKw, 1) + ' %');
      set('#d-pm', F.num(pm.v, 1) + ' kW at ' + F.dateShort(pm.at) + ' ' + F.time(pm.at)); set('#d-mp', F.num(100 * pm.v / D.contractMdiKw, 1) + ' %');
      var o = { categories: pr.labels, series: [{ name: 'Demand (15 min)', data: pr.v }], yName: 'kW', unit: 'kW', legend: false };
      if (isMain) o.limit = { value: D.contractMdiKw, label: 'Contract MDI ' + F.num(D.contractMdiKw, 0) + ' kW' };
      EMS.chart.bar($('#c-dp'), o);
    };
    T.logs = function () {
      var list = D.alarms({ meterId: id }).slice(0, 60);
      panel.innerHTML = list.length ? '<div class="dg-scroll"><table class="dg-tbl dg-logs"><thead><tr><th>Time</th><th>Type</th><th>Priority</th><th>Message</th><th>Value</th><th>State</th></tr></thead><tbody>' +
        list.map(function (a) { return '<tr><td>' + F.dateTime(a.time) + '</td><td>' + esc(a.typeLabel) + '</td><td>' + prioPill(a.priority) + '</td><td>' + esc(a.message) + '</td><td>' + (a.value == null ? '—' : F.num(a.value, a.unit === 'kW' ? 0 : 2) + ' ' + esc(a.unit || '')) + '</td><td>' + (a.active ? (a.acked ? 'Active, acknowledged' : 'Active') : 'Cleared ' + F.time(a.clearedAt)) + '</td></tr>'; }).join('') + '</tbody></table></div>' :
        '<div class="dg-empty">No events recorded for this meter.</div>';
    };
    T.setup = function () {
      var L = D.leafMeterIds().indexOf(id) >= 0 ? 'Feeder meter' : 'Incomer (site total)', ct = ctFor(id);
      var rows = [['Meter name', node.name], ['Meter ID', id], ['Role', L], ['Area', area || 'Site'], ['Meter template', 'Schneider PM5500 (example)'], ['Protocol', 'Modbus TCP via gateway ' + (info.gateway || '-')], ['Modbus address (unit ID)', info.unit == null ? '-' : String(info.unit)],
        ['Poll interval', '5 s'], ['CT ratio', ct + ' : 5 A (derived from observed load)'], ['VT ratio', 'Direct connection (1 : 1), 400 V L-L'], ['Nominal voltage', '230 V L-N / 400 V L-L'], ['Nominal frequency', '50 Hz'],
        ['Measured quantities', 'V L-N, V L-L, I per phase and N, kW, kvar, kVA, PF, Hz, kWh, kvarh'], ['THD', 'Not measured by template']];
      panel.innerHTML = '<div class="dg-note dg-ro">Read-only view. Meter configuration is changed under Setup.</div><dl class="dg-dl">' + rows.map(function (r) { return '<dt>' + esc(r[0]) + '</dt><dd>' + esc(r[1]) + '</dd>'; }).join('') + '</dl>';
    };
    function show(k) {
      cur = {}; EMS.chart.gc();
      Object.keys(btns).forEach(function (x) { btns[x].classList.toggle('active', x === k); btns[x].setAttribute('aria-selected', x === k ? 'true' : 'false'); });
      T[k]();
      /* keep the active tab in the URL without firing hashchange (no re-render) */
      try { var nh = '#/diagrams/device/' + encodeURIComponent(id) + (k === 'va' ? '' : '?tab=' + k); if (location.hash !== nh) history.replaceState(null, '', nh); } catch (e) { /* file:// quirks */ }
    }
    var q0 = ctx.params && ctx.params.query && ctx.params.query.tab;
    show(btns[q0] ? q0 : 'va');
    el._show = show;
  }
  EMS.registerView('diagrams', 'device', render);
})();
