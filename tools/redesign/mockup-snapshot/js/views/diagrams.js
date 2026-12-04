/* Diagrams tab: One-line Diagram (auto-laid-out from EMS.data.hierarchy), Communications, Meter List.
   Shared helpers are exported on EMS.dg for device.js. No literal measurements: everything comes from EMS.data. */
(function () {
  'use strict';
  var EMS = window.EMS, h = EMS.h, F = EMS.fmt, esc = EMS.esc;
  var NS = 'http://www.w3.org/2000/svg';
  var ICON_DIR = 'assets/icons/sld/';
  var LOAD_ICONS = { motor: 1, fan: 1, lighting: 1, pump: 1, process: 1, building: 1, generic: 1 };

  /* ---------- shared helpers ---------- */
  function kw(v) { return F.num(v, 1) + ' kW'; }
  function dash(v, dp, unit) { return v == null || isNaN(v) ? '—' : F.num(v, dp) + (unit ? ' ' + unit : ''); }
  function since(ms) {
    var m = Math.max(0, Math.floor(ms / 60000)), d = Math.floor(m / 1440), hh = Math.floor((m % 1440) / 60), mm = m % 60;
    return (d ? d + 'd ' : '') + hh + 'h ' + mm + 'm';
  }
  function walk(n, fn, parent) { fn(n, parent); (n.children || []).forEach(function (c) { walk(c, fn, n); }); }
  function findNode(id, tree) { var f = null, p = null; walk(tree || EMS.data.hierarchy, function (n, par) { if (n.id === id) { f = n; p = par; } }); return f ? { node: f, parent: p } : null; }
  function areaName(id) {
    var r = findNode(id); if (!r) return '';
    if (r.node.isTotal) return 'Site';
    return r.parent && r.parent.type === 'area' ? r.parent.name : (r.parent ? r.parent.name : '');
  }
  function alarmPrio() { /* highest active alarm priority per meter */
    var rank = { H: 3, M: 2, L: 1 }, out = {};
    EMS.data.alarms({ kind: 'alarm', active: true }).forEach(function (a) { if (a.meterId && (!out[a.meterId] || rank[a.priority] > rank[out[a.meterId]])) out[a.meterId] = a.priority; });
    return out;
  }
  function pill(online) { return h('span', { class: 'dg-pill ' + (online ? 'ok' : 'bad'), text: online ? 'Online' : 'Offline' }); }
  EMS.dg = { kw: kw, dash: dash, since: since, findNode: findNode, areaName: areaName, alarmPrio: alarmPrio, pill: pill, esc: esc };

  /* ---------- svg string helpers ---------- */
  function T(x, y, s, cls, anchor, extra) { return '<text class="dg-t ' + (cls || '') + '" x="' + x + '" y="' + y + '"' + (anchor ? ' text-anchor="' + anchor + '"' : '') + (extra || '') + '>' + esc(s) + '</text>'; }
  function breaker(cx, y) {
    return '<rect x="' + (cx - 7) + '" y="' + y + '" width="14" height="22" fill="#fff"/>' +
      '<path class="dg-zig" d="M' + cx + ' ' + y + 'v3l-5 3 10 5-10 5 5 3v3" fill="none"/>' +
      '<circle cx="' + cx + '" cy="' + y + '" r="1.8" fill="#111"/><circle cx="' + cx + '" cy="' + (y + 22) + '" r="1.8" fill="#111"/>';
  }
  function img(name, x, y, w, hh) { return '<image href="' + ICON_DIR + name + '.svg" x="' + x + '" y="' + y + '" width="' + w + '" height="' + hh + '"/>'; }
  function meterG(id, cx, y, label, extra) { /* clickable meter icon + alarm badge + highlight ring */
    return '<g class="dg-meter" data-id="' + id + '" tabindex="0" role="link" aria-label="' + esc(label) + ' - open device page">' +
      '<rect class="dg-hit" x="' + (cx - 20) + '" y="' + (y - 2) + '" width="40" height="40" fill="transparent"/>' +
      img('meter', cx - 18, y, 36, 36) +
      '<rect class="dg-ring" x="' + (cx - 23) + '" y="' + (y - 5) + '" width="46" height="46" rx="6" fill="none"/>' +
      '<g class="dg-badge" data-badge="' + id + '" style="display:none"><circle cx="' + (cx - 18) + '" cy="' + y + '" r="7.5"/><text class="dg-bt" x="' + (cx - 18) + '" y="' + (y + 3.4) + '" text-anchor="middle">H</text></g>' +
      (extra || '') + '</g>';
  }
  function trendIcon(id, x, y) {
    return '<g class="dg-trend" data-trend="' + id + '"><rect x="' + x + '" y="' + y + '" width="26" height="26" rx="3" fill="#f6f7f8" stroke="#cfd4d9"/>' +
      '<path class="dg-arr" d="M' + (x + 7) + ' ' + (y + 19) + 'v-11m-3.5 4 3.5-4 3.5 4" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>' +
      '<path d="M' + (x + 13) + ' ' + (y + 8) + 'l3 11 3-11 3 11" fill="none" stroke="#7a838c" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></g>';
  }
  function thermo(x, y) {
    return '<g fill="none" stroke="#111" stroke-width="1.6"><rect x="' + (x - 3) + '" y="' + y + '" width="6" height="18" rx="3"/><circle cx="' + x + '" cy="' + (y + 22) + '" r="5" fill="#e0262d"/></g><path d="M' + x + ' ' + (y + 8) + 'v10" stroke="#e0262d" stroke-width="2.6"/>';
  }
  function xfmrSym(cx, cy) { return '<circle cx="' + cx + '" cy="' + (cy - 7) + '" r="12" fill="#fff" stroke="#111" stroke-width="1.6"/><circle cx="' + cx + '" cy="' + (cy + 7) + '" r="12" fill="#fff" stroke="#111" stroke-width="1.6"/>'; }

  /* ---------- One-line Diagram ---------- */
  function buildSld(model) {
    var M = model.M, p = [], cxI = model.cxI, busY = model.busY, inc = model.incomer, ids = [];
    var s = [];
    /* top section */
    var topWire = 'M' + cxI + ' 52';
    if (model.utility) {
      var cu = model.cxU;
      s.push('<path class="dg-w" d="M' + cu + ' 40V16H' + cxI + 'V52"/>');
      s.push(img('utility', cu - 18, 40, 36, 36));
      s.push(T(cu - 26, 62, model.utility.name, '', 'end'));
      s.push('<path class="dg-w" d="M' + cu + ' 76V152"/>');
      s.push(breaker(cu, 84));
      s.push(meterG('', cu, 116, 'Utility meter', '').replace(' tabindex="0" role="link"', '').replace('class="dg-meter"', 'class="dg-meter dg-static" data-util="1"').replace(/ aria-label="[^"]*"/, ''));
      s.push(T(cu, 176, '', 'dg-kw', 'middle', ' data-util-kw="1"'));
      s.push(thermo(cu + 34, 88)); s.push('<text class="dg-t dg-kw" x="' + (cu + 46) + '" y="106" data-temp="1"></text>');
    } else { s.push('<path class="dg-w" d="M' + cxI + ' 16V52"/>'); }
    if (model.xfmr) {
      s.push(xfmrSym(cxI, 72)); s.push(T(cxI + 22, 76, model.xfmr.name, '', 'start'));
      s.push('<path class="dg-w" d="M' + cxI + ' 92V' + busY + '"/>');
    } else s.push('<path class="dg-w" d="M' + cxI + ' 52V' + busY + '"/>');
    /* incomer */
    s.push(breaker(cxI, 104));
    if (inc.meter) {
      s.push(meterG(inc.id, cxI, 136, inc.name));
      ids.push(inc.id);
      s.push(T(cxI - 26, 158, inc.name, '', 'end'));
      s.push(trendIcon(inc.id, cxI + 22, 136));
      s.push(T(cxI + 24, 186, '', 'dg-kw', 'start', ' data-kw="' + inc.id + '"'));
    }
    /* main bus */
    s.push('<path class="dg-bus" d="M' + model.busX1 + ' ' + busY + 'H' + model.busX2 + '"/>');
    s.push(T(cxI + 16, busY - 8, '', 'dg-kw', 'start', ' data-busl="' + inc.id + '"'));
    /* drops */
    model.items.forEach(function (it) {
      var n = it.node, cx = it.cx, y0 = it.y0;
      if (it.kind === 'leaf') {
        s.push('<path class="dg-w" d="M' + cx + ' ' + y0 + 'V' + (y0 + M.leafLoad) + '"/>');
        s.push(breaker(cx, y0 + M.breaker));
        if (n.meter) { s.push(meterG(n.id, cx, y0 + M.meter, n.name)); ids.push(n.id); s.push(T(cx + 24, y0 + M.kwY, '', 'dg-kw', 'start', ' data-kw="' + n.id + '"')); }
        var ic = LOAD_ICONS[n.icon] ? n.icon : 'generic';
        s.push('<g class="dg-load" data-load="' + n.id + '">' + img(ic, cx - 16, y0 + M.leafLoad, 32, 32) + '</g>');
        it.nameLines.forEach(function (l, i) { s.push(T(cx, y0 + M.leafName + i * 18, l, '', 'middle')); });
      } else {
        s.push('<path class="dg-w" d="M' + cx + ' ' + y0 + 'V' + it.busY + '"/>');
        s.push(breaker(cx, y0 + M.breaker));
        if (n.meter) { s.push(meterG(n.id, cx, y0 + M.meter, n.name)); ids.push(n.id); s.push(T(cx + 24, y0 + M.kwY, '', 'dg-kw', 'start', ' data-kw="' + n.id + '"')); }
        else s.push(T(cx + 12, y0 + M.kwY, '', 'dg-kw', 'start', ' data-gkw="' + n.id + '"'));
        s.push('<path class="dg-bus" d="M' + it.busX1 + ' ' + it.busY + 'H' + it.busX2 + '"/>');
        s.push(T(cx - 8, it.busY - 8, '', 'dg-kw', 'end', ' data-gv="' + n.id + '"'));
        s.push(T(cx, it.nameY, n.name, 'dg-gn', 'middle'));
      }
    });
    return { svg: s.join(''), meterIds: ids };
  }

  function renderOneLine(body, ctx, tree) {
    var D = EMS.data, model = EMS.sld.layout(tree || D.hierarchy);
    body.classList.add('dg-sld-body');
    if (model.empty) { body.appendChild(h('div', { class: 'dg-empty', text: 'No hierarchy configured.' })); return; }
    var built = buildSld(model);
    var area = h('div', { class: 'dg-area' }), foot = h('div', { class: 'dg-foot', text: 'Load names are examples. Values are live (5 s).' });
    var svgHost = h('div', { class: 'dg-svg', html: '<svg xmlns="' + NS + '" viewBox="0 0 ' + model.width + ' ' + model.height + '" width="' + model.width + '" height="' + model.height + '" role="group" aria-label="One-line diagram">' + built.svg + '</svg>' });
    area.appendChild(svgHost); body.appendChild(area); body.appendChild(foot);
    var svg = svgHost.firstChild, tip = h('div', { class: 'dg-tip', role: 'tooltip' }); body.appendChild(tip);

    /* fit to the card */
    function fit() {
      var cw = area.clientWidth - 4, ch = area.clientHeight - 4;
      if (cw <= 0 || ch <= 0) return;
      var sc = Math.min(cw / model.width, ch / model.height, 1.25); sc = Math.max(sc, 0.62);
      svg.setAttribute('width', Math.round(model.width * sc)); svg.setAttribute('height', Math.round(model.height * sc));
      guardNav();
    }
    function guardNav() { /* the overlay navigator must never cover diagram labels: if it would, it takes its own row for good */
      var nav = body.querySelector('.dg-nav'); if (!nav || nav.classList.contains('flow')) return;
      var nr = nav.getBoundingClientRect(), hit = false;
      svg.querySelectorAll('text,image').forEach(function (e) { var r = e.getBoundingClientRect(); if (r.width && r.left < nr.right + 6 && r.right > nr.left - 6 && r.top < nr.bottom + 6 && r.bottom > nr.top - 6) hit = true; });
      if (hit) nav.classList.add('flow');
    }
    var ro = new ResizeObserver(fit); ro.observe(area); ctx.onCleanup(function () { ro.disconnect(); }); fit();

    /* live values */
    var prevV = {};
    function q(sel) { return svg.querySelector(sel); }
    function leafLives(it) { var out = []; (function rec(x) { if (!x.children.length) { if (x.node.meter) out.push(D.live(x.id)); } else x.children.forEach(rec); })(it); return out; }
    var itemById = {}; model.items.forEach(function (it) { itemById[it.id] = it; });
    function update() {
      if (!svg.isConnected) return;
      var prio = alarmPrio(), incLive = model.incomer.meter ? D.live(model.incomer.id) : null;
      built.meterIds.forEach(function (id) {
        var L = D.live(id), g = q('.dg-meter[data-id="' + id + '"]'), t = q('[data-kw="' + id + '"]');
        var on = !!(L && L.online);
        if (g) g.classList.toggle('off', !on);
        if (t) { t.textContent = on ? kw(L.kW) : '—'; t.classList.toggle('off', !on); }
        var b = q('[data-badge="' + id + '"]');
        if (b) { var pr = prio[id]; b.style.display = pr ? '' : 'none'; if (pr) { b.setAttribute('class', 'dg-badge p-' + pr); b.querySelector('text').textContent = pr; } }
        var ld = q('[data-load="' + id + '"]'); if (ld) ld.classList.toggle('off', !on);
        var tr = q('[data-trend="' + id + '"]');
        if (tr && on) { var up = prevV[id] == null ? L.VLL >= 399.2 : L.VLL >= prevV[id]; prevV[id] = L.VLL; tr.setAttribute('class', 'dg-trend ' + (up ? 'up' : 'down')); tr.querySelector('.dg-arr').setAttribute('transform', up ? '' : 'translate(0 27) scale(1 -1)'); }
      });
      model.items.forEach(function (it) {
        if (it.kind !== 'group' || it.node.meter) { if (it.kind === 'group' && it.node.meter) fillGroupV(it); return; }
        var ls = leafLives(it).filter(function (l) { return l && l.online; }), t = q('[data-gkw="' + it.id + '"]');
        if (t) { t.textContent = ls.length ? kw(ls.reduce(function (a, l) { return a + l.kW; }, 0)) : '—'; }
        fillGroupV(it);
      });
      function fillGroupV(it) {
        var ls = leafLives(it).filter(function (l) { return l && l.online; }), t = q('[data-gv="' + it.id + '"]');
        if (t) t.textContent = ls.length ? F.num(ls.reduce(function (a, l) { return a + l.VLL; }, 0) / ls.length, 1) + ' V' : '—';
      }
      var bl = q('[data-busl="' + model.incomer.id + '"]');
      if (bl) bl.textContent = incLive && incLive.online ? F.num(incLive.VLL, 1) + ' V   ' + kw(incLive.kW) : '—';
      var uk = q('[data-util-kw]'); if (uk) uk.textContent = incLive && incLive.online ? kw(incLive.kW) : '—';
      var tm = q('[data-temp]'); if (tm) tm.textContent = D.weather().tempC + ' °C';
    }
    update(); ctx.onTick(update); EMS.on('alarms:changed', update);

    /* hover tooltip + click */
    svg.addEventListener('mouseover', function (e) {
      var g = e.target.closest && e.target.closest('.dg-meter[data-id]'); if (!g || g.classList.contains('dg-static') || !g.getAttribute('data-id')) return;
      var id = g.getAttribute('data-id'), L = D.live(id), nd = D.node(id), Iav = L && L.online ? (L.I[0] + L.I[1] + L.I[2]) / 3 : null;
      tip.innerHTML = '<b>' + esc(nd ? nd.name : id) + '</b>' + (L && L.online ?
        '<div>Power <span>' + kw(L.kW) + '</span></div><div>Voltage L-L <span>' + F.num(L.VLL, 1) + ' V</span></div><div>Current <span>' + F.num(Iav, 1) + ' A</span></div><div>Power factor <span>' + F.num(L.PF, 2) + '</span></div>' :
        '<div class="bad">Offline - last seen ' + (L ? F.dateTime(L.lastSeen) : '') + '</div>') + '<div class="dg-tip-h">Click to open device page</div>';
      tip.style.display = 'block'; moveTip(e);
    });
    svg.addEventListener('mousemove', moveTip);
    svg.addEventListener('mouseout', function (e) { var g = e.target.closest && e.target.closest('.dg-meter'); if (g) tip.style.display = 'none'; });
    function moveTip(e) {
      if (tip.style.display !== 'block') return;
      var r = body.getBoundingClientRect(), x = e.clientX - r.left + 14, y = e.clientY - r.top + 14;
      x = Math.min(x, r.width - tip.offsetWidth - 6); y = Math.min(y, r.height - tip.offsetHeight - 6);
      tip.style.left = Math.max(4, x) + 'px'; tip.style.top = Math.max(4, y) + 'px';
    }
    function open(g) { var id = g.getAttribute('data-id'); if (id && !g.classList.contains('dg-static')) EMS.router.go('#/diagrams/device/' + id); }
    svg.addEventListener('click', function (e) { var g = e.target.closest && e.target.closest('.dg-meter'); if (g) open(g); });
    svg.addEventListener('keydown', function (e) { if (e.key === 'Enter') { var g = e.target.closest && e.target.closest('.dg-meter'); if (g) open(g); } });

    /* Recent Voltage Alarms navigator */
    var list = D.alarms({ type: 'voltage_ln' }), idx = 0;
    var timeEl = h('div', { class: 'dg-nav-time' }), cntEl = h('div', { class: 'dg-nav-cnt' }), whoEl = h('div', { class: 'dg-nav-who' });
    var older = h('button', { type: 'button', class: 'dg-nav-btn', 'aria-label': 'Older voltage alarm', html: EMS.icons.back, onclick: function () { go(idx + 1); } });
    var newer = h('button', { type: 'button', class: 'dg-nav-btn', 'aria-label': 'Newer voltage alarm', html: '<span style="display:block;transform:scaleX(-1)">' + EMS.icons.back + '</span>', onclick: function () { go(idx - 1); } });
    var nav = h('div', { class: 'dg-nav' }, h('div', { class: 'dg-nav-title', text: 'Recent Voltage Alarms' }), h('div', { class: 'dg-nav-row' }, older, timeEl, newer), cntEl, whoEl);
    body.appendChild(nav);
    function go(i) { if (!list.length) return; idx = Math.max(0, Math.min(list.length - 1, i)); showNav(); }
    function showNav() {
      svg.querySelectorAll('.dg-meter.hl').forEach(function (g) { g.classList.remove('hl'); });
      if (!list.length) { timeEl.textContent = 'No voltage alarms'; cntEl.textContent = ''; whoEl.textContent = ''; older.disabled = newer.disabled = true; return; }
      var a = list[idx], g = a.meterId && svg.querySelector('.dg-meter[data-id="' + a.meterId + '"]');
      timeEl.textContent = 'Time Since : ' + since(D.clockNow() - a.time);
      cntEl.textContent = 'Alarm ' + (idx + 1) + ' of ' + list.length + (idx === 0 ? ' (Most Recent)' : '');
      whoEl.textContent = a.meterName + ' · ' + a.message + (a.magnitudePct != null ? ' · ' + F.num(a.magnitudePct, 0) + ' %' : '');
      older.disabled = idx >= list.length - 1; newer.disabled = idx <= 0;
      if (g) g.classList.add('hl'); else whoEl.textContent += ' (not on diagram)';
    }
    showNav(); ctx.onTick(function () { if (list.length && nav.isConnected) timeEl.textContent = 'Time Since : ' + since(D.clockNow() - list[idx].time); });
    fit(); body._sld = { model: model, go: go };
  }

  EMS.registerView('diagrams', 'one-line', function (el, ctx) {
    var cells = EMS.grid(el, { cols: 1, rows: 1, minRow: 300, cells: [{}] });
    cells[0].classList.add('dg-ref');
    EMS.gadget(cells[0], {
      title: 'One-line Diagram', subtitle: '', trendId: 'site-load',
      render: function (body) { renderOneLine(body, ctx); },
      toCsv: function () { return { headers: ['Meter', 'Name', 'kW', 'V L-L'], rows: EMS.data.meters().map(function (m) { var L = EMS.data.live(m.id); return [m.id, m.name, L && L.online ? +L.kW.toFixed(1) : '', L && L.online ? +L.VLL.toFixed(1) : '']; }), filename: 'one-line-diagram' }; }
    });
  });
  EMS.dg.renderOneLine = renderOneLine;

  /* ---------- Communications ---------- */
  function renderComms(body, ctx) {
    var D = EMS.data, meters = D.meters(), gws = {};
    meters.forEach(function (m) { (gws[m.gateway || 'GW-?'] = gws[m.gateway || 'GW-?'] || []).push(m); });
    var gnames = Object.keys(gws).sort();
    var rowH = 56, boxH = 44, y = 46, blocks = [];
    gnames.forEach(function (g) { var n = gws[g].length, bh = Math.max(n * rowH, 84) + 12; blocks.push({ name: g, y: y, h: bh, ms: gws[g] }); y += bh; });
    var H = y + 10, midY = (46 + y - 12) / 2, W = 1060, s = [];
    var X = { srv: 16, col: 236, gw: 470, mt: 730 }, WD = { srv: 160, col: 170, gw: 190, mt: 300 };
    [['srv', 'Diagram server'], ['col', 'Collector'], ['gw', 'Connections (Modbus TCP gateways)'], ['mt', 'Meters']].forEach(function (c) { s.push(T(X[c[0]], 24, c[1], 'dg-ch', 'start')); });
    function box(x, yy, wd, hh, title, sub, key, cls) {
      return '<g class="dg-node ' + (cls || '') + '"><rect x="' + x + '" y="' + yy + '" width="' + wd + '" height="' + hh + '" rx="6"/><circle class="dg-dot" cx="' + (x + 14) + '" cy="' + (yy + 16) + '" r="5"/>' +
        T(x + 26, yy + 20, title, 'dg-nt', 'start') + T(x + 14, yy + 37, sub, 'dg-ns', 'start', key ? ' data-k="' + key + '"' : '') + '</g>';
    }
    var linkCls = function (st) { return 'dg-link ' + st; };
    var gwStatus = {};
    blocks.forEach(function (b) { var on = b.ms.filter(function (m) { return m.online; }).length; gwStatus[b.name] = on === b.ms.length ? 'ok' : on === 0 ? 'bad' : 'warn'; });
    var anyBad = gnames.some(function (g) { return gwStatus[g] !== 'ok'; });
    /* links first (under boxes) */
    s.push('<path class="' + linkCls('ok') + '" d="M' + (X.srv + WD.srv) + ' ' + midY + 'H' + X.col + '"/>');
    blocks.forEach(function (b) {
      var gy = b.y + b.h / 2;
      s.push('<path class="' + linkCls(gwStatus[b.name]) + '" d="M' + (X.col + WD.col) + ' ' + midY + 'H' + (X.col + WD.col + 32) + 'V' + gy + 'H' + X.gw + '"/>');
      b.ms.forEach(function (m, i) {
        var my = b.y + (b.h - b.ms.length * rowH) / 2 + i * rowH + rowH / 2;
        s.push('<path class="' + linkCls(m.online ? 'ok' : 'bad') + '" d="M' + (X.gw + WD.gw) + ' ' + gy + 'H' + (X.gw + WD.gw + 24) + 'V' + my + 'H' + X.mt + '"/>');
      });
    });
    s.push(box(X.srv, midY - boxH / 2, WD.srv, boxH, 'Diagram server', 'Running', null, 'ok'));
    s.push(box(X.col, midY - boxH / 2, WD.col, boxH, 'Collector', '', 'col', anyBad ? 'warn' : 'ok'));
    blocks.forEach(function (b) {
      var gy = b.y + b.h / 2;
      s.push(box(X.gw, gy - boxH / 2, WD.gw, boxH, b.name, '', 'gw:' + b.name, gwStatus[b.name]));
      b.ms.forEach(function (m, i) {
        var my = b.y + (b.h - b.ms.length * rowH) / 2 + i * rowH + rowH / 2;
        s.push(box(X.mt, my - 21, WD.mt, 42, m.name, '', 'm:' + m.id, m.online ? 'ok' : 'bad'));
      });
    });
    var host = h('div', { class: 'dg-comms', html: '<svg xmlns="' + NS + '" viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '" role="img" aria-label="Communications diagram">' + s.join('') + '</svg>' });
    var legend = h('div', { class: 'dg-legend', html: '<span><i class="ok"></i>Online</span><span><i class="warn"></i>Degraded (some meters offline)</span><span><i class="bad"></i>Offline</span>' });
    body.classList.add('dg-comms-body'); body.appendChild(host); body.appendChild(legend);
    var svg = host.firstChild;
    function upd() {
      if (!svg.isConnected) return;
      function set(k, t) { var e = svg.querySelector('[data-k="' + k + '"]'); if (e) e.textContent = t; }
      var allLast = 0, on = 0;
      meters.forEach(function (m) {
        var L = D.live(m.id), up = L && L.online; if (up) { on++; allLast = Math.max(allLast, L.lastSeen); }
        set('m:' + m.id, 'Unit ' + m.unit + ' · ' + (up ? 'last seen ' + F.timeSec(L.lastSeen) : 'last seen ' + F.time(L.lastSeen) + ' (' + since(D.clockNow() - L.lastSeen) + ' ago)'));
      });
      blocks.forEach(function (b) {
        var ls = b.ms.map(function (m) { return D.live(m.id); }), ons = ls.filter(function (l) { return l.online; });
        set('gw:' + b.name, ons.length + ' of ' + b.ms.length + ' meters · ' + (ons.length ? F.timeSec(Math.max.apply(null, ons.map(function (l) { return l.lastSeen; }))) : 'no data'));
      });
      set('col', on + ' of ' + meters.length + ' meters · ' + F.timeSec(allLast || D.clockNow()));
    }
    upd(); ctx.onTick(upd);
  }
  EMS.registerView('diagrams', 'comms', function (el, ctx) {
    var cells = EMS.grid(el, { cols: 1, rows: 1, minRow: 300, cells: [{}] });
    EMS.gadget(cells[0], { title: 'Communications', subtitle: 'Diagram server → collector → connections → meters', trendId: 'site-load', render: function (body) { renderComms(body, ctx); } });
  });

  /* ---------- Meter List ---------- */
  EMS.registerView('diagrams', 'meter-list', function (el, ctx) {
    var D = EMS.data, cells = EMS.grid(el, { cols: 1, rows: 1, minRow: 300, cells: [{}] });
    EMS.gadget(cells[0], {
      title: 'Meter List', subtitle: function () { return D.meters().length + ' active meters'; }, trendId: 'energy-meter',
      render: function (body) {
        var from = Math.floor(D.clockNow() / 864e5) * 864e5, grid = h('div', { class: 'dg-cards' }), cards = {};
        D.meters().forEach(function (m) {
          var c = h('div', { class: 'dg-card', role: 'link', tabindex: '0', 'aria-label': m.name + ' - open device page', onclick: function () { EMS.router.go('#/diagrams/device/' + m.id); }, onkeydown: function (e) { if (e.key === 'Enter') EMS.router.go('#/diagrams/device/' + m.id); } });
          c.innerHTML = '<div class="dg-card-h"><img src="' + ICON_DIR + (LOAD_ICONS[m.icon] ? m.icon : 'generic') + '.svg" alt="" width="30" height="30"><div><div class="dg-card-n">' + esc(m.name) + '</div><div class="dg-card-a">' + esc(areaName(m.id) || '') + '</div></div><span class="dg-pill" data-s></span></div>' +
            '<div class="dg-card-g"><div><span>Power</span><b data-kw></b></div><div><span>Energy today</span><b data-kwh>' + F.num(D.energy(m.id, from, D.NOW, 'total'), 0) + ' kWh</b></div></div><div class="dg-card-l" data-l></div>';
          cards[m.id] = c; grid.appendChild(c);
        });
        body.appendChild(h('div', { class: 'dg-scroll' }, grid));
        function upd() {
          D.meters().forEach(function (m) {
            var c = cards[m.id]; if (!c || !c.isConnected) return; var L = D.live(m.id), on = !!(L && L.online);
            var s = c.querySelector('[data-s]'); s.textContent = on ? 'Online' : 'Offline'; s.className = 'dg-pill ' + (on ? 'ok' : 'bad');
            c.querySelector('[data-kw]').textContent = on ? kw(L.kW) : '—';
            c.querySelector('[data-l]').textContent = on ? 'Last seen ' + F.timeSec(L.lastSeen) : 'Last seen ' + F.dateTime(L.lastSeen) + ' (' + since(D.clockNow() - L.lastSeen) + ' ago)';
            c.classList.toggle('off', !on);
          });
        }
        upd(); ctx.onTick(upd);
      },
      toCsv: function () { var from = Math.floor(D.clockNow() / 864e5) * 864e5; return { headers: ['Meter', 'Area', 'kW', 'kWh today', 'Status'], rows: D.meters().map(function (m) { var L = D.live(m.id); return [m.name, areaName(m.id), L.online ? +L.kW.toFixed(1) : '', Math.round(D.energy(m.id, from, D.NOW, 'total')), L.online ? 'Online' : 'Offline']; }), filename: 'meter-list' }; }
    });
  });
})();
