/* Folder 1 (Plant Energy) views 5-8 + Folder 3 "Copy of Plant Summary".
   5 Consumption Ranking | 6 Heat Maps | 7 Sankey | 8 Status Table. Also exports shared helpers as EMS.t2 (used by dash-ops.js). */
(function () {
  'use strict';
  var EMS = window.EMS, h = EMS.h, F = EMS.fmt, D = EMS.data, DAY = 864e5;
  var FONT = 'Segoe UI, Arial, sans-serif';

  /* ---------- shared helpers (EMS.t2) ---------- */
  function mixHex(hex, w) {                                  /* blend a #rrggbb colour toward white */
    var m = /^#?([0-9a-f]{6})$/i.exec(String(hex).trim()); if (!m) return hex;
    var n = parseInt(m[1], 16), r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    function c(v) { return Math.round(v + (255 - v) * w); }
    return 'rgb(' + c(r) + ',' + c(g) + ',' + c(b) + ')';
  }
  function palette(n) {                                      /* brand series colours, lightened variants beyond the 6 base colours */
    var s = EMS.colors().series, out = [];
    for (var i = 0; i < n; i++) out.push(i < s.length ? s[i] : mixHex(s[i % s.length], 0.35 + 0.15 * Math.floor(i / s.length)));
    return out;
  }
  function kids(id) { return D.node(id).children.filter(function (c) { return !D.node(c).retired; }); }
  function areas() { return kids(D.MAIN); }
  function name(id) { return D.node(id).name; }
  function sum(a) { return a.reduce(function (x, y) { return x + (y || 0); }, 0); }
  /* data quality: share of the window (up to "now") in which the meter was NOT in a communication-loss alarm */
  function outageMs(id, from, to) {
    var end = Math.min(to, D.NOW), tot = 0;
    D.alarms({ type: 'comm_loss', meterId: id }).forEach(function (a) {
      var s = Math.max(a.time, from), e = Math.min(a.active ? D.NOW : a.clearedAt, end);
      if (e > s) tot += e - s;
    });
    return tot;
  }
  function dq(id, from, to) {
    var span = Math.min(to, D.NOW) - from;
    return span <= 0 ? null : Math.max(0, 100 * (1 - outageMs(id, from, to) / span));
  }
  function slug(s) { return String(s).replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase(); }
  EMS.t2 = { mixHex: mixHex, palette: palette, kids: kids, areas: areas, name: name, sum: sum, dq: dq, outageMs: outageMs, slug: slug };

  function fill(parent, cls) { var d = h('div', { class: 'pl-fill' + (cls ? ' ' + cls : '') }); parent.appendChild(d); return d; }
  function tipRow(p, unit) { return p.marker + ' ' + p.seriesName + ': <b>' + F.num(p.value, 0) + '</b> ' + unit; }

  /* ============ 5. Consumption Ranking ============ */
  function ranking(el, ctx) {
    ctx.bg('night');
    var cells = EMS.grid(el, { cols: 1, rows: 2, gap: 8, cells: [{}, {}] });

    /* A: Area Energy Ranking */
    function areaRows(p) {
      var ids = areas(), pal = palette(ids.length);
      return ids.map(function (id, i) { return { id: id, name: name(id), v: D.energy(id, p.from, p.to, 'total'), color: pal[i] }; })
        .sort(function (a, b) { return a.v - b.v; });
    }
    EMS.gadget(cells[0], {
      title: 'Area Energy Ranking', periods: ['last_7d', 'today', 'yesterday', 'last_30d', 'this_month', 'last_month'], period: 'last_7d', trendId: 'energy-meter',
      render: function (body, p) {
        var rows = areaRows(p), total = sum(rows.map(function (r) { return r.v; })), inc = D.energy(null, p.from, p.to, 'total');
        var wrap = h('div', { class: 'pl-rank' }, h('div', { class: 'pl-total', html: 'Total: ' + F.num(total, 0) + ' kWh <small>of Main Incomer ' + F.num(inc, 0) + ' kWh; unmetered / losses ' + F.num(inc - total, 0) + ' kWh (' + F.num(100 * (inc - total) / inc, 1) + ' %)</small>' }));
        var row = h('div', { class: 'pl-rank-row' }, h('div', { class: 'pl-cell' }), h('div', { class: 'pl-cell' })); wrap.appendChild(row); body.appendChild(wrap);
        EMS.chart.bar(fill(row.children[0]), { categories: rows.map(function (r) { return r.name; }), series: [{ name: 'Energy', data: rows.map(function (r) { return { value: r.v, itemStyle: { color: r.color } }; }) }], yName: 'Energy (kWh)', unit: 'kWh', legend: false }).setOption({ series: [{ barMaxWidth: 150, barCategoryGap: '12%' }] });
        EMS.chart.donut(fill(row.children[1]), { data: rows.map(function (r) { return { name: r.name, value: r.v }; }), unit: 'kWh', colors: rows.map(function (r) { return r.color; }), legend: false });
      },
      toCsv: function (p) {
        var rows = areaRows(p), t = sum(rows.map(function (r) { return r.v; }));
        return { headers: ['Rank (ascending)', 'Area', 'kWh', 'Share %'], rows: rows.map(function (r, i) { return [i + 1, r.name, +r.v.toFixed(2), +(100 * r.v / t).toFixed(2)]; }), filename: 'area-energy-ranking' };
      }
    });

    /* B: Meter Energy Ranking by Day (stacked horizontal bars + donut) */
    function byDay(p) {
      var ids = D.leafMeterIds(), per = ids.map(function (id) { return D.energy(id, p.from, p.to, 'day'); });
      var days = per[0].map(function (b, i) { return { t: b.t, label: F.dow(b.t) + ' ' + F.dateShort(b.t), total: sum(per.map(function (s) { return s[i].v; })) }; });
      return { ids: ids, per: per, days: days };
    }
    EMS.gadget(cells[1], {
      title: 'Meter Energy Ranking by Day', periods: ['last_7d', 'last_30d', 'this_month', 'last_month'], period: 'last_7d', trendId: 'energy-meter',
      render: function (body, p) {
        var d = byDay(p), total = sum(d.days.map(function (x) { return x.total; })), cols = palette(d.ids.length), dcols = palette(d.days.length), C = EMS.colors();
        var wrap = h('div', { class: 'pl-rank' }, h('div', { class: 'pl-total', html: 'Total: ' + F.num(total, 0) + ' kWh <small>' + d.ids.length + ' meters, ' + d.days.length + ' days</small>' }));
        var row = h('div', { class: 'pl-rank-row' }, h('div', { class: 'pl-cell' }), h('div', { class: 'pl-cell' })); wrap.appendChild(row); body.appendChild(wrap);
        var inst = EMS.chart.hbar(fill(row.children[0]), { categories: d.days.map(function (x) { return x.label; }), values: d.days.map(function (x) { return x.total; }) });
        inst.setOption({
          color: cols, animationDuration: 300, textStyle: { fontFamily: FONT, color: C.text },
          grid: { left: 8, right: 22, top: 8, bottom: 62, containLabel: true },
          legend: { bottom: 2, left: 'center', icon: 'circle', itemWidth: 8, itemHeight: 8, itemGap: 14, textStyle: { fontSize: 11, color: C.text } },
          tooltip: { trigger: 'axis', confine: true, axisPointer: { type: 'shadow', shadowStyle: { color: 'rgba(0,0,0,0.04)' } }, backgroundColor: '#fff', borderColor: '#d5dbe6', textStyle: { color: '#333', fontSize: 12 },
            formatter: function (ps) { var s = '<b>' + ps[0].axisValueLabel + '</b>', t = 0; ps.forEach(function (q) { t += q.value || 0; s += '<br/>' + tipRow(q, 'kWh'); }); return s + '<br/><b>Day total: ' + F.num(t, 0) + ' kWh</b>'; } },
          xAxis: { type: 'value', name: 'Energy (kWh)', nameLocation: 'middle', nameGap: 26, nameTextStyle: { color: C.text, fontSize: 11 }, axisLabel: { color: C.text, fontSize: 11, formatter: function (v) { return v.toLocaleString('en-US'); } }, splitLine: { lineStyle: { color: C.grid } } },
          yAxis: { type: 'category', inverse: true, data: d.days.map(function (x) { return x.label; }), axisLabel: { color: '#4b5563', fontSize: 11 }, axisLine: { lineStyle: { color: C.axis } }, axisTick: { show: false } },
          series: d.ids.map(function (id, i) { return { name: name(id), type: 'bar', stack: 'day', data: d.per[i].map(function (b) { return b.v; }), itemStyle: { color: cols[i] }, barMaxWidth: 26, emphasis: { focus: 'series' } }; })
        }, true);
        var dn = EMS.chart.donut(fill(row.children[1]), { data: d.days.map(function (x) { return { name: x.label, value: x.total }; }), unit: 'kWh', colors: dcols, legend: false, labels: d.days.length <= 10 });
        dn.setOption({ series: [{ radius: ['38%', '58%'], label: { formatter: function (q) { return q.name.split(' ')[0] + '  ' + F.num(q.percent, 1) + '%'; } } }] });
      },
      toCsv: function (p) {
        var d = byDay(p);
        return { headers: ['Day'].concat(d.ids.map(name), ['Day total kWh']), rows: d.days.map(function (x, i) { return [x.label].concat(d.per.map(function (s) { return +s[i].v.toFixed(2); }), [+x.total.toFixed(2)]); }), filename: 'meter-energy-ranking-by-day' };
      }
    });
  }

  /* ============ 6. Heat Maps ============ */
  function ramp(kind) {
    var C = EMS.colors();
    return kind === 'peak' ? [mixHex(C.med, 0.85), C.med, C.hi] : [mixHex(C.brand, 0.88), C.light, C.brand, C.dark];
  }
  function hmModel(sel, p, kind) {
    var bins = kind === 'peak' ? D.peakDemand(sel, p.from, p.to, 'hour') : D.energy(sel, p.from, p.to, 'hour');
    var nDays = Math.ceil((p.to - p.from) / DAY), data = [], i;
    var xl = []; for (i = 0; i < nDays; i++) xl.push(F.dateShort(p.from + i * DAY));
    var yl = D.bins(p.from, p.from + DAY, 'hour').map(function (b) { return b.label; });
    bins.forEach(function (b) { if (b.v == null) return; data.push([Math.floor((b.t - p.from) / DAY), Math.round(((b.t - p.from) % DAY) / 36e5), b.v]); });
    var vals = data.map(function (d) { return d[2]; });
    return { xl: xl, yl: yl, data: data, min: Math.min.apply(null, vals), max: Math.max.apply(null, vals) };
  }
  function drawHeat(box, m, kind, unit) {
    var inst = EMS.chart.heatmap(box, { xLabels: m.xl, yLabels: m.yl, data: m.data, min: m.min, max: m.max, unit: unit, colors: ramp(kind) });
    inst.setOption({ grid: { top: 4, bottom: 2, left: 4 }, visualMap: { show: false }, xAxis: { axisLabel: { fontSize: 10 } } });
    return inst;
  }
  function scaleEl(m, kind, unit) {
    var g = 'linear-gradient(90deg,' + ramp(kind).join(',') + ')';
    return h('div', { class: 'pl-scale' }, h('span', { text: F.num(m.min, 0) + ' ' + unit }), h('i', { style: { background: g } }), h('span', { text: F.num(m.max, 0) + ' ' + unit }));
  }
  function heatmaps(el, ctx) {
    var cells = EMS.grid(el, { cols: 4, rows: 2, gap: 8, cells: [{ w: 2 }, { w: 2 }, { w: 4 }] });
    var PER = ['last_30d', 'last_7d', 'this_month', 'last_month'];
    function single(cell, title, kind, unit, csvName) {
      EMS.gadget(cell, {
        title: title, periods: PER, period: 'last_30d', trendId: kind === 'peak' ? 'demand-mdi' : 'site-load',
        render: function (body, p) {
          var m = hmModel(null, p, kind), wrap = h('div', { class: 'pl-hm' }, h('div', { class: 'pl-hm-chart' })); body.appendChild(wrap);
          drawHeat(fill(wrap.firstChild), m, kind, unit); wrap.appendChild(scaleEl(m, kind, unit));
        },
        toCsv: function (p) {
          var m = hmModel(null, p, kind), grid = {};
          m.data.forEach(function (d) { grid[d[0] + ':' + d[1]] = d[2]; });
          return { headers: ['Date'].concat(m.yl.map(function (l) { return l + ' (' + unit + ')'; })), rows: m.xl.map(function (x, di) { return [x].concat(m.yl.map(function (l, hi) { var v = grid[di + ':' + hi]; return v == null ? '' : +v.toFixed(1); })); }), filename: csvName };
        }
      });
    }
    single(cells[0], 'Site Energy by Hour and Day', 'energy', 'kWh', 'site-energy-heatmap');
    single(cells[1], 'Peak Demand by Hour and Day', 'peak', 'kW', 'peak-demand-heatmap');
    EMS.gadget(cells[2], {
      title: 'Energy by Area (hour x day)', periods: PER, period: 'last_30d', trendId: 'energy-meter',
      render: function (body, p) {
        var ids = areas(), grid = h('div', { class: 'pl-mult' }); grid.style.gridTemplateColumns = 'repeat(' + ids.length + ', minmax(0, 1fr))'; body.appendChild(grid);
        ids.forEach(function (id) {
          var m = hmModel(id, p, 'energy'), c = h('div', { class: 'pl-mult-cell' }, h('div', { class: 'pl-mult-t', text: name(id) }), h('div', { class: 'pl-hm-chart' }));
          grid.appendChild(c); drawHeat(fill(c.children[1]), m, 'energy', 'kWh'); c.appendChild(scaleEl(m, 'energy', 'kWh'));
        });
      },
      toCsv: function (p) {
        var rows = [];
        areas().forEach(function (id) { var m = hmModel(id, p, 'energy'); m.data.forEach(function (d) { rows.push([name(id), m.xl[d[0]], m.yl[d[1]], +d[2].toFixed(1)]); }); });
        return { headers: ['Area', 'Date', 'Hour', 'kWh'], rows: rows, filename: 'area-energy-heatmap' };
      }
    });
  }

  /* ============ 7. Sankey ============ */
  function flow(p) {
    var C = EMS.colors(), inc = D.energy(null, p.from, p.to, 'total'), root = name(D.MAIN), nodes = [{ name: root, itemStyle: { color: C.dark } }], links = [], rows = [];
    var pal = palette(areas().length + 1), loss = 'Unmetered / losses';
    function walk(id, depth, color) {
      kids(id).forEach(function (c, i) {
        var col = depth === 0 ? pal[i] : mixHex(color, 0.3), v = D.energy(c, p.from, p.to, 'total');
        nodes.push({ name: name(c), itemStyle: { color: col } }); links.push({ source: name(id), target: name(c), value: v }); rows.push([name(id), name(c), v]);
        walk(c, depth + 1, col);
      });
    }
    walk(D.MAIN, 0, C.dark);
    var metered = sum(kids(D.MAIN).map(function (c) { return D.energy(c, p.from, p.to, 'total'); })), lossV = inc - metered;
    nodes.push({ name: loss, itemStyle: { color: C.hi } }); links.push({ source: root, target: loss, value: lossV, lineStyle: { color: C.hi, opacity: 0.45 } }); rows.push([root, loss, lossV]);
    return { inc: inc, metered: metered, loss: lossV, nodes: nodes, links: links, rows: rows, root: root };
  }
  function sankey(el, ctx) {
    var cell = EMS.grid(el, { cols: 1, rows: 1, cells: [{}] })[0];
    EMS.gadget(cell, {
      title: 'Plant Energy Flow', periods: ['last_30d', 'last_7d', 'today', 'yesterday', 'this_month', 'last_month', 'this_year'], period: 'last_30d', trendId: 'energy-meter',
      render: function (body, p) {
        var f = flow(p), wrap = h('div', { class: 'pl-sk' }, h('div', { class: 'pl-sk-chart' })); body.appendChild(wrap);
        var inst = EMS.chart.sankey(fill(wrap.firstChild), { nodes: f.nodes, links: f.links, unit: 'kWh' });
        inst.setOption({ series: [{ right: 170, layoutIterations: 0, label: { formatter: function (q) { return q.name + '  ' + F.num(q.value, 0); } } }] });
        wrap.appendChild(h('div', { class: 'pl-note', html: '<b>Main Incomer ' + F.num(f.inc, 0) + ' kWh</b> = metered areas ' + F.num(f.metered, 0) + ' kWh + unmetered / losses ' + F.num(f.loss, 0) + ' kWh (' + F.num(100 * f.loss / f.inc, 1) + ' %). Values in kWh.' }));
      },
      toCsv: function (p) {
        var f = flow(p);
        return { headers: ['From', 'To', 'kWh'], rows: f.rows.map(function (r) { return [r[0], r[1], +r[2].toFixed(2)]; }), filename: 'plant-energy-sankey' };
      }
    });
  }

  /* ============ 8. Status Table ============ */
  function statusView(el, ctx) {
    var cell = EMS.grid(el, { cols: 1, rows: 1, cells: [{}] })[0];
    var sort = { key: 'name', dir: 1 }, tables = [], TODAY = EMS.periods.TODAY, DASH = '—';
    function nv(v, d) { return v == null ? DASH : F.num(v, d); }
    var COLS = [
      { k: 'state', h: 'State', val: function (r) { return { alarm: 0, offline: 1, online: 2 }[r.state]; }, td: function (r) { return '<span class="pl-dot ' + r.state + '" title="' + r.state + '"></span><span class="pl-state">' + r.state + '</span>'; } },
      { k: 'name', h: 'Meter', val: function (r) { return r.name.toLowerCase(); }, td: function (r) { return '<b>' + EMS.esc(r.name) + '</b>'; } },
      { k: 'parent', h: 'Parent', val: function (r) { return r.parent.toLowerCase(); }, td: function (r) { return EMS.esc(r.parent); } },
      { k: 'seen', h: 'Last seen', num: 1, val: function (r) { return r.lastSeen; }, td: function (r) { return r.state === 'offline' ? F.dateTime(r.lastSeen) : F.timeSec(r.lastSeen); } },
      { k: 'kw', h: 'kW', num: 1, val: function (r) { return r.kW; }, td: function (r) { return nv(r.kW, 1); } },
      { k: 'v', h: 'V L-L', num: 1, val: function (r) { return r.V; }, td: function (r) { return nv(r.V, 1); } },
      { k: 'a', h: 'A avg', num: 1, val: function (r) { return r.A; }, td: function (r) { return nv(r.A, 1); } },
      { k: 'pf', h: 'PF', num: 1, val: function (r) { return r.PF; }, td: function (r) { return nv(r.PF, 2); } },
      { k: 'hz', h: 'Hz', num: 1, val: function (r) { return r.Hz; }, td: function (r) { return nv(r.Hz, 2); } },
      { k: 'kwh', h: 'kWh today', num: 1, val: function (r) { return r.kWh; }, td: function (r) { return nv(r.kWh, 0); } },
      { k: 'dq', h: 'Data quality %', num: 1, val: function (r) { return r.dq; }, td: function (r) { return nv(r.dq, 1); } },
      { k: 'al', h: 'Active alarms', num: 1, val: function (r) { return r.alarms; }, td: function (r) { return r.alarms ? '<span class="pl-alm">' + r.alarms + '</span>' : '0'; } }
    ];
    function model() {
      return D.meters().map(function (m) {
        var L = D.live(m.id), on = !!(L && L.online), al = D.alarms({ kind: 'alarm', active: true, meterId: m.id }).length;
        return {
          id: m.id, name: m.name, parent: m.parent ? name(m.parent) : '', online: on, state: !on ? 'offline' : al ? 'alarm' : 'online', alarms: al,
          lastSeen: L ? L.lastSeen : m.lastSeen, kW: on ? L.kW : null, V: on ? L.VLL : null, A: on ? sum(L.I) / L.I.length : null, PF: on ? L.PF : null, Hz: on ? L.Hz : null,
          kWh: on ? D.energy(m.id, TODAY, TODAY + DAY, 'total') : null, dq: dq(m.id, TODAY, TODAY + DAY)
        };
      });
    }
    function sorted(rows) {
      var c = COLS.filter(function (x) { return x.k === sort.key; })[0];
      return rows.slice().sort(function (a, b) {
        var x = c.val(a), y = c.val(b);
        if (x == null && y == null) return 0; if (x == null) return 1; if (y == null) return -1;
        return (x < y ? -1 : x > y ? 1 : 0) * sort.dir;
      });
    }
    function build() {
      var wrap = h('div', { class: 'pl-st' }), sum1 = h('div', { class: 'pl-st-sum' }), box = h('div', { class: 'pl-st-wrap' }), tbl = h('table', { class: 'pl-tbl' }), tb = h('tbody');
      var tr = h('tr');
      function tick() {
        var rows = model(), on = rows.filter(function (r) { return r.online; }).length, al = rows.filter(function (r) { return r.state === 'alarm'; }).length;
        sum1.innerHTML = '<b>' + rows.length + '</b> active meters &middot; <span class="pl-dot online"></span><b>' + on + '</b> online &middot; <span class="pl-dot offline"></span><b>' + (rows.length - on) + '</b> offline &middot; <span class="pl-dot alarm"></span><b>' + al + '</b> in alarm <em>Live, updated ' + F.timeSec(D.clockNow()) + ' (' + EMS.config.tzShort + ')</em>';
        tr.querySelectorAll('th').forEach(function (th) { var s = th.getAttribute('data-k') === sort.key; th.setAttribute('aria-sort', s ? (sort.dir > 0 ? 'ascending' : 'descending') : 'none'); th.querySelector('.pl-arr').textContent = s ? (sort.dir > 0 ? '▲' : '▼') : ''; });
        tb.innerHTML = '';
        sorted(rows).forEach(function (r) {
          var go = function () { EMS.router.go('#/diagrams/device/' + r.id); };
          var row = h('tr', { class: 'pl-row ' + r.state, tabindex: '0', role: 'link', 'data-id': r.id, 'aria-label': r.name + ' (' + r.state + '), open device view', onclick: go, onkeydown: function (e) { if (e.key === 'Enter') go(); } });
          COLS.forEach(function (c) { row.appendChild(h('td', { class: c.num ? 'num' : '', 'data-k': c.k, html: c.td(r) })); });
          tb.appendChild(row);
        });
      }
      COLS.forEach(function (c) {
        var b = h('button', { class: 'pl-th', type: 'button', 'aria-label': 'Sort by ' + c.h, onclick: function () { if (sort.key === c.k) sort.dir = -sort.dir; else { sort.key = c.k; sort.dir = 1; } tables.forEach(function (t) { t.update(); }); } }, c.h, h('span', { class: 'pl-arr' }));
        tr.appendChild(h('th', { class: c.num ? 'num' : '', 'data-k': c.k }, b));
      });
      tbl.appendChild(h('thead', null, tr)); tbl.appendChild(tb); box.appendChild(tbl); wrap.appendChild(sum1); wrap.appendChild(box);
      tick(); tables.push({ el: wrap, update: tick });
      return wrap;
    }
    ctx.onTick(function () { tables = tables.filter(function (t) { return t.el.isConnected; }); tables.forEach(function (t) { t.update(); }); });
    EMS.gadget(cell, {
      title: 'Meter Status', period: 'today', subtitle: function (p) { return 'Live, refreshed every 5 s - kWh today since ' + F.time(p.from) + ' (' + EMS.config.tzLabel + ')'; }, trendId: 'site-load',
      render: function (body) { body.appendChild(build()); },
      toCsv: function () {
        function n(v, d) { return v == null ? '' : +v.toFixed(d); }
        return { headers: ['State', 'Meter', 'Parent', 'Last seen', 'kW', 'V L-L', 'A avg', 'PF', 'Hz', 'kWh today', 'Data quality %', 'Active alarms'],
          rows: sorted(model()).map(function (r) { return [r.state, r.name, r.parent, F.dateTime(r.lastSeen), n(r.kW, 1), n(r.V, 1), n(r.A, 1), n(r.PF, 2), n(r.Hz, 2), n(r.kWh, 0), n(r.dq, 1), r.alarms]; }), filename: 'meter-status' };
      }
    });
  }

  /* ============ Folder 3: Copy of Plant Summary (Private) ============ */
  var summaryRender = EMS.getView('dashboards', 'plant-energy/summary');
  function copySummary(el, ctx) {
    el.appendChild(h('div', { class: 'pl-private' }, h('span', { class: 'pl-chip', title: 'Only visible to you', text: 'Private' }), h('span', { text: 'Copy of Plant Summary - your own editable copy' })));
    if (summaryRender) summaryRender(el, ctx);
    else el.appendChild(h('div', { class: 'g-error', text: 'Plant Summary view is not registered.' }));
  }

  EMS.registerView('dashboards', 'plant-energy/ranking', ranking);
  EMS.registerView('dashboards', 'plant-energy/heatmaps', heatmaps);
  EMS.registerView('dashboards', 'plant-energy/sankey', sankey);
  EMS.registerView('dashboards', 'plant-energy/status', statusView);
  EMS.registerView('dashboards', 'my/copy-summary', copySummary);
})();
