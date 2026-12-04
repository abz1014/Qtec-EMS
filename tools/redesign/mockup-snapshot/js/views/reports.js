/* Reports: 6 templates (parameter card -> generated report with print + CSV). Exposes EMS.reportKit for Saved Reports. */
(function () {
  'use strict';
  var EMS = window.EMS, h = EMS.h, F = EMS.fmt, D = EMS.data, DAY = 864e5, HR = 36e5;

  function ymd(ms) { var d = new Date(ms); return d.getUTCFullYear() + '-' + F.pad(d.getUTCMonth() + 1) + '-' + F.pad(d.getUTCDate()); }
  function parseYmd(s) { var p = s.split('-'); return Date.UTC(+p[0], +p[1] - 1, +p[2]); }
  function rangeText(from, to) { var a = from, b = to - DAY; return a >= b ? F.date(a) : F.date(a) + ' to ' + F.date(b); }
  function nz(v) { return v == null ? 0 : v; }
  function trimBins(b) { var n = b.length; while (n > 0 && b[n - 1].v == null) n--; return b.slice(0, n); }

  function srcNames(sel) { return D.resolve(sel).map(function (id) { return D.node(id).name; }); }
  function scopeSet(sel) {
    var set = {};
    D.resolve(sel).forEach(function (id) { set[id] = 1; D.leafIdsOf(id).forEach(function (x) { set[x] = 1; }); });
    return set;
  }
  function srcText(sel) { return (!sel || !sel.length) ? 'Site total (' + D.node(D.MAIN).name + ')' : srcNames(sel).join(', '); }

  var TPL = {
    'energy-usage': {
      title: 'Energy Usage', preview: false, desc: 'Energy consumed (kWh) per hour, day or month for the selected meters, with cost and carbon.',
      build: function (d) {
        var b = trimBins(D.energy(d.sel, d.from, d.to, d.grain)), tot = D.energy(d.sel, d.from, d.to, 'total');
        var cost = D.cost(d.sel, d.from, d.to, 'total'), co2 = D.carbon(d.sel, d.from, d.to, 'total');
        var pk = b.reduce(function (m, x) { return m == null || x.v > m.v ? x : m; }, null);
        var ids = D.resolve(d.sel);
        var out = {
          total: tot,
          kpis: [{ l: 'Total energy', v: F.num(tot, 0), u: 'kWh' }, { l: 'Average per ' + d.grain, v: F.num(b.length ? tot / b.length : 0, 0), u: 'kWh' },
            { l: 'Highest ' + d.grain, v: pk ? F.num(pk.v, 0) : '-', u: 'kWh', n: pk ? pk.label : '' }, { l: 'Energy cost', v: F.num(cost.total, 0), u: 'PKR', n: 'example tariff' }, { l: 'Carbon', v: F.num(co2, 1), u: 'tCO2e' }],
          chart: function (el) { EMS.chart.bar(el, { categories: b.map(function (x) { return x.label; }), series: [{ name: 'Energy', data: b.map(function (x) { return x.v; }) }], yName: 'kWh', unit: 'kWh', legend: false }); },
          headers: ['Period', 'Energy (kWh)', 'Share of total (%)'],
          rows: b.map(function (x) { return [x.label, Math.round(nz(x.v)), tot ? +(100 * nz(x.v) / tot).toFixed(1) : 0]; }),
          totalRow: ['Total', Math.round(tot), 100]
        };
        if (ids.length > 1) out.sub = { title: 'By source', headers: ['Source', 'Energy (kWh)'], rows: ids.map(function (id) { return [D.node(id).name, Math.round(D.energy(id, d.from, d.to, 'total'))]; }) };
        return out;
      }
    },
    'demand-mdi': {
      title: 'Demand / MDI', preview: true, desc: 'Peak demand (kW) per period against the contract maximum demand indicator.',
      build: function (d) {
        var b = trimBins(D.peakDemand(d.sel, d.from, d.to, d.grain)), t = D.peakDemand(d.sel, d.from, d.to, 'total'), C = D.contractMdiKw;
        var over = b.filter(function (x) { return x.v > 0.9 * C; }).length;
        return {
          kpis: [{ l: 'Peak demand', v: F.num(t.v, 0), u: 'kW', n: 'at ' + F.dateTime(t.at) }, { l: 'Contract MDI', v: F.num(C, 0), u: 'kW' }, { l: 'Peak vs contract', v: F.num(100 * t.v / C, 1), u: '%' },
            { l: 'Periods above 90 %', v: String(over), u: 'of ' + b.length }],
          chart: function (el) { EMS.chart.line(el, { categories: b.map(function (x) { return x.label; }), series: [{ name: 'Peak demand', data: b.map(function (x) { return x.v == null ? null : +x.v.toFixed(1); }), area: true }], yName: 'kW', unit: 'kW', legend: false, limit: { value: C, label: 'Contract MDI ' + C + ' kW' } }); },
          headers: ['Period', 'Peak demand (kW)', 'Occurred at', '% of contract'],
          rows: b.map(function (x) { return [x.label, +nz(x.v).toFixed(1), x.at ? F.dateTime(x.at) : '', +(100 * nz(x.v) / C).toFixed(1)]; })
        };
      }
    },
    'power-factor': {
      title: 'Power Factor', preview: true, desc: 'Average power factor per period from kWh and kvarh, flagging periods below 0.90.',
      build: function (d) {
        var e = trimBins(D.energy(d.sel, d.from, d.to, d.grain)), k = D.kvarh(d.sel, d.from, d.to, d.grain);
        function pf(a, r) { return a / Math.sqrt(a * a + r * r || 1); }
        var rows = e.map(function (x, i) { var r = nz(k[i] && k[i].v); return { l: x.label, kwh: nz(x.v), kvarh: r, pf: pf(nz(x.v), r) }; });
        var ta = D.energy(d.sel, d.from, d.to, 'total'), tr = D.kvarh(d.sel, d.from, d.to, 'total'), low = rows.filter(function (x) { return x.pf < 0.9; }).length;
        var mn = rows.reduce(function (m, x) { return m == null || x.pf < m.pf ? x : m; }, null);
        return {
          kpis: [{ l: 'Average power factor', v: pf(ta, tr).toFixed(3), u: '' }, { l: 'Lowest period', v: mn ? mn.pf.toFixed(3) : '-', u: '', n: mn ? mn.l : '' }, { l: 'Periods below 0.90', v: String(low), u: 'of ' + rows.length }, { l: 'Reactive energy', v: F.num(tr, 0), u: 'kvarh' }],
          chart: function (el) { EMS.chart.line(el, { categories: rows.map(function (x) { return x.l; }), series: [{ name: 'Power factor', data: rows.map(function (x) { return +x.pf.toFixed(3); }) }], yName: 'PF', legend: false, limit: { value: 0.9, label: 'Target 0.90' } }); },
          headers: ['Period', 'Energy (kWh)', 'Reactive (kvarh)', 'Power factor'],
          rows: rows.map(function (x) { return [x.l, Math.round(x.kwh), Math.round(x.kvarh), +x.pf.toFixed(3)]; })
        };
      }
    },
    'data-health': {
      title: 'Data Health', preview: true, desc: 'Meter availability and communication status over the period. Retired meters are excluded.',
      build: function (d) {
        var set = scopeSet(d.sel), tEnd = Math.min(d.to, D.NOW), range = Math.max(1, (tEnd - d.from) / HR);
        var ms = D.allMeters().filter(function (m) { return !m.retired && set[m.id]; });
        var rows = ms.map(function (m) {
          var down = 0;
          if (!m.online && m.lastSeen != null) down += Math.max(0, (tEnd - Math.max(d.from, m.lastSeen)) / HR);
          down += 0.25 * D.alarms({ type: 'comm_loss', meterId: m.id, from: d.from, to: d.to }).filter(function (a) { return !a.active; }).length;
          return { m: m, av: Math.max(0, Math.min(100, 100 * (1 - down / range))) };
        });
        var avg = rows.length ? rows.reduce(function (s, r) { return s + r.av; }, 0) / rows.length : 0, off = rows.filter(function (r) { return !r.m.online; }).length;
        var retired = D.allMeters().filter(function (m) { return m.retired; }).length;
        var sorted = rows.slice().sort(function (a, b) { return a.av - b.av; });
        return {
          kpis: [{ l: 'Meters in scope', v: String(rows.length), u: '', n: retired + ' retired excluded' }, { l: 'Online now', v: String(rows.length - off), u: 'of ' + rows.length }, { l: 'Offline now', v: String(off), u: '' }, { l: 'Average availability', v: avg.toFixed(1), u: '%' }],
          chart: function (el) { EMS.chart.hbar(el, { categories: sorted.map(function (r) { return r.m.name; }), values: sorted.map(function (r) { return +r.av.toFixed(1); }), unit: '%' }); },
          headers: ['Meter', 'Area', 'Gateway', 'Status', 'Last seen', 'Availability (%)'],
          rows: rows.map(function (r) { return [r.m.name, r.m.area || '-', r.m.gateway || '-', r.m.online ? 'Online' : 'Offline', r.m.online ? 'Now' : F.dateTime(r.m.lastSeen), +r.av.toFixed(1)]; })
        };
      }
    },
    'alarm-summary': {
      title: 'Alarm Summary', preview: true, desc: 'Alarms raised in the period by priority, with the full list below.',
      build: function (d) {
        var set = scopeSet(d.sel), bins = D.energy(D.MAIN, d.from, d.to, d.grain).filter(function (b) { return b.t < D.NOW; });
        var list = D.alarms({ kind: 'alarm', from: d.from, to: d.to }).filter(function (a) { return a.meterId && set[a.meterId]; });
        var cnt = { H: bins.map(function () { return 0; }), M: bins.map(function () { return 0; }), L: bins.map(function () { return 0; }) };
        list.forEach(function (a) { var i = 0; for (var j = 0; j < bins.length; j++) if (bins[j].t <= a.time) i = j; cnt[a.priority][i]++; });
        var P = { H: 'High', M: 'Medium', L: 'Low' };
        var byType = {}; list.forEach(function (a) { byType[a.typeLabel] = (byType[a.typeLabel] || 0) + 1; });
        var top = Object.keys(byType).sort(function (a, b) { return byType[b] - byType[a]; })[0];
        return {
          kpis: [{ l: 'Alarms raised', v: String(list.length), u: '' }, { l: 'High priority', v: String(list.filter(function (a) { return a.priority === 'H'; }).length), u: '' },
            { l: 'Still active', v: String(list.filter(function (a) { return a.active; }).length), u: '' }, { l: 'Unacknowledged', v: String(list.filter(function (a) { return !a.acked; }).length), u: '' }, { l: 'Most frequent', v: top || '-', u: '', n: top ? byType[top] + ' alarms' : '' }],
          chart: function (el) { EMS.chart.stackedBar(el, { categories: bins.map(function (b) { return b.label; }), series: ['H', 'M', 'L'].map(function (k, i) { return { name: P[k], data: cnt[k], color: ['#da5a5a', '#e6a423', '#4f86d9'][i] }; }), yName: 'Alarms' }); },
          headers: ['Time', 'Meter', 'Type', 'Priority', 'Message', 'State'],
          rows: list.slice(0, 300).map(function (a) { return [F.dateTime(a.time), a.meterName, a.typeLabel, P[a.priority], a.message, a.active ? (a.acked ? 'Active (acked)' : 'Active') : (a.acked ? 'Cleared (acked)' : 'Cleared')]; })
        };
      }
    },
    'co2': {
      title: 'CO2 Emissions', preview: true, desc: 'Carbon emissions (tCO2e) from energy use and the configured grid emission factor.',
      build: function (d) {
        var b = trimBins(D.carbon(d.sel, d.from, d.to, d.grain)), e = D.energy(d.sel, d.from, d.to, d.grain), tot = D.carbon(d.sel, d.from, d.to, 'total'), kwh = D.energy(d.sel, d.from, d.to, 'total');
        var days = Math.max(1, Math.min(d.to, D.NOW) - d.from) / DAY;
        return {
          kpis: [{ l: 'Total emissions', v: F.num(tot, 2), u: 'tCO2e' }, { l: 'Emission factor', v: String(EMS.config.co2Factor), u: 'kg/kWh', n: 'example factor' }, { l: 'Energy basis', v: F.num(kwh, 0), u: 'kWh' }, { l: 'Average per day', v: F.num(tot / days, 2), u: 'tCO2e' }],
          chart: function (el) { EMS.chart.bar(el, { categories: b.map(function (x) { return x.label; }), series: [{ name: 'Emissions', data: b.map(function (x) { return x.v == null ? null : +x.v.toFixed(3); }), color: '#2E9E48' }], yName: 'tCO2e', unit: 'tCO2e', legend: false }); },
          headers: ['Period', 'Energy (kWh)', 'Emissions (tCO2e)'],
          rows: b.map(function (x, i) { return [x.label, Math.round(nz(e[i] && e[i].v)), +nz(x.v).toFixed(3)]; }),
          totalRow: ['Total', Math.round(kwh), +tot.toFixed(3)]
        };
      }
    }
  };

  var U = Date.UTC;
  var runs = [
    { id: 'run-001', name: 'Energy Usage - 01 Dec 2026', tpl: 'energy-usage', sel: [], from: U(2026, 11, 1), to: U(2026, 11, 2), grain: 'hour', by: 'Ayesha Khan', at: U(2026, 11, 2, 8, 15) },
    { id: 'run-002', name: 'Energy Usage - November 2026', tpl: 'energy-usage', sel: [], from: U(2026, 10, 1), to: U(2026, 11, 1), grain: 'day', by: 'Ayesha Khan', at: U(2026, 11, 1, 9, 2) },
    { id: 'run-003', name: 'Demand / MDI - November 2026', tpl: 'demand-mdi', sel: [], from: U(2026, 10, 1), to: U(2026, 11, 1), grain: 'day', by: 'Bilal Ahmed', at: U(2026, 11, 1, 9, 20) },
    { id: 'run-004', name: 'Alarm Summary - Week 48', tpl: 'alarm-summary', sel: [], from: U(2026, 10, 23), to: U(2026, 10, 30), grain: 'day', by: 'Bilal Ahmed', at: U(2026, 10, 30, 7, 40) }
  ];
  var nextRun = 5;
  function syncLibrary() {
    EMS.registerLibrary('saved-reports', [{ id: 'all', name: 'Saved Reports', items: runs.map(function (r) { return { id: r.id, name: r.name, badge: TPL[r.tpl].preview ? 'Preview' : undefined }; }) }]);
  }

  function table(headers, rows, totalRow) {
    var t = h('table', { class: 'rep-tbl' });
    t.appendChild(h('thead', null, h('tr', null, headers.map(function (x, i) { return h('th', { class: i && typeof (rows[0] || [])[i] === 'number' ? 'num' : '', text: x }); }))));
    var tb = h('tbody');
    function cell(c) { var isN = typeof c === 'number'; return h('td', { class: isN ? 'num' : '', text: isN ? F.num(c, c % 1 ? (Math.abs(c) < 10 ? 3 : 1) : 0) : (c == null ? '-' : String(c)) }); }
    rows.forEach(function (r) { tb.appendChild(h('tr', null, r.map(cell))); });
    if (!rows.length) tb.appendChild(h('tr', null, h('td', { colspan: headers.length, text: 'No data for the selected period.' })));
    t.appendChild(tb);
    if (totalRow) t.appendChild(h('tfoot', null, h('tr', null, totalRow.map(cell))));
    return t;
  }

  function renderReport(el, def, opts) {
    opts = opts || {};
    var T = TPL[def.tpl], out = T.build(def), now = D.clockNow();
    var title = T.title + ' Report';
    var doc = h('article', { class: 'rep-doc', 'aria-label': title });
    doc.appendChild(h('div', { class: 'rep-dochead' }, h('div', { class: 'rep-brand' }, h('img', { src: 'assets/logo-qtech-mark.png', alt: '', width: 34, height: 34 }), h('span', { text: 'Q-Tech EMS' })),
      h('div', { class: 'rep-docmeta' }, h('div', { text: EMS.config.siteName }), h('div', { text: 'Generated ' + F.dateTime(now) + ' (' + EMS.config.tzLabel + ')' }))));
    var body = h('div', { class: 'rep-docbody' });
    body.appendChild(h('div', { class: 'rep-titlerow' }, h('h1', { class: 'rep-h1', text: title }), T.preview ? h('span', { class: 'g-badge', text: 'Preview' }) : null));
    var prm = h('dl', { class: 'rep-params' });
    [['Sources', srcText(def.sel)], ['Period', rangeText(def.from, def.to) + ' (' + EMS.config.tzLabel + ')'], ['Rollup', def.grain === 'hour' ? 'Hourly' : def.grain === 'day' ? 'Daily' : 'Monthly']].forEach(function (p) { prm.appendChild(h('div', null, h('dt', { text: p[0] }), h('dd', { text: p[1] }))); });
    body.appendChild(prm);
    var kp = h('div', { class: 'rep-kpis' });
    out.kpis.forEach(function (k) { kp.appendChild(h('div', { class: 'rep-kpi' }, h('div', { class: 'rep-kl', text: k.l }), h('div', { class: 'rep-kv' }, h('span', { text: k.v }), ' ', h('small', { text: k.u })), h('div', { class: 'rep-kn', text: k.n || ' ' }))); });
    body.appendChild(kp);
    var chartBox = h('div', { class: 'rep-chart' });
    body.appendChild(chartBox);
    body.appendChild(h('div', { class: 'rep-tblwrap' }, table(out.headers, out.rows, out.totalRow)));
    if (out.sub) { body.appendChild(h('h3', { class: 'rep-h3', text: out.sub.title })); body.appendChild(h('div', { class: 'rep-tblwrap' }, table(out.sub.headers, out.sub.rows))); }
    doc.appendChild(body);
    doc.appendChild(h('div', { class: 'rep-docfoot' }, h('span', { text: 'Generated by Q-Tech EMS' }), h('span', { text: 'Mockup with example data' })));

    function csv() { EMS.downloadCsv(def.tpl + '-' + ymd(def.from) + '.csv', out.headers, out.rows.concat(out.totalRow ? [out.totalRow] : [])); }
    var bar = h('div', { class: 'rep-toolbar rep-noprint' });
    if (opts.back) bar.appendChild(h('button', { class: 'btn-ghost', type: 'button', text: opts.backLabel || 'Back to parameters', onclick: opts.back }));
    bar.appendChild(h('span', { class: 'rep-spacer' }));
    if (opts.save) bar.appendChild(h('button', { class: 'btn-ghost', type: 'button', text: 'Save', onclick: opts.save }));
    bar.appendChild(h('button', { class: 'btn-ghost', type: 'button', text: 'Export CSV', onclick: csv }));
    bar.appendChild(h('button', { class: 'rep-primary', type: 'button', text: 'Print', onclick: function () { window.print(); } }));
    el.appendChild(bar); el.appendChild(doc);
    out.chart(chartBox);
    return out;
  }

  var PRESETS = ['today', 'yesterday', 'last_7d', 'last_30d', 'this_month', 'last_month', 'this_year'];
  var state = {};

  function render(el, ctx) {
    var tplId = ctx.route.id, T = TPL[tplId];
    var st = state[tplId] = state[tplId] || { sel: [], preset: 'last_30d', from: '', to: '', grain: 'day' };
    var page = h('div', { class: 'rep-page' });
    el.appendChild(page);

    function def() {
      var from, to;
      if (st.preset === 'custom') { from = parseYmd(st.from); to = parseYmd(st.to) + DAY; }
      else { var p = EMS.periods.get(st.preset); from = p.from; to = p.to; }
      return { tpl: tplId, sel: st.sel.slice(), from: from, to: to, grain: st.grain, by: 'Demo Operator' };
    }
    function normDef() {
      var d = def();
      if (d.to <= d.from) { EMS.toast('"To" date is before "From" date - dates swapped'); var t = d.from; d.from = d.to - DAY; d.to = t + DAY; }
      if (d.grain === 'hour' && d.to - d.from > 7 * DAY) { d.grain = 'day'; st.grain = 'day'; EMS.toast('Hourly rollup is limited to 7 days - using Daily'); }
      return d;
    }
    function save(d) {
      var lbl = st.preset === 'custom' ? rangeText(d.from, d.to) : EMS.periods.label(st.preset);
      runs.unshift({ id: 'run-' + String(nextRun++).padStart(3, '0'), name: T.title + ' - ' + lbl, tpl: tplId, sel: d.sel, from: d.from, to: d.to, grain: d.grain, by: 'Demo Operator', at: D.clockNow() });
      syncLibrary(); EMS.toast('Report saved to Saved Reports (mockup, kept until reload)');
    }

    function showParams() {
      page.innerHTML = '';
      var cell = h('div', { class: 'rep-card' }); page.appendChild(cell);
      EMS.gadget(cell, {
        title: T.title + ' Report', subtitleTz: false, subtitle: T.desc, badge: T.preview ? 'Preview' : null,
        render: function (body) {
          var wrap = h('div', { class: 'rep-form' });
          var src = h('section', { class: 'rep-sec' });
          src.appendChild(h('h3', { class: 'rep-h3', text: 'Sources' }));
          var sumEl = h('div', { class: 'rep-srcsum' });
          var tree = h('div', { class: 'rep-tree', role: 'group', 'aria-label': 'Meter selection' });
          src.appendChild(sumEl); src.appendChild(tree);
          src.appendChild(h('div', { class: 'rep-hint', text: 'Leave empty for the site total (Main Incomer). A selected group includes its meters, which are never added twice.' }));
          function covered(id) { return st.sel.some(function (s) { return s !== id && D.isAncestor(s, id); }); }
          function drawTree() {
            tree.innerHTML = '';
            sumEl.textContent = 'Selected: ' + srcText(st.sel);
            (function walk(n, depth) {
              var selectable = n.meter || n.type === 'area';
              var row = h('label', { class: 'rep-node' + (n.retired ? ' retired' : ''), style: { paddingLeft: (6 + depth * 16) + 'px' } });
              if (selectable) {
                var cov = covered(n.id), cb = h('input', { type: 'checkbox' });
                cb.checked = st.sel.indexOf(n.id) >= 0 || cov; cb.disabled = !!n.retired || cov;
                cb.addEventListener('change', function () {
                  if (cb.checked) { st.sel = st.sel.filter(function (s) { return !D.isAncestor(n.id, s); }); st.sel.push(n.id); }
                  else st.sel = st.sel.filter(function (s) { return s !== n.id; });
                  drawTree();
                });
                row.appendChild(cb);
              } else row.appendChild(h('span', { class: 'rep-nocb' }));
              row.appendChild(h('span', { class: 'rep-nname', text: n.name }));
              if (n.retired) row.appendChild(h('span', { class: 'rep-tag', text: 'retired' }));
              else if (n.meter && n.online === false) row.appendChild(h('span', { class: 'rep-tag warn', text: 'offline' }));
              else if (selectable && covered(n.id)) row.appendChild(h('span', { class: 'rep-tag', text: 'via parent' }));
              tree.appendChild(row);
              n.children.forEach(function (c) { walk(c, depth + 1); });
            })(D.hierarchy, 0);
          }
          drawTree();

          var par = h('section', { class: 'rep-sec' });
          par.appendChild(h('h3', { class: 'rep-h3', text: 'Period' }));
          var sel = h('select', { class: 'rep-input', 'aria-label': 'Period preset' });
          PRESETS.forEach(function (p) { sel.appendChild(h('option', { value: p, text: EMS.periods.label(p) })); });
          sel.appendChild(h('option', { value: 'custom', text: 'Custom range' })); sel.value = st.preset;
          var lim = { min: ymd(D.START), max: ymd(EMS.periods.TODAY) };
          var from = h('input', { class: 'rep-input', type: 'date', 'aria-label': 'From date', min: lim.min, max: lim.max });
          var to = h('input', { class: 'rep-input', type: 'date', 'aria-label': 'To date', min: lim.min, max: lim.max });
          var rng = h('div', { class: 'rep-rng' });
          function syncRange() {
            if (st.preset !== 'custom') { var p = EMS.periods.get(st.preset); st.from = ymd(p.from); st.to = ymd(Math.min(p.to - DAY, EMS.periods.TODAY)); }
            from.value = st.from; to.value = st.to;
            from.disabled = to.disabled = st.preset !== 'custom';
            var d = def(); rng.textContent = 'Range: ' + rangeText(d.from, d.to) + ' (' + EMS.config.tzLabel + ')';
          }
          sel.addEventListener('change', function () { st.preset = sel.value; syncRange(); });
          from.addEventListener('change', function () { st.from = from.value || st.from; syncRange(); });
          to.addEventListener('change', function () { st.to = to.value || st.to; syncRange(); });
          par.appendChild(h('label', { class: 'rep-lbl' }, 'Preset', sel));
          par.appendChild(h('div', { class: 'rep-dates' }, h('label', { class: 'rep-lbl' }, 'From', from), h('label', { class: 'rep-lbl' }, 'To', to)));
          par.appendChild(rng);
          par.appendChild(h('h3', { class: 'rep-h3', text: 'Rollup' }));
          var seg = h('div', { class: 'rep-seg', role: 'radiogroup', 'aria-label': 'Rollup' });
          [['hour', 'Hour'], ['day', 'Day'], ['month', 'Month']].forEach(function (g) {
            var b = h('button', { type: 'button', role: 'radio', class: st.grain === g[0] ? 'on' : '', 'aria-checked': st.grain === g[0] ? 'true' : 'false', text: g[1], onclick: function () {
              st.grain = g[0]; Array.prototype.forEach.call(seg.children, function (x) { x.classList.remove('on'); x.setAttribute('aria-checked', 'false'); }); b.classList.add('on'); b.setAttribute('aria-checked', 'true');
            } });
            seg.appendChild(b);
          });
          par.appendChild(seg);
          par.appendChild(h('div', { class: 'rep-actions' },
            h('button', { class: 'rep-primary', type: 'button', text: 'Generate report', onclick: function () { showReport(normDef()); } }),
            h('button', { class: 'btn-ghost', type: 'button', text: 'Save', onclick: function () { save(normDef()); } })));
          syncRange();
          wrap.appendChild(src); wrap.appendChild(par); body.appendChild(wrap);
        }
      });
    }
    function showReport(d) {
      page.innerHTML = '';
      var host = h('div', { class: 'rep-gen' }); page.appendChild(host);
      renderReport(host, d, { back: showParams, save: function () { save(d); } });
      el.scrollTop = 0; page.scrollTop = 0;
    }
    showParams();
  }

  ['energy-usage', 'demand-mdi', 'power-factor', 'data-health', 'alarm-summary', 'co2'].forEach(function (id) { EMS.registerView('reports', id, render); });
  EMS.reportKit = { TPL: TPL, runs: runs, renderReport: renderReport, rangeText: rangeText, ymd: ymd, syncLibrary: syncLibrary };
})();
