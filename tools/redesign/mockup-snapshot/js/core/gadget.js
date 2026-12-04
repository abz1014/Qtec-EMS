/* EMS.gadget(el, opts) builds a card. EMS.grid(el, layout) builds the card grid.
   opts: {title, subtitleTz, subtitle, period, periods[], badge, trendId, render(body, period, info), toCsv(period), span}
   render(body, period, info): info = {maximized:boolean, gadget:api}; period is the EMS.periods.get() object (or null).
   toCsv(period) -> {headers:[...], rows:[[...]], filename?}  (also drives the table in the maximize overlay). */
(function (w) {
  'use strict';
  var EMS = w.EMS, h = EMS.h;

  var SHORT = { this_week_over_last: 'Week over Week', last_12m_over_prev: 'Last 12 Months' };
  EMS.gadget = function (el, o) {
    el.classList.add('gadget');
    if (o.span) { var sp = typeof o.span === 'number' ? { c: o.span, r: 1 } : o.span; el.style.gridColumn = 'span ' + (sp.c || 1); el.style.gridRow = 'span ' + (sp.r || 1); }
    var periods = o.periods || [], periodId = o.period || periods[0] || null, overlay = null, escFn = null;
    var titleEl = h('h2', { class: 'g-title', text: o.title });
    var badgeEl = o.badge ? h('span', { class: 'g-badge', text: o.badge }) : null;
    var sub = h('div', { class: 'g-sub' });
    var body = h('div', { class: 'g-body' });
    var sel = periods.length ? makeSelect() : null;
    var maxBtn = h('button', { class: 'g-ico', type: 'button', title: 'Maximize', 'aria-label': 'Maximize', html: EMS.icons.maximize, onclick: openMax });
    var menuBtn = h('button', { class: 'g-ico', type: 'button', title: 'Menu', 'aria-label': 'Gadget menu', html: EMS.icons.menu, onclick: function () {
      EMS.menu(menuBtn, [
        { label: 'Export CSV', onClick: exportCsv },
        { label: 'Open in Trends', onClick: function () { EMS.router.go('#/trends/' + (o.trendId || 'site-load')); } },
        { label: 'Edit', onClick: function () { EMS.toast('Edit gadget - mockup only'); } }
      ]);
    } });
    el.appendChild(h('div', { class: 'g-head' }, h('div', { class: 'g-titles' }, h('div', { class: 'g-titlerow' }, titleEl, badgeEl), sub), h('div', { class: 'g-tools' }, sel, maxBtn, menuBtn)));
    el.appendChild(body);

    function makeSelect(inOverlay) {
      var s = h('select', { class: 'g-select', 'aria-label': 'Period' });
      periods.forEach(function (id) { s.appendChild(h('option', { value: id, text: SHORT[id] || EMS.periods.label(id) })); });
      s.value = periodId; s.title = EMS.periods.label(periodId);
      s.addEventListener('change', function () { api.setPeriod(s.value); });
      return s;
    }
    function P() { return periodId ? EMS.periods.get(periodId) : null; }
    function subtitleFor(p) {
      if (typeof o.subtitle === 'function') return o.subtitle(p);
      if (typeof o.subtitle === 'string') return o.subtitle;
      if (!p) return '';
      var tz = o.subtitleTz === false ? '' : ' (' + (typeof o.subtitleTz === 'string' ? o.subtitleTz : EMS.config.tzLabel) + ')';
      return p.subtitle + tz;
    }
    function draw(target, info) {
      target.innerHTML = '';
      try { o.render(target, P(), info); } catch (e) { console.error(e); target.appendChild(h('div', { class: 'g-error', text: 'Gadget error: ' + e.message })); }
    }
    function refresh() {
      sub.textContent = subtitleFor(P());
      sub.style.display = sub.textContent ? '' : 'none';
      if (sel) sel.value = periodId;
      draw(body, { maximized: false, gadget: api });
      if (overlay) fillOverlay();
    }
    function csvData() { if (!o.toCsv) return null; var d = o.toCsv(P()); return d && d.headers ? d : null; }
    function exportCsv() {
      var d = csvData();
      if (!d) { EMS.toast('No tabular data for this gadget'); return; }
      EMS.downloadCsv((d.filename || o.title.replace(/[^a-z0-9]+/gi, '-').toLowerCase()) + '.csv', d.headers, d.rows);
    }
    function closeMax() {
      if (!overlay) return;
      overlay.remove(); overlay = null; document.removeEventListener('keydown', escFn, true); document.body.classList.remove('no-scroll');
      EMS.chart.gc();
    }
    function fillOverlay() {
      var p = P();
      overlay.querySelector('.m-sub').textContent = subtitleFor(p);
      var chartBox = overlay.querySelector('.m-chart'); draw(chartBox, { maximized: true, gadget: api });
      var tbl = overlay.querySelector('.m-table'); tbl.innerHTML = '';
      var d = csvData();
      if (d) {
        var t = h('table', { class: 'm-tbl' });
        t.appendChild(h('thead', null, h('tr', null, d.headers.map(function (x) { return h('th', { text: x }); }))));
        var tb = h('tbody'); d.rows.forEach(function (r) { tb.appendChild(h('tr', null, r.map(function (c) { return h('td', { text: typeof c === 'number' ? EMS.fmt.num(c, Math.abs(c) < 100 && c % 1 ? 1 : 0) : (c == null ? '-' : c) }); }))); });
        t.appendChild(tb); tbl.appendChild(t);
      } else tbl.appendChild(h('div', { class: 'm-nodata', text: 'No tabular data for this gadget.' }));
    }
    function openMax() {
      if (overlay) return;
      var msel = periods.length ? makeSelect() : null;
      overlay = h('div', { class: 'g-overlay', role: 'dialog', 'aria-modal': 'true', 'aria-label': o.title + ' (maximized)' },
        h('div', { class: 'g-modal' },
          h('div', { class: 'm-head' }, h('div', null, h('h2', { class: 'g-title', text: o.title }), h('div', { class: 'g-sub m-sub' })),
            h('div', { class: 'g-tools' }, badgeEl ? h('span', { class: 'g-badge', text: o.badge }) : null, msel,
              h('button', { class: 'btn-ghost', type: 'button', text: 'Download CSV', onclick: exportCsv }),
              h('button', { class: 'g-ico', type: 'button', title: 'Close (Esc)', 'aria-label': 'Close', html: EMS.icons.close, onclick: closeMax }))),
          h('div', { class: 'm-chart g-body' }), h('div', { class: 'm-table' })));
      overlay.addEventListener('mousedown', function (e) { if (e.target === overlay) closeMax(); });
      document.body.appendChild(overlay); document.body.classList.add('no-scroll');
      escFn = function (e) { if (e.key === 'Escape') { e.stopPropagation(); closeMax(); } };
      document.addEventListener('keydown', escFn, true);
      fillOverlay();
    }
    var api = {
      el: el, body: body, refresh: refresh, getPeriod: P,
      setPeriod: function (id) { periodId = id; refresh(); },
      setBadge: function (t) { if (badgeEl) badgeEl.textContent = t; }
    };
    refresh();
    return api;
  };

  /* EMS.grid(el, {cols, rows, gap, cells:[{c,r,w,h}]}) -> array of cell elements (put gadgets in them).
     Rows share the available height equally (min 250px); content scrolls if the window is shorter. */
  EMS.grid = function (el, layout) {
    var g = h('div', { class: 'ems-grid' });
    g.style.gridTemplateColumns = 'repeat(' + (layout.cols || 3) + ', minmax(0, 1fr))';
    g.style.gridTemplateRows = 'repeat(' + (layout.rows || 1) + ', minmax(' + (layout.minRow || 250) + 'px, 1fr))';
    if (layout.gap != null) g.style.gap = layout.gap + 'px';
    el.appendChild(g);
    return (layout.cells || []).map(function (c) {
      var cell = h('div', { class: 'ems-cell' });
      if (c.c) cell.style.gridColumnStart = c.c; if (c.r) cell.style.gridRowStart = c.r;
      cell.style.gridColumnEnd = 'span ' + (c.w || 1); cell.style.gridRowEnd = 'span ' + (c.h || 1);
      g.appendChild(cell); return cell;
    });
  };
})(window);
