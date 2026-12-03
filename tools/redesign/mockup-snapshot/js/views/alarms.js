/* Alarms tab: Active, Unacknowledged, History, By Priority, System Events. Values from EMS.data only. */
(function () {
  'use strict';
  var EMS = window.EMS, h = EMS.h, F = EMS.fmt, esc = EMS.esc;

  var CSS = [
    '.alarms-wrap{display:flex;flex-direction:column;height:100%;min-height:0;gap:8px}',
    '.alarms-scroll{flex:1;min-height:0;overflow:auto;border:1px solid var(--hairline);border-radius:var(--r-sm);background:var(--surface)}',
    '.alarms-wrap.alarms-flow{overflow:auto}',
    '.alarms-bar{display:flex;flex-wrap:wrap;gap:8px 10px;align-items:center;padding-top:6px}',
    '.alarms-bar .alarms-grow{flex:1 1 20px}',
    '.alarms-chip{border:1px solid var(--line-solid);background:var(--surface);color:var(--ink);border-radius:var(--r-pill);padding:3px 11px;font:inherit;font-size:12px;cursor:pointer;display:inline-flex;gap:6px;align-items:center}',
    '.alarms-chip:hover{background:var(--head)}',
    '.alarms-chip.on{background:var(--brand-bg);border-color:var(--brand);color:var(--brand-dark);font-weight:600}',
    '.alarms-sel,.alarms-search{font:inherit;font-size:12px;border:1px solid var(--line-solid);border-radius:var(--r-sm);padding:4px 8px;background:var(--surface);color:var(--ink);height:27px}',
    '.alarms-search{width:190px}',
    '.alarms-btn{font:inherit;font-size:12px;border:1px solid var(--line-solid);border-radius:var(--r-sm);padding:0 10px;height:27px;background:var(--surface);color:var(--ink);cursor:pointer}',
    '.alarms-btn:hover{background:var(--head)}',
    '.alarms-btn.pri{background:var(--brand-dark);border-color:var(--brand-dark);color:#fff}',
    '.alarms-btn.pri:hover{background:var(--brand-dark)}',
    '.alarms-btn[disabled]{opacity:.45;cursor:default}',
    '.alarms-tbl{width:100%;border-collapse:collapse;font-size:12.5px}',
    '.alarms-tbl th{position:sticky;top:0;background:var(--head);text-align:left;font-weight:600;color:var(--muted);padding:7px 8px;border-bottom:1px solid var(--line-solid);white-space:nowrap;z-index:1}',
    '.alarms-tbl td{padding:6px 8px;border-bottom:1px solid var(--hairline-soft);vertical-align:middle}',
    '.alarms-tbl tr:hover td{background:#f7f9fc}',
    '.alarms-tbl td.alarms-msg{min-width:190px}',
    '.alarms-tbl td.alarms-nw{white-space:nowrap}',
    '.alarms-tbl td.alarms-act{white-space:nowrap;text-align:right}',
    '.alarms-tbl a{color:#2a62b8;text-decoration:none}.alarms-tbl a:hover{text-decoration:underline}',
    '.alarms-pri{display:inline-block;min-width:22px;text-align:center;border-radius:var(--r-sm);color:#fff;font-weight:700;font-size:11px;padding:2px 6px}',
    '.alarms-pri.H{background:#b83a3a}.alarms-pri.M{background:#8c5e00}.alarms-pri.L{background:#2f67bd}',
    '.alarms-st{display:inline-block;border-radius:var(--r-pill);padding:1px 9px;font-size:11.5px;font-weight:600}',
    '.alarms-st.active{background:var(--bad-bg);color:var(--bad-text)}.alarms-st.cleared{background:var(--ok-bg);color:var(--ok-text)}',
    '.alarms-ack{color:var(--ok-text);font-weight:700}.alarms-noack{color:var(--muted-2)}',
    '.alarms-mini{font:inherit;font-size:11.5px;border:1px solid var(--line-solid);background:var(--surface);border-radius:var(--r-sm);padding:2px 8px;cursor:pointer;margin-left:4px;color:var(--ink)}',
    '.alarms-mini:hover{background:var(--head)}.alarms-mini.pri{border-color:var(--brand);color:var(--brand-dark);font-weight:600}',
    '.alarms-empty{padding:30px;text-align:center;color:var(--muted)}',
    '.alarms-count{color:var(--muted);font-size:12px}',
    '.alarms-tiles{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}',
    '.alarms-tile{border:1px solid var(--hairline);border-left:5px solid var(--muted);border-radius:var(--r-sm);padding:8px 12px;background:var(--surface);display:flex;align-items:baseline;gap:10px;flex-wrap:wrap}',
    '.alarms-tile.H{border-left-color:var(--p-hi)}.alarms-tile.M{border-left-color:var(--p-med)}.alarms-tile.L{border-left-color:var(--p-lo)}',
    '.alarms-tile b{font-size:26px;line-height:1}.alarms-tile span{color:var(--muted);font-size:12px}',
    '.alarms-chartbox{height:210px;flex:none;border:1px solid var(--hairline);border-radius:var(--r-sm);padding:4px;background:var(--surface);position:relative}',
    '.alarms-chartbox .chart{width:100%;height:100%}',
    '.alarms-grp td{background:var(--head);font-weight:700;color:var(--ink);padding:6px 8px;border-bottom:1px solid var(--line-solid)}',
    '.alarms-tl{list-style:none;margin:0;padding:8px 12px}',
    '.alarms-tl li{display:flex;gap:12px;align-items:flex-start;padding:7px 0;border-bottom:1px solid var(--hairline-soft);position:relative}',
    '.alarms-tl .alarms-dot{flex:none;width:10px;height:10px;border-radius:50%;margin-top:4px;background:var(--nd)}',
    '.alarms-tl .alarms-dot.fail{background:var(--bad)}.alarms-tl .alarms-dot.ok{background:var(--ok)}.alarms-tl .alarms-dot.cfg{background:var(--warn)}.alarms-tl .alarms-dot.svc{background:var(--info)}',
    '.alarms-tl .alarms-tm{flex:none;width:150px;color:var(--muted);white-space:nowrap}',
    '.alarms-tl .alarms-cat{flex:none;width:130px;color:var(--muted);font-size:11.5px;text-transform:uppercase;letter-spacing:.03em}',
    '.alarms-tl .alarms-tx{flex:1;min-width:0}'
  ].join('\n');
  function injectCss() {
    if (document.getElementById('alarms-css')) return;
    var s = document.createElement('style'); s.id = 'alarms-css'; s.textContent = CSS; document.head.appendChild(s);
  }

  var KIND = { voltage_ln: 'Voltage (L-N)', frequency: 'Frequency', power_factor: 'Power factor', demand_mdi: 'Demand / MDI', comm_loss: 'Communication loss' };
  var TREND = { voltage_ln: 'site-voltage', frequency: 'site-load', power_factor: 'pf-reactive', demand_mdi: 'demand-mdi', comm_loss: 'site-load' };
  var PRI = { H: 'High', M: 'Medium', L: 'Low' };
  var HR = 3600000, DAY = 86400000;

  function dur(a, now) {
    var s = a.active ? Math.round((now - a.time) / 1000) : a.durationS;
    if (s == null) return '-';
    var pre = a.active ? 'ongoing ' : '';
    if (s < 60) return pre + (+s.toFixed(1)) + ' s';
    if (s < 3600) return pre + Math.round(s / 60) + ' min';
    return pre + (s / 3600).toFixed(1) + ' h';
  }
  function valLimit(a) {
    if (a.value == null) return '-';
    var u = a.unit ? ' ' + a.unit : '';
    var dp = a.unit === 'Hz' ? 2 : a.unit === 'kW' ? 0 : a.unit === 'V' ? 1 : 2;
    return EMS.fmt.num(a.value, dp) + u + ' vs ' + (a.limit == null ? '-' : EMS.fmt.num(a.limit, dp) + u);
  }
  function csvOf(list, now) {
    return list.map(function (a) { return [a.id, a.priority, a.active ? 'Active' : 'Cleared', a.acked ? 'Yes' : 'No', F.dateTime(a.time), a.meterName, areaOf(a), KIND[a.type] || a.type, a.message, valLimit(a), dur(a, now)]; });
  }
  var CSV_HEAD = ['ID', 'Priority', 'State', 'Acknowledged', 'Time (Pakistan Time)', 'Meter', 'Area', 'Kind', 'Message', 'Value vs limit', 'Duration'];

  function areaOf(a) {
    if (!a.meterId) return '-';
    var n = EMS.data.node(a.meterId);
    var p = n && (n.parent || n.parentId);
    if (p) { var pn = typeof p === 'string' ? EMS.data.node(p) : p; if (pn && pn.name) return pn.name; }
    return n && n.isTotal ? 'Site' : '-';
  }

  /* Shared alarm table with toolbar. opts: {id, base(): alarm list, history, grouped} */
  function alarmTable(root, ctx, opts) {
    var D = EMS.data, st = { pri: {}, kind: '', q: '', period: '30d' };
    var bar = h('div', { class: 'alarms-bar' });
    var wrap = h('div', { class: 'alarms-scroll' });
    var chips = {};
    ['H', 'M', 'L'].forEach(function (p) {
      var c = h('button', { class: 'alarms-chip', type: 'button', onclick: function () { st.pri[p] = !st.pri[p]; c.classList.toggle('on', !!st.pri[p]); c.setAttribute('aria-pressed', !!st.pri[p]); draw(); } }, h('span', { class: 'alarms-pri ' + p, text: p }), PRI[p]);
      c.setAttribute('aria-pressed', 'false'); chips[p] = c; bar.appendChild(c);
    });
    var kindSel = h('select', { class: 'alarms-sel', 'aria-label': 'Kind filter', onchange: function () { st.kind = kindSel.value; draw(); } }, h('option', { value: '', text: 'All kinds' }));
    Object.keys(KIND).forEach(function (k) { kindSel.appendChild(h('option', { value: k, text: KIND[k] })); });
    bar.appendChild(kindSel);
    var per;
    if (opts.history) {
      per = h('select', { class: 'alarms-sel', 'aria-label': 'Period', onchange: function () { st.period = per.value; draw(); } });
      [['24h', 'Last 24 hours'], ['7d', 'Last 7 days'], ['30d', 'Last 30 days'], ['all', 'All available']].forEach(function (o) { per.appendChild(h('option', { value: o[0], text: o[1] })); });
      per.value = st.period; bar.appendChild(per);
    }
    var q = h('input', { class: 'alarms-search', type: 'search', placeholder: 'Search meter, message...', 'aria-label': 'Search alarms', oninput: function () { st.q = q.value.toLowerCase(); draw(); } });
    bar.appendChild(q);
    var count = h('span', { class: 'alarms-count' });
    bar.appendChild(count);
    bar.appendChild(h('span', { class: 'alarms-grow' }));
    var ackAll = h('button', { class: 'alarms-btn', type: 'button', text: 'Acknowledge all shown', onclick: function () {
      var n = 0; cur.forEach(function (a) { if (!a.acked) { D.ackAlarm(a.id); n++; } }); if (n) EMS.toast(n + ' alarm' + (n > 1 ? 's' : '') + ' acknowledged'); draw();
    } });
    var csv = h('button', { class: 'alarms-btn', type: 'button', text: 'Export CSV', onclick: function () { EMS.downloadCsv(opts.id + '-alarms', CSV_HEAD, csvOf(cur, D.clockNow())); } });
    bar.appendChild(ackAll); bar.appendChild(csv);
    root.appendChild(bar); root.appendChild(wrap);
    var cur = [];

    function draw() {
      var now = D.clockNow(), list = opts.base(st, now).filter(function (a) {
        var anyP = st.pri.H || st.pri.M || st.pri.L;
        if (anyP && !st.pri[a.priority]) return false;
        if (st.kind && a.type !== st.kind) return false;
        if (st.q && (a.meterName + ' ' + a.message + ' ' + (KIND[a.type] || '') + ' ' + a.id).toLowerCase().indexOf(st.q) < 0) return false;
        return true;
      });
      cur = list;
      count.textContent = list.length + ' alarm' + (list.length === 1 ? '' : 's');
      ackAll.disabled = !list.some(function (a) { return !a.acked; });
      wrap.innerHTML = '';
      if (!list.length) { wrap.appendChild(h('div', { class: 'alarms-empty', text: 'No alarms match the current filters.' })); return; }
      var t = h('table', { class: 'alarms-tbl' });
      t.innerHTML = '<thead><tr><th>Pri</th><th>State</th><th>Ack</th><th>Time (Pakistan Time)</th><th>Meter</th><th>Area</th><th>Kind</th><th>Message</th><th>Value vs limit</th><th>Duration</th><th></th></tr></thead>';
      var tb = h('tbody'); t.appendChild(tb);
      function row(a) {
        var tr = h('tr', { 'data-id': a.id });
        var ackCell = a.acked ? '<span class="alarms-ack" title="Acknowledged by ' + esc(a.ackedBy || 'operator') + ' at ' + esc(F.dateTime(a.ackedAt)) + '">&#10003;</span>' : '<span class="alarms-noack" title="Not acknowledged">&ndash;</span>';
        tr.innerHTML = '<td><span class="alarms-pri ' + a.priority + '" title="' + PRI[a.priority] + '">' + a.priority + '</span></td>' +
          '<td><span class="alarms-st ' + (a.active ? 'active' : 'cleared') + '">' + (a.active ? 'Active' : 'Cleared') + '</span></td>' +
          '<td>' + ackCell + '</td><td class="alarms-nw">' + esc(F.dateTime(a.time)) + '</td>' +
          '<td class="alarms-nw">' + (a.meterId ? '<a href="#/diagrams/device/' + esc(a.meterId) + '">' + esc(a.meterName) + '</a>' : esc(a.meterName)) + '</td>' +
          '<td class="alarms-nw">' + esc(areaOf(a)) + '</td><td class="alarms-nw">' + esc(KIND[a.type] || a.type) + '</td>' +
          '<td class="alarms-msg">' + esc(a.message) + '</td><td class="alarms-nw">' + esc(valLimit(a)) + '</td><td class="alarms-nw">' + esc(dur(a, now)) + '</td><td class="alarms-act"></td>';
        var act = tr.lastChild;
        if (!a.acked) act.appendChild(h('button', { class: 'alarms-mini pri', type: 'button', text: 'Acknowledge', onclick: function () { D.ackAlarm(a.id); EMS.toast('Acknowledged ' + a.id); draw(); } }));
        act.appendChild(h('button', { class: 'alarms-mini', type: 'button', text: 'Open trend ± 1 h', title: 'Window ' + F.dateTime(a.time - HR) + ' to ' + F.dateTime(a.time + HR), onclick: function () { EMS.toast('Trend window ' + F.dateTime(a.time - HR) + ' - ' + F.dateTime(a.time + HR) + ' (Pakistan Time)'); EMS.router.go('#/trends/' + (TREND[a.type] || 'site-load') + '?from=' + (a.time - HR) + '&to=' + (a.time + HR)); } }));
        return tr;
      }
      if (opts.grouped) {
        ['H', 'M', 'L'].forEach(function (p) {
          var g = list.filter(function (a) { return a.priority === p; }); if (!g.length) return;
          var gr = h('tr', { class: 'alarms-grp' }, h('td', { colspan: 11, text: PRI[p] + ' priority - ' + g.length })); tb.appendChild(gr);
          g.forEach(function (a) { tb.appendChild(row(a)); });
        });
      } else list.forEach(function (a) { tb.appendChild(row(a)); });
      wrap.appendChild(t);
    }
    draw();
    ctx.onCleanup && ctx.onCleanup(function () { /* nothing */ });
    var off = EMS.on('alarms:changed', function () { draw(); });
    if (typeof off === 'function') ctx.onCleanup && ctx.onCleanup(off);
    return { draw: draw };
  }

  function mount(el, ctx, title, build, flow) {
    injectCss();
    EMS.gadget(el, { title: title, subtitleTz: true, subtitle: 'Alarm log', render: function (body) {
      var root = h('div', { class: 'alarms-wrap' + (flow ? ' alarms-flow' : '') }); body.appendChild(root); body.style.overflow = 'hidden'; build(root);
    } });
  }

  var V = {
    active: function (el, ctx) {
      mount(el, ctx, 'Active Alarms', function (root) {
        var c = EMS.data.activeCounts();
        var sum = h('div', { class: 'alarms-bar', style: { paddingTop: '4px' } }, h('span', { class: 'alarms-count', text: 'Active now (same as top-bar counters):' }),
          h('span', { class: 'alarms-pri H', text: 'H ' + c.H }), h('span', { class: 'alarms-pri M', text: 'M ' + c.M }), h('span', { class: 'alarms-pri L', text: 'L ' + c.L }));
        root.appendChild(sum);
        alarmTable(root, ctx, { id: 'active', base: function () { return EMS.data.alarms({ kind: 'alarm', active: true }); } });
      });
    },
    unacked: function (el, ctx) {
      mount(el, ctx, 'Unacknowledged Alarms', function (root) {
        alarmTable(root, ctx, { id: 'unacknowledged', base: function () { return EMS.data.alarms({ kind: 'alarm', acked: false }); } });
      });
    },
    history: function (el, ctx) {
      mount(el, ctx, 'Alarm History', function (root) {
        alarmTable(root, ctx, { id: 'history', history: true, base: function (st, now) {
          var span = { '24h': DAY, '7d': 7 * DAY, '30d': 30 * DAY }[st.period];
          return EMS.data.alarms({ kind: 'alarm', from: span ? now - span : null, to: now + HR });
        } });
      });
    },
    priority: function (el, ctx) {
      mount(el, ctx, 'Alarms by Priority', function (root) {
        var D = EMS.data, now = D.clockNow(), from = now - 30 * DAY, all = D.alarms({ kind: 'alarm', from: from });
        var tiles = h('div', { class: 'alarms-tiles' });
        ['H', 'M', 'L'].forEach(function (p) {
          var n = all.filter(function (a) { return a.priority === p; }).length, act = D.alarms({ kind: 'alarm', active: true, priority: p }).length;
          tiles.appendChild(h('div', { class: 'alarms-tile ' + p }, h('b', { text: String(n) }), h('div', null, h('div', { text: PRI[p] + ' priority' }), h('span', { text: 'last 30 days, ' + act + ' active now' }))));
        });
        root.appendChild(tiles);
        var d0 = Math.floor(now / DAY) * DAY, cats = [], ser = { H: [], M: [], L: [] };
        for (var i = 29; i >= 0; i--) {
          var t0 = d0 - i * DAY; cats.push(F.dateShort(t0));
          ['H', 'M', 'L'].forEach(function (p) { ser[p].push(all.filter(function (a) { return a.priority === p && a.time >= t0 && a.time < t0 + DAY; }).length); });
        }
        var box = h('div', { class: 'alarms-chartbox' }), ch = h('div', { class: 'chart' }); box.appendChild(ch); root.appendChild(box);
        var col = { H: '#da5a5a', M: '#e6a423', L: '#4f86d9' };
        EMS.chart.stackedBar(ch, { categories: cats, yName: 'Alarms', unit: '', series: ['H', 'M', 'L'].map(function (p) { return { name: PRI[p], data: ser[p], color: col[p] }; }) });
        var holder = h('div', { style: { display: 'flex', flexDirection: 'column', flex: '1 0 380px', minHeight: '380px' } }); root.appendChild(holder);
        alarmTable(holder, ctx, { id: 'by-priority', grouped: true, base: function () { return D.alarms({ kind: 'alarm', from: from }); } });
      }, true);
    },
    events: function (el, ctx) {
      mount(el, ctx, 'System Events', function (root) {
        var D = EMS.data, now = D.clockNow(), cat = '', q = '';
        function classify(m) {
          if (/counter reset/i.test(m)) return ['Counter reset', 'cfg'];
          if (/watchdog/i.test(m)) return ['Watchdog', 'fail'];
          if (/service|collector/i.test(m)) return ['Service', 'svc'];
          if (/config|template|tariff/i.test(m)) return ['Configuration', 'cfg'];
          if (/signed/i.test(m)) return ['User session', ''];
          if (/report/i.test(m)) return ['Report', ''];
          if (/backup/i.test(m)) return ['Backup', 'ok'];
          if (/gap|repaired/i.test(m)) return ['Data', 'ok'];
          return ['System', ''];
        }
        function events() {
          var out = D.alarms({ kind: 'event' }).map(function (e) { var c = classify(e.message); return { t: e.time, cat: c[0], dot: c[1], text: e.message }; });
          D.alarms({ kind: 'alarm', type: 'comm_loss' }).forEach(function (a) {
            out.push({ t: a.time, cat: 'Communication', dot: 'fail', text: 'Communication failed: ' + a.meterName });
            if (!a.active && a.clearedAt) out.push({ t: a.clearedAt, cat: 'Communication', dot: 'ok', text: 'Communication restored: ' + a.meterName });
          });
          return out.sort(function (a, b) { return b.t - a.t; });
        }
        var all = events(), cats = [];
        all.forEach(function (e) { if (cats.indexOf(e.cat) < 0) cats.push(e.cat); });
        var bar = h('div', { class: 'alarms-bar' });
        var sel = h('select', { class: 'alarms-sel', 'aria-label': 'Event category', onchange: function () { cat = sel.value; draw(); } }, h('option', { value: '', text: 'All categories' }));
        cats.sort().forEach(function (c) { sel.appendChild(h('option', { value: c, text: c })); });
        var qi = h('input', { class: 'alarms-search', type: 'search', placeholder: 'Search events...', 'aria-label': 'Search events', oninput: function () { q = qi.value.toLowerCase(); draw(); } });
        var cnt = h('span', { class: 'alarms-count' });
        var cur = [];
        bar.appendChild(sel); bar.appendChild(qi); bar.appendChild(cnt); bar.appendChild(h('span', { class: 'alarms-grow' }));
        bar.appendChild(h('button', { class: 'alarms-btn', type: 'button', text: 'Export CSV', onclick: function () { EMS.downloadCsv('system-events', ['Time (Pakistan Time)', 'Category', 'Event'], cur.map(function (e) { return [F.dateTime(e.t), e.cat, e.text]; })); } }));
        var wrap = h('div', { class: 'alarms-scroll' }); root.appendChild(bar); root.appendChild(wrap);
        function draw() {
          cur = all.filter(function (e) { return t(e); });
          function t(e) { return (!cat || e.cat === cat) && (!q || (e.text + ' ' + e.cat).toLowerCase().indexOf(q) >= 0); }
          cnt.textContent = cur.length + ' events';
          wrap.innerHTML = '';
          if (!cur.length) { wrap.appendChild(h('div', { class: 'alarms-empty', text: 'No events match.' })); return; }
          var ul = h('ul', { class: 'alarms-tl' });
          cur.forEach(function (e) { ul.appendChild(h('li', null, h('span', { class: 'alarms-dot ' + e.dot }), h('span', { class: 'alarms-tm', text: F.dateTime(e.t) }), h('span', { class: 'alarms-cat', text: e.cat }), h('span', { class: 'alarms-tx', text: e.text }))); });
          wrap.appendChild(ul);
        }
        draw();
      });
    }
  };
  Object.keys(V).forEach(function (id) { EMS.registerView('alarms', id, V[id]); });
})();
