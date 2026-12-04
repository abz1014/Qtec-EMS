/* Q-Tech EMS mockup - util: namespace, formatting, DOM helper, icons, toast, menu, csv, event bus */
(function (w) {
  'use strict';
  var EMS = (w.EMS = w.EMS || {});
  EMS.config = { siteName: 'Demo Plant (example)', tzLabel: 'Pakistan Time', tzShort: 'PKT', currency: 'PKR', co2Factor: 0.4,
    limits: { vUnbPct: 2, iUnbPct: 10, pf: 0.9, hzNom: 50, hzTol: 0.5, vTolPct: 10, mdiWarn: 0.85, mdiCrit: 0.9, dqOk: 99, dqWarn: 95, commLossMin: 5 } };

  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  function pad(n) { return n < 10 ? '0' + n : '' + n; }
  EMS.fmt = {
    pad: pad, MON: MON, DOW: DOW,
    num: function (n, dp) {
      if (n == null || isNaN(n)) return '-';
      dp = dp == null ? 0 : dp;
      return Number(n).toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });
    },
    pkr: function (n) { return 'PKR ' + EMS.fmt.num(n, 0); },
    /* all times are Pakistan wall-clock stored as UTC ms */
    date: function (ms) { var d = new Date(ms); return pad(d.getUTCDate()) + ' ' + MON[d.getUTCMonth()] + ' ' + d.getUTCFullYear(); },
    dateShort: function (ms) { var d = new Date(ms); return pad(d.getUTCDate()) + ' ' + MON[d.getUTCMonth()]; },
    time: function (ms) { var d = new Date(ms); return pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()); },
    timeSec: function (ms) { var d = new Date(ms); return pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()) + ':' + pad(d.getUTCSeconds()); },
    dateTime: function (ms) { return EMS.fmt.date(ms) + ' ' + EMS.fmt.time(ms); },
    dow: function (ms) { return DOW[new Date(ms).getUTCDay()]; },
    mon: function (ms) { return MON[new Date(ms).getUTCMonth()]; }
  };

  /* tiny DOM builder: EMS.h('div', {class:'x', onclick:fn, html:'..', text:'..', style:{..}}, child, 'text', ...) */
  EMS.h = function (tag, attrs) {
    var e = document.createElement(tag);
    if (attrs) {
      for (var k in attrs) {
        var v = attrs[k];
        if (v == null || v === false) continue;
        if (k === 'class') e.className = v;
        else if (k === 'html') e.innerHTML = v;
        else if (k === 'text') e.textContent = v;
        else if (k === 'style' && typeof v === 'object') { for (var s in v) e.style[s] = v[s]; }
        else if (k.slice(0, 2) === 'on' && typeof v === 'function') e.addEventListener(k.slice(2), v);
        else e.setAttribute(k, v === true ? '' : v);
      }
    }
    for (var i = 2; i < arguments.length; i++) {
      var c = arguments[i];
      if (c == null || c === false) continue;
      if (Array.isArray(c)) c.forEach(function (x) { if (x != null) e.appendChild(typeof x === 'string' ? document.createTextNode(x) : x); });
      else e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    }
    return e;
  };
  EMS.esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };

  /* event bus */
  var bus = {};
  EMS.on = function (evt, cb) { (bus[evt] = bus[evt] || []).push(cb); return function () { bus[evt] = (bus[evt] || []).filter(function (f) { return f !== cb; }); }; };
  EMS.emit = function (evt, p) { (bus[evt] || []).slice().forEach(function (f) { try { f(p); } catch (e) { console.error(e); } }); };

  /* icons (24x24 stroke icons) */
  function ic(p, extra) { return '<svg class="ico" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + p + (extra || '') + '</svg>'; }
  EMS.icons = {
    menu: ic('<path d="M4 6h16M4 12h16M4 18h16"/>'),
    collapse: ic('<path d="M4 5v14"/><path d="M20 12H9"/><path d="m13 8-4 4 4 4"/>'),
    expand: ic('<path d="M20 5v14"/><path d="M4 12h11"/><path d="m11 8 4 4-4 4"/>'),
    search: ic('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>'),
    kebab: '<svg class="ico" viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/></svg>',
    grid: ic('<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>'),
    list: ic('<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1"/><circle cx="4.5" cy="12" r="1"/><circle cx="4.5" cy="18" r="1"/>'),
    folder: ic('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>'),
    plus: ic('<path d="M12 5v14M5 12h14"/>'),
    folderPlus: ic('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M12 10v6M9 13h6"/>'),
    home: ic('<path d="m3 11 9-8 9 8"/><path d="M5 10v10h14V10"/>'),
    maximize: ic('<rect x="3" y="4" width="18" height="16" rx="1.5"/><path d="M3 9h18"/>'),
    close: ic('<path d="M6 6l12 12M18 6 6 18"/>'),
    back: ic('<path d="m15 6-6 6 6 6"/>'),
    chevron: ic('<path d="m9 6 6 6-6 6"/>'),
    gear: ic('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>'),
    user: ic('<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>'),
    download: ic('<path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/>'),
    heart: ic('<path d="M3 12h4l2-6 4 12 2-6h6"/>'),
    check: ic('<path d="m5 12 5 5 9-10"/>')
  };

  /* toast */
  EMS.toast = function (msg) {
    var box = document.getElementById('toasts');
    if (!box) { box = EMS.h('div', { id: 'toasts', 'aria-live': 'polite' }); document.body.appendChild(box); }
    var t = EMS.h('div', { class: 'toast', text: msg });
    box.appendChild(t);
    setTimeout(function () { t.classList.add('out'); setTimeout(function () { t.remove(); }, 300); }, 2200);
  };

  /* popup menu anchored to an element. items: [{label, onClick, danger}] */
  var openMenu = null;
  EMS.closeMenu = function () { if (openMenu) { openMenu.remove(); openMenu = null; } };
  EMS.menu = function (anchor, items, opts) {
    EMS.closeMenu();
    var m = EMS.h('div', { class: 'ctxmenu', role: 'menu' });
    items.forEach(function (it) {
      if (it.sep) { m.appendChild(EMS.h('div', { class: 'sep' })); return; }
      m.appendChild(EMS.h('button', { type: 'button', role: 'menuitem', class: it.danger ? 'danger' : '', text: it.label, onclick: function (e) { e.stopPropagation(); EMS.closeMenu(); if (it.onClick) it.onClick(); } }));
    });
    document.body.appendChild(m);
    var r = anchor.getBoundingClientRect();
    var mw = m.offsetWidth, mh = m.offsetHeight;
    var left = (opts && opts.alignLeft) ? r.left : r.right - mw;
    left = Math.max(6, Math.min(left, innerWidth - mw - 6));
    var top = r.bottom + 4; if (top + mh > innerHeight - 6) top = Math.max(6, r.top - mh - 4);
    m.style.left = left + 'px'; m.style.top = top + 'px';
    openMenu = m;
    setTimeout(function () {
      var off = function (e) { if (!m.contains(e.target)) { EMS.closeMenu(); document.removeEventListener('mousedown', off, true); } };
      document.addEventListener('mousedown', off, true);
    }, 0);
    return m;
  };
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') EMS.closeMenu(); });

  /* CSV */
  EMS.csv = function (headers, rows) {
    function q(v) { v = v == null ? '' : String(v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }
    return [headers].concat(rows).map(function (r) { return r.map(q).join(','); }).join('\r\n');
  };
  EMS.downloadText = function (name, text, mime) {
    var blob = new Blob([text], { type: mime || 'text/csv;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  };
  EMS.downloadCsv = function (name, headers, rows) { EMS.downloadText(name, EMS.csv(headers, rows)); };

  /* "Coming in next step" placeholder card used by stubs. title optional (defaults to library item name) */
  EMS.placeholder = function (el, ctx, title) {
    var t = title || (ctx && ctx.item && ctx.item.name) || 'This view';
    var host = EMS.h('div', { class: 'ph-wrap' });
    el.appendChild(host);
    EMS.gadget(host, { title: t, render: function (body) { body.innerHTML = '<div class="placeholder"><div class="ph-title">Coming in next step</div><div class="ph-sub">' + EMS.esc(t) + ' is registered and routable; its content is built by a later worker.</div></div>'; } });
  };
})(window);
