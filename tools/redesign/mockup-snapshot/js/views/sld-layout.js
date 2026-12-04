/* One-line diagram auto-layout. Pure geometry, meter-agnostic: reads ONLY the EMS.data.hierarchy tree (or any tree of the same shape).
   Retired nodes are dropped. Every leaf owns one slot, a group is as wide as its children and is centred on them, so two drops of the
   same level never overlap whatever the shape. EMS.sld.layout(tree) -> model used by js/views/diagrams.js. */
(function (w) {
  'use strict';
  var EMS = w.EMS;
  var M = {
    slot: 112,          /* min width of one leaf slot */
    pad: 28,            /* outer padding */
    busY: 238,          /* y of the main bus */
    cxU: 132,           /* x of the utility column */
    minGap: 214,        /* min distance utility column -> incomer column */
    breaker: 12,        /* drop-relative y: breaker top */
    meter: 44,          /* drop-relative y: meter icon top (icon is 36x36) */
    kwY: 66,            /* drop-relative baseline of the kW label */
    leafLoad: 102,      /* drop-relative y: load icon top (32x32) */
    leafName: 150,      /* drop-relative baseline of first name line */
    leafH: 190,         /* drop-relative height of a leaf (two name lines) */
    busRel: 120,        /* drop-relative y of a sub-bus */
    groupName: 30       /* extra height under a group for its bold name */
  };

  function textW(s, fs, bold) { return String(s).length * fs * (bold ? 0.64 : 0.58); }
  function wrap(name, max) {
    var words = String(name).split(/\s+/), lines = [''];
    words.forEach(function (wd) {
      var cur = lines[lines.length - 1];
      if (cur && (cur + ' ' + wd).length > max && lines.length < 2) lines.push(wd);
      else lines[lines.length - 1] = cur ? cur + ' ' + wd : wd;
    });
    return lines;
  }

  /* deep copy without retired nodes; empty unmetered groups disappear */
  function prune(n) {
    if (!n || n.retired) return null;
    var kids = (n.children || []).map(prune).filter(Boolean);
    if (!kids.length && !n.meter && n.type !== 'meter' && n.type !== 'utility' && n.type !== 'transformer' && n.type !== 'incomer') return null;
    var c = {}; for (var k in n) c[k] = n[k]; c.children = kids; return c;
  }
  function findIncomer(root) {
    var chain = [], n = root;
    while (n) { if (n.meter && n.isTotal) return { chain: chain, incomer: n }; chain.push(n); n = n.children[0]; }
    return { chain: [], incomer: root };
  }

  function width(n) {
    if (!n.children.length) {
      var lines = wrap(n.name, 15), lw = Math.max.apply(null, lines.map(function (l) { return textW(l, 12); }));
      return Math.max(M.slot, Math.ceil(lw + 18));
    }
    var s = 0; n.children.forEach(function (c) { s += width(c); });
    return Math.max(s, Math.ceil(textW(n.name, 12.5, true) + 18));
  }

  /* place(node, xLeft, y0) -> item. y0 = y of the bus that feeds this drop. */
  function place(n, xLeft, y0, items) {
    var wd = width(n), it = { id: n.id, node: n, x0: xLeft, w: wd, y0: y0, children: [], nameLines: wrap(n.name, 15) };
    items.push(it);
    if (!n.children.length) {
      it.kind = 'leaf'; it.cx = xLeft + wd / 2; it.H = M.leafH; return it;
    }
    it.kind = 'group';
    var tot = 0; n.children.forEach(function (c) { tot += width(c); });
    var x = xLeft + (wd - tot) / 2;
    n.children.forEach(function (c) { var ci = place(c, x, y0 + M.busRel, items); it.children.push(ci); x += ci.w; });
    var f = it.children[0], l = it.children[it.children.length - 1];
    it.cx = (f.cx + l.cx) / 2;
    it.busX1 = Math.min(f.cx, it.cx); it.busX2 = Math.max(l.cx, it.cx); it.busY = y0 + M.busRel;
    var mh = Math.max.apply(null, it.children.map(function (c) { return c.H; }));
    it.nameY = y0 + M.busRel + mh + 14;
    it.H = M.busRel + mh + M.groupName;
    return it;
  }

  function layout(tree) {
    var root = prune(tree);
    if (!root) return { empty: true, width: 0, height: 0, items: [], roots: [] };
    var fi = findIncomer(root), inc = fi.incomer, chain = fi.chain;
    var utility = chain.filter(function (c) { return c.type === 'utility'; })[0] || null;
    var xfmr = chain.filter(function (c) { return c.type === 'transformer'; })[0] || null;
    var items = [], roots = [];
    function placeAll(start) {
      items = []; roots = [];
      var x = start;
      inc.children.forEach(function (c) { var it = place(c, x, M.busY, items); roots.push(it); x += it.w; });
      return x;
    }
    var end = placeAll(M.pad);
    var cxI;
    if (roots.length) {
      cxI = (roots[0].cx + roots[roots.length - 1].cx) / 2;
      var minCx = (utility ? M.cxU + M.minGap : M.pad + 120);
      if (cxI < minCx) { var shift = minCx - cxI; end = placeAll(M.pad + shift); cxI = minCx; }
    } else cxI = (utility ? M.cxU + M.minGap : M.pad + 120);
    var busX1 = roots.length ? Math.min(roots[0].cx, cxI) : cxI, busX2 = roots.length ? Math.max(roots[roots.length - 1].cx, cxI) : cxI;
    var maxH = roots.length ? Math.max.apply(null, roots.map(function (r) { return r.H; })) : 0;
    return {
      empty: false, M: M, utility: utility, xfmr: xfmr, incomer: inc, cxU: M.cxU, cxI: cxI, busY: M.busY, busX1: busX1, busX2: busX2,
      items: items, roots: roots,
      width: Math.ceil(Math.max(end + M.pad, cxI + 200)), height: Math.ceil(M.busY + maxH + 18)
    };
  }

  /* ids of every metered node that is drawn (used by tests) */
  function drawnMeterIds(model) {
    var out = []; if (model.incomer && model.incomer.meter) out.push(model.incomer.id);
    model.items.forEach(function (it) { if (it.node.meter) out.push(it.id); });
    return out;
  }
  EMS.sld = { layout: layout, M: M, textW: textW, wrap: wrap, drawnMeterIds: drawnMeterIds };
})(window);
