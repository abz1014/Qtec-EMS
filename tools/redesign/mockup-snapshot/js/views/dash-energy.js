/* Energy - Annual / Last 30 Days / Cost Comparison (electrical only). All numbers come from EMS.data. */
(function () {
  'use strict';
  var EMS = window.EMS, h = EMS.h, F = EMS.fmt;
  var COMP = [['offpeak', 'Off-peak energy'], ['peak', 'Peak energy'], ['mdi', 'MDI charge'], ['fixed', 'Fixed charge']];
  var PREVIEW = 'Preview — needs tariff setup';

  function mix(hex, t) { /* blend hex colour with white by t (0..1) */
    var n = parseInt(hex.replace('#', ''), 16), r = n >> 16, g = (n >> 8) & 255, b = n & 255;
    function m(c) { return Math.round(c + (255 - c) * t); }
    return '#' + ((1 << 24) | (m(r) << 16) | (m(g) << 8) | m(b)).toString(16).slice(1);
  }
  function pair(hex) { return [mix(hex, 0.55), hex]; }
  function rnd(v) { return v == null ? '' : Math.round(v); }
  function chartIn(body) { var d = h('div', { class: 'chart' }); body.appendChild(d); return d; }
  function pf(kwh, kvarh) { return kwh == null || kvarh == null || (kwh === 0 && kvarh === 0) ? null : kwh / Math.sqrt(kwh * kwh + kvarh * kvarh); }
  function dayLabels(p, bins) { return bins.map(function (b) { return p.to - p.from <= 7 * 864e5 ? F.dow(b.t) : b.label; }); }

  /* ---------- Energy - Annual ---------- */
  function annual(el) {
    var D = EMS.data, C = EMS.colors();
    var cells = EMS.grid(el, { cols: 1, rows: 3, gap: 8, minRow: 230, cells: [{}, {}, {}] });
    var PER = ['last_12m_over_prev', 'this_year'];
    function cmp(p, fn) { return EMS.periods.compare(p, fn); }
    function series(c, cols) { return c.prev ? [{ name: c.prevLabel, data: c.prev, color: cols[0] }, { name: c.curLabel, data: c.cur, color: cols[1] }] : [{ name: c.curLabel, data: c.cur, color: cols[1] }]; }
    function csv(fn, unit, file) {
      return function (p) {
        var c = cmp(p, fn), hd = c.prev ? ['Month', c.prevLabel + ' (' + unit + ')', c.curLabel + ' (' + unit + ')'] : ['Month', unit];
        return { headers: hd, rows: c.labels.map(function (l, i) { var r = [l]; if (c.prev) r.push(rnd(c.prev[i])); r.push(rnd(c.cur[i])); return r; }), filename: file };
      };
    }
    function gad(cell, title, unit, fn, cols, file, extra) {
      EMS.gadget(cell, {
        title: title, periods: PER, period: 'last_12m_over_prev', trendId: 'energy-meter',
        render: function (body, p) {
          var c = cmp(p, fn), o = { categories: c.labels, series: series(c, cols), yName: unit, unit: unit };
          if (extra) extra(o);
          EMS.chart.groupedBar(chartIn(body), o);
        },
        toCsv: csv(fn, unit, file)
      });
    }
    gad(cells[0], 'Total Active Energy (kWh)', 'kWh', function (f, t, g) { return D.energy(null, f, t, g); }, pair(C.brand), 'active-energy-annual');
    gad(cells[1], 'Total Reactive Energy (kvarh)', 'kvarh', function (f, t, g) { return D.kvarh(null, f, t, g); }, pair(C.series[1]), 'reactive-energy-annual');
    gad(cells[2], 'Monthly Peak Demand (kW)', 'kW', function (f, t, g) { return D.peakDemand(null, f, t, g); }, pair(C.series[2]), 'peak-demand-annual',
      function (o) { o.limit = { value: D.contractMdiKw, label: 'Contract MDI ' + F.num(D.contractMdiKw, 0) + ' kW' }; });
  }

  /* ---------- Energy - Last 30 Days ---------- */
  function last30(el) {
    var D = EMS.data, C = EMS.colors();
    var cells = EMS.grid(el, { cols: 1, rows: 3, gap: 8, minRow: 230, cells: [{}, {}, {}] });
    var PER = ['last_30d', 'last_7d', 'this_month'];
    function days(p) { return { e: D.energy(null, p.from, p.to, 'day'), k: D.kvarh(null, p.from, p.to, 'day'), d: D.peakDemand(null, p.from, p.to, 'day') }; }
    EMS.gadget(cells[0], {
      title: 'Total Active Energy (kWh)', periods: PER, period: 'last_30d', trendId: 'energy-meter',
      render: function (body, p) {
        var e = D.energy(null, p.from, p.to, 'day');
        EMS.chart.bar(chartIn(body), { categories: dayLabels(p, e), series: [{ name: 'Active energy', data: e.map(function (b) { return b.v; }), color: C.brand }], yName: 'kWh', unit: 'kWh', legend: false });
      },
      toCsv: function (p) { return { headers: ['Day', 'kWh'], rows: D.energy(null, p.from, p.to, 'day').map(function (b) { return [b.label, rnd(b.v)]; }), filename: 'active-energy-last-30-days' }; }
    });
    EMS.gadget(cells[1], {
      title: 'Daily Peak Demand (kW)', periods: PER, period: 'last_30d', trendId: 'demand-mdi',
      render: function (body, p) {
        var d = D.peakDemand(null, p.from, p.to, 'day');
        EMS.chart.bar(chartIn(body), { categories: dayLabels(p, d), series: [{ name: 'Peak demand', data: d.map(function (b) { return b.v; }), color: C.series[2] }], yName: 'kW', unit: 'kW', legend: false,
          limit: { value: D.contractMdiKw, label: 'Contract MDI ' + F.num(D.contractMdiKw, 0) + ' kW' } });
      },
      toCsv: function (p) { return { headers: ['Day', 'Peak demand (kW)', 'At'], rows: D.peakDemand(null, p.from, p.to, 'day').map(function (b) { return [b.label, rnd(b.v), b.at == null ? '' : F.dateTime(b.at)]; }), filename: 'peak-demand-last-30-days' }; }
    });
    EMS.gadget(cells[2], {
      title: 'Daily Energy with Power Factor', periods: PER, period: 'last_30d', trendId: 'pf-reactive',
      render: function (body, p) {
        var x = days(p), pfs = x.e.map(function (b, i) { var v = pf(b.v, x.k[i].v); return v == null ? null : +v.toFixed(3); });
        var inst = EMS.chart.lineOverlayBar(chartIn(body), { categories: dayLabels(p, x.e), bars: [{ name: 'Active energy (kWh)', data: x.e.map(function (b) { return b.v; }), color: C.brand }],
          lines: [{ name: 'Power factor', data: pfs, color: C.series[1] }], yName: 'kWh', y2Name: 'Power factor', unit: '' });
        inst.setOption({ yAxis: [{}, { min: 0.7, max: 1, interval: 0.05, axisLabel: { formatter: function (v) { return v.toFixed(2); } } }] });
      },
      toCsv: function (p) {
        var x = days(p);
        return { headers: ['Day', 'kWh', 'kvarh', 'Power factor'], rows: x.e.map(function (b, i) { var v = pf(b.v, x.k[i].v); return [b.label, rnd(b.v), rnd(x.k[i].v), v == null ? '' : +v.toFixed(3)]; }), filename: 'energy-power-factor-last-30-days' };
      }
    });
  }

  /* ---------- Energy - Cost Comparison ---------- */
  function areaCosts(p) { /* children of the total meter + unmetered/losses remainder */
    var D = EMS.data, kids = D.node(D.MAIN).children.filter(function (id) { return !D.node(id).retired; });
    var rows = kids.map(function (id) { return { name: D.node(id).name, v: D.cost(id, p.from, p.to, 'total').total }; });
    var tot = D.cost(null, p.from, p.to, 'total').total, sum = rows.reduce(function (a, r) { return a + r.v; }, 0);
    if (tot - sum > 0) rows.push({ name: 'Unmetered / losses', v: tot - sum });
    return rows;
  }
  function costView(el) {
    var D = EMS.data, C = EMS.colors();
    var cells = EMS.grid(el, { cols: 2, rows: 2, gap: 8, minRow: 260, cells: [{}, {}, {}, {}] });
    var comp = COMP.map(function (c, i) { return { key: c[0], name: c[1], color: C.series[i] }; });
    function perDay(p) { return D.cost(null, p.from, p.to, 'day'); }
    function dayCsv(p) { return { headers: ['Day'].concat(COMP.map(function (c) { return c[1] + ' (PKR)'; }), ['Total (PKR)']), rows: perDay(p).map(function (b) { return [b.label].concat(COMP.map(function (c) { return rnd(b[c[0]]); }), [rnd(b.total)]); }), filename: 'energy-cost-by-day' }; }
    function dayRender(fn) {
      return function (body, p) {
        var d = perDay(p);
        fn(chartIn(body), { categories: dayLabels(p, d), series: comp.map(function (c) { return { name: c.name, color: c.color, data: d.map(function (b) { return b[c.key] == null ? null : Math.round(b[c.key]); }) }; }), yName: 'PKR', unit: 'PKR' });
      };
    }
    var common = { badge: PREVIEW, trendId: 'energy-meter' };
    function mk(cell, o) { var k; for (k in common) o[k] = common[k]; return EMS.gadget(cell, o); }
    mk(cells[0], { title: 'Total Energy Cost', periods: ['last_7d', 'last_30d', 'this_month'], period: 'last_7d', render: dayRender(EMS.chart.stackedBar), toCsv: dayCsv });
    mk(cells[1], { title: 'Total Energy Cost', periods: ['last_month', 'last_30d', 'this_month'], period: 'last_month',
      render: function (body, p) {
        var c = D.cost(null, p.from, p.to, 'total');
        EMS.chart.pie(chartIn(body), { unit: 'PKR', colors: comp.map(function (x) { return x.color; }), data: COMP.map(function (x) { return { name: x[1], value: Math.round(c[x[0]]) }; }) });
      },
      toCsv: function (p) { var c = D.cost(null, p.from, p.to, 'total'); return { headers: ['Component', 'PKR'], rows: COMP.map(function (x) { return [x[1], rnd(c[x[0]])]; }).concat([['Total', rnd(c.total)]]), filename: 'energy-cost-breakdown' }; } });
    mk(cells[2], { title: 'Total Energy Cost', periods: ['last_7d', 'last_30d', 'this_month'], period: 'last_7d', render: dayRender(EMS.chart.groupedBar), toCsv: dayCsv });
    mk(cells[3], { title: 'Energy Cost by Area', periods: ['last_month', 'last_30d', 'this_month'], period: 'last_month',
      render: function (body, p) {
        var r = areaCosts(p);
        EMS.chart.hbar(chartIn(body), { categories: r.map(function (x) { return x.name; }), values: r.map(function (x) { return Math.round(x.v); }), unit: 'PKR', colors: r.map(function (x, i) { return C.series[i % C.series.length]; }) });
      },
      toCsv: function (p) { return { headers: ['Area', 'PKR'], rows: areaCosts(p).map(function (x) { return [x.name, rnd(x.v)]; }), filename: 'energy-cost-by-area' }; } });
  }

  EMS.registerView('dashboards', 'plant-energy/annual', annual);
  EMS.registerView('dashboards', 'plant-energy/last30', last30);
  EMS.registerView('dashboards', 'plant-energy/cost', costView);
})();
