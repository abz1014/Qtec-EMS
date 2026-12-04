/* Setup: Hierarchy, Site settings (incl. tariff TOU), Alarm rules, Users. Read-only mockup. */
(function () {
  'use strict';
  var EMS = window.EMS, h = EMS.h, F = EMS.fmt, D = EMS.data;
  function mock() { EMS.toast('Editing is not available in this mockup'); }
  function editBtn(txt) { return h('button', { class: 'btn-ghost', type: 'button', text: txt || 'Edit', onclick: mock }); }
  function table(headers, rows) {
    var t = h('table', { class: 'rep-tbl' });
    t.appendChild(h('thead', null, h('tr', null, headers.map(function (x) { return h('th', { text: x }); }))));
    t.appendChild(h('tbody', null, rows.map(function (r) { return h('tr', null, r.map(function (c) { return h('td', null, c); })); })));
    return h('div', { class: 'rep-tblwrap' }, t);
  }
  function pill(text, cls) { return h('span', { class: 'rep-tag ' + (cls || ''), text: text }); }

  function render(el) {
    el.classList.add('rep-view');
    var page = h('div', { class: 'rep-page' }); el.appendChild(page);
    var grid = h('div', { class: 'set-grid' }); page.appendChild(grid);
    function card(title, sub, fn, extra) {
      var c = h('div', { class: 'rep-card' + (extra ? ' ' + extra : '') }); grid.appendChild(c);
      EMS.gadget(c, { title: title, subtitleTz: false, subtitle: sub, render: fn });
    }

    card('Hierarchy', 'Site tree. Retired meters are flagged and never counted.', function (body) {
      var tree = h('div', { class: 'rep-tree set-tree' });
      (function walk(n, d) {
        var row = h('div', { class: 'rep-node' + (n.retired ? ' retired' : ''), style: { paddingLeft: (6 + d * 18) + 'px' } },
          h('span', { class: 'set-type', text: n.type }), h('span', { class: 'rep-nname', text: n.name }));
        if (n.retired) row.appendChild(pill('retired'));
        else if (n.isTotal) row.appendChild(pill('site total', 'ok'));
        else if (n.meter && n.online === false) row.appendChild(pill('offline', 'warn'));
        row.appendChild(h('button', { class: 'btn-ghost set-mini', type: 'button', text: 'Edit', onclick: mock }));
        tree.appendChild(row);
        n.children.forEach(function (c) { walk(c, d + 1); });
      })(D.hierarchy, 0);
      body.appendChild(tree);
    }, 'set-tall');

    card('Site settings', 'Contract, emissions and tariff', function (body) {
      var T = D.tariff, box = h('div', { class: 'set-pad' });
      var kv = h('dl', { class: 'rep-params set-kv' });
      [['Site name', EMS.config.siteName], ['Time zone', EMS.config.tzLabel], ['Contract MDI', F.num(D.contractMdiKw, 0) + ' kW'], ['Emission factor', EMS.config.co2Factor + ' kg/kWh (example)'], ['Currency', T.currency]].forEach(function (p) {
        kv.appendChild(h('div', null, h('dt', { text: p[0] }), h('dd', { text: p[1] })));
      });
      box.appendChild(kv);
      box.appendChild(h('div', { class: 'set-tarhead' }, h('h3', { class: 'rep-h3', text: 'Tariff (time of use)' }), h('span', { class: 'set-new', text: 'New' })));
      box.appendChild(table(['Component', 'Window', 'Rate'], [
        ['Off-peak energy', 'All other hours', T.offpeakRate + ' ' + T.currency + '/kWh'],
        ['Peak energy', F.pad(T.peakHours[0]) + ':00 - ' + F.pad(T.peakHours[1]) + ':00', T.peakRate + ' ' + T.currency + '/kWh'],
        ['MDI charge', 'Monthly peak kW', F.num(T.mdiRatePerKw, 0) + ' ' + T.currency + '/kW'],
        ['Fixed charge', 'Per month', F.num(T.fixedPerMonth, 0) + ' ' + T.currency]]));
      box.appendChild(h('div', { class: 'set-actions' }, editBtn('Edit settings')));
      body.appendChild(box);
    });

    card('Alarm rules', 'Thresholds that raise alarms', function (body) {
      var P = { H: pill('High', 'bad'), M: pill('Medium', 'warn'), L: pill('Low') };
      body.appendChild(table(['Rule', 'Condition', 'Priority', 'Enabled'], [
        ['Voltage L-N', 'Outside ' + (100 - EMS.config.limits.vTolPct) + ' % to ' + (100 + EMS.config.limits.vTolPct) + ' % of nominal', P.H, 'Yes'],
        ['Frequency', 'Outside ' + (EMS.config.limits.hzNom - EMS.config.limits.hzTol) + ' to ' + (EMS.config.limits.hzNom + EMS.config.limits.hzTol) + ' Hz', P.M, 'Yes'],
        ['Power factor', 'Below ' + EMS.config.limits.pf + ' for 15 min', P.L, 'Yes'],
        ['Demand / MDI', 'Above ' + 100 * EMS.config.limits.mdiCrit + ' % of ' + F.num(D.contractMdiKw, 0) + ' kW (' + F.num(EMS.config.limits.mdiCrit * D.contractMdiKw, 0) + ' kW)', P.H, 'Yes'],
        ['Communication loss', 'No reply for ' + EMS.config.limits.commLossMin + ' min', P.H, 'Yes']]));
      body.appendChild(h('div', { class: 'set-actions' }, editBtn('Edit rules')));
    });

    card('Users', 'Example accounts', function (body) {
      body.appendChild(table(['Name', 'Role', 'Email', 'Status'], [
        ['Ayesha Khan', 'Administrator', 'ayesha@example.com', pill('Active', 'ok')],
        ['Bilal Ahmed', 'Engineer', 'bilal@example.com', pill('Active', 'ok')],
        ['Sara Malik', 'Viewer', 'sara@example.com', pill('Active', 'ok')],
        ['Demo Operator', 'Operator', 'operator@example.com', pill('Active', 'ok')]]));
      body.appendChild(h('div', { class: 'set-actions' }, editBtn('Add user')));
    });
  }
  EMS.registerView('setup', 'index', render);
})();
