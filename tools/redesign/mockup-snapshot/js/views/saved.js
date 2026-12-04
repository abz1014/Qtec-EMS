/* Saved Reports: run list table (index) and report preview (run-xxx). Runs come from EMS.reportKit (reports.js). */
(function () {
  'use strict';
  var EMS = window.EMS, h = EMS.h, F = EMS.fmt;

  function render(el, ctx) {
    var K = EMS.reportKit, runs = K.runs, id = ctx.route.id;
    el.classList.add('rep-view');
    var page = h('div', { class: 'rep-page' }); el.appendChild(page);
    var run = id !== 'index' ? runs.filter(function (r) { return r.id === id; })[0] : null;

    if (run) {
      var host = h('div', { class: 'rep-gen' }); page.appendChild(host);
      host.appendChild(h('div', { class: 'rep-savedinfo rep-noprint' }, h('b', { text: run.name }), h('span', { text: 'Saved by ' + run.by + ' on ' + F.dateTime(run.at) + ' (' + EMS.config.tzLabel + ')' })));
      K.renderReport(host, run, { back: function () { EMS.router.go('#/saved-reports'); }, backLabel: 'Back to saved reports' });
      return;
    }
    if (id !== 'index') { page.appendChild(h('div', { class: 'rep-empty', text: 'Saved report not found.' })); return; }

    var cell = h('div', { class: 'rep-card rep-card-wide' }); page.appendChild(cell);
    EMS.gadget(cell, {
      title: 'Saved Reports', subtitleTz: false, subtitle: 'Report runs saved from the Reports tab. Select a row to preview it.',
      render: function (body) {
        var t = h('table', { class: 'rep-tbl rep-list' });
        t.appendChild(h('thead', null, h('tr', null, ['Name', 'Template', 'Period', 'Created by', 'Created at (' + EMS.config.tzShort + ')'].map(function (x) { return h('th', { text: x }); }))));
        var tb = h('tbody');
        runs.forEach(function (r) {
          var T = K.TPL[r.tpl];
          var tr = h('tr', { tabindex: '0', class: 'rep-click', onclick: go, onkeydown: function (e) { if (e.key === 'Enter') go(); } },
            h('td', null, h('b', { text: r.name })), h('td', null, T.title, T.preview ? h('span', { class: 'g-badge rep-gb', text: 'Preview' }) : null),
            h('td', { text: K.rangeText(r.from, r.to) }), h('td', { text: r.by }), h('td', { text: F.dateTime(r.at) }));
          function go() { EMS.router.go('#/saved-reports/' + r.id); }
          tb.appendChild(tr);
        });
        t.appendChild(tb);
        body.appendChild(h('div', { class: 'rep-tblwrap rep-listwrap' }, t));
      }
    });
  }
  ['index', '*'].forEach(function (id) { EMS.registerView('saved-reports', id, render); });
})();
