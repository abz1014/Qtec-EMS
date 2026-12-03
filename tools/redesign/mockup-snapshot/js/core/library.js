/* registry (libraries + views) and the left library panel */
(function (w) {
  'use strict';
  var EMS = w.EMS, h = EMS.h, I = EMS.icons;
  var libs = {}, views = {};
  var TITLES = { dashboards: 'Dashboard Library', diagrams: 'Diagram Library', trends: 'Trend Library', alarms: 'Alarm Library', reports: 'Report Library', 'saved-reports': 'Saved Reports', 'whats-new': "What's New" };
  var FLAT = { dashboards: false, diagrams: true, trends: true, alarms: true, reports: true, 'saved-reports': true, 'whats-new': true };

  /* EMS.registerLibrary(tab, folders[, {title, flat}]) folders: [{id,name,items:[{id,name,badge?,noNumber?}]}]
     flat libraries (everything but dashboards) have ONE folder whose items are listed directly. */
  EMS.registerLibrary = function (tab, folders, opts) {
    opts = opts || {};
    libs[tab] = { tab: tab, folders: folders, title: opts.title || TITLES[tab] || tab, flat: opts.flat != null ? opts.flat : !!FLAT[tab] };
  };
  /* EMS.registerView(tab, id, render(el, ctx)); dashboards id = '<folder>/<item>'; id '*' = fallback for every id of the tab */
  EMS.registerView = function (tab, id, render) { (views[tab] = views[tab] || {})[id] = render; };
  EMS.getView = function (tab, id) { var v = views[tab] || {}; return v[id] || v['*'] || null; };
  EMS.getLibrary = function (tab) { return libs[tab] || null; };
  EMS.libraryItem = function (tab, folderId, itemId) {
    var l = libs[tab]; if (!l) return null;
    for (var i = 0; i < l.folders.length; i++) {
      var f = l.folders[i];
      if (!l.flat && f.id !== folderId) continue;
      for (var j = 0; j < f.items.length; j++) if (f.items[j].id === (l.flat ? folderId : itemId) || f.items[j].id === itemId) return { id: f.items[j].id, name: f.items[j].name, folderId: f.id, folderName: f.name, badge: f.items[j].badge };
    }
    return null;
  };
  function it(id, name, badge, noNumber) { return { id: id, name: name, badge: badge, noNumber: noNumber }; }
  /* default content so the panel is complete from the start; later workers may re-register to refine */
  EMS.registerLibrary('dashboards', [
    { id: 'plant-energy', name: '1 - Plant Energy', items: [it('summary', 'Plant Summary'), it('annual', 'Energy - Annual'), it('last30', 'Energy - Last 30 Days'), it('cost', 'Energy - Cost Comparison'), it('ranking', 'Plant - Consumption Ranking'), it('heatmaps', 'Plant - Heat Maps'), it('sankey', 'Plant - Sankey Diagram'), it('status', 'Plant - Status Table')] },
    { id: 'operations', name: '2 - Operations', items: [it('live', 'Live Load & Demand'), it('pq', 'Power Quality Overview'), it('balance', 'Energy Balance & Losses'), it('health', 'Data Health & Events')] },
    { id: 'my', name: '3 - My Dashboards', items: [it('copy-summary', 'Copy of Plant Summary')] }
  ]);
  EMS.registerLibrary('diagrams', [{ id: 'all', name: 'Diagrams', items: [it('one-line', 'One-line Diagram'), it('comms', 'Communications'), it('meter-list', 'Meter List')] }]);
  EMS.registerLibrary('trends', [{ id: 'all', name: 'Trends', items: [it('site-load', 'Site Load'), it('site-voltage', 'Site Voltages L-N'), it('current-phase', 'Current per Phase'), it('pf-reactive', 'PF & Reactive'), it('demand-mdi', 'Demand vs MDI'), it('energy-meter', 'Energy by Meter'), it('new', '+ New trend', null, true)] }]);
  EMS.registerLibrary('alarms', [{ id: 'all', name: 'Alarms', items: [it('active', 'Active'), it('unacked', 'Unacknowledged'), it('history', 'History'), it('priority', 'By Priority'), it('events', 'System Events')] }]);
  EMS.registerLibrary('reports', [{ id: 'all', name: 'Reports', items: [it('energy-usage', 'Energy Usage'), it('demand-mdi', 'Demand / MDI', 'Preview'), it('power-factor', 'Power Factor', 'Preview'), it('data-health', 'Data Health', 'Preview'), it('alarm-summary', 'Alarm Summary', 'Preview'), it('co2', 'CO2', 'Preview')] }]);
  EMS.registerLibrary('saved-reports', [{ id: 'all', name: 'Saved Reports', items: [it('run-001', 'Energy Usage - 01 Dec 2026'), it('run-002', 'Energy Usage - November 2026'), it('run-003', 'Demand / MDI - November 2026', 'Preview'), it('run-004', 'Alarm Summary - Week 48', 'Preview')] }]);
  EMS.registerLibrary('whats-new', [{ id: 'all', name: "What's New", items: [it('r-0-3', 'Release 0.3 - Dashboards'), it('r-0-2', 'Release 0.2 - Alarms & trends'), it('r-0-1', 'Release 0.1 - Data collection')] }]);

  /* ---------- panel ---------- */
  var S = { tab: null, level: 'items', folderId: null, q: '', activeId: null }, aside, route = null;
  function hrefFor(tab, folder, item) { return libs[tab].flat ? '#/' + tab + '/' + item.id : '#/' + tab + '/' + folder.id + '/' + item.id; }
  function collapsed() { return document.body.classList.contains('lib-collapsed'); }
  function setCollapsed(c) {
    document.body.classList.toggle('lib-collapsed', c);
    try { localStorage.setItem('ems.lib.collapsed', c ? '1' : '0'); } catch (e) { /* ignore */ }
    setTimeout(EMS.chart.resizeAll, 260); setTimeout(EMS.chart.resizeAll, 400);
  }
  function mount(el) {
    aside = el;
    try { if (localStorage.getItem('ems.lib.collapsed') === '1') document.body.classList.add('lib-collapsed'); } catch (e) { /* ignore */ }
    render();
  }
  function onRoute(r) {
    route = r; var l = libs[r.tab];
    document.body.classList.toggle('no-lib', !l);
    if (S.tab !== r.tab) { S.q = ''; }
    S.tab = r.tab; if (l && !l.flat) { S.folderId = r.folder; S.level = 'items'; }
    S.activeId = r.id; render();
  }
  function rowMenu(btn, item) {
    EMS.menu(btn, ['Rename', 'Duplicate', 'Delete'].map(function (a) { return { label: a, danger: a === 'Delete', onClick: function () { EMS.toast(a + ' "' + item.name + '" - mockup only'); } }; }));
  }
  function itemRow(folder, item, idx, showFolder) {
    var l = libs[S.tab], href = hrefFor(S.tab, folder, item);
    var active = route && (l.flat ? route.item === item.id : (route.folder === folder.id && route.item === item.id));
    var label = (item.noNumber ? '' : (idx + 1) + ' - ') + item.name;
    var row = h('div', { class: 'lib-row' + (active ? ' active' : ''), role: 'link', tabindex: '0', 'aria-current': active ? 'page' : null, onclick: function () { EMS.router.go(href); }, onkeydown: function (e) { if (e.key === 'Enter') EMS.router.go(href); } },
      h('span', { class: 'lib-ico', html: item.noNumber ? I.plus : I.grid }),
      h('span', { class: 'lib-name', title: label, text: label }),
      item.badge ? h('span', { class: 'lib-badge', text: item.badge }) : null,
      showFolder ? h('span', { class: 'lib-folder', text: folder.name }) : null,
      h('button', { class: 'lib-kebab', type: 'button', title: 'More', 'aria-label': 'More actions for ' + item.name, html: I.kebab, onclick: function (e) { e.stopPropagation(); rowMenu(e.currentTarget, item); } }));
    return row;
  }
  function render() {
    if (!aside) return;
    aside.innerHTML = '';
    var l = libs[S.tab];
    if (!l) return;
    var rail = h('div', { class: 'lib-rail' }, h('button', { class: 'lib-iconbtn', type: 'button', title: 'Expand panel', 'aria-label': 'Expand library panel', html: I.expand, onclick: function () { setCollapsed(false); } }), h('div', { class: 'lib-rail-title', text: l.title }));
    var head = h('div', { class: 'lib-head' }, h('span', { class: 'lib-title', text: l.title }),
      h('span', { class: 'lib-head-btns' }, h('button', { class: 'lib-iconbtn', type: 'button', title: 'Library options', 'aria-label': 'Library options', html: I.menu, onclick: function (e) { EMS.menu(e.currentTarget, [{ label: 'New dashboard', onClick: function () { EMS.toast('New item - mockup only'); } }, { label: 'Import', onClick: function () { EMS.toast('Import - mockup only'); } }]); } }),
        h('button', { class: 'lib-iconbtn', type: 'button', title: 'Collapse panel', 'aria-label': 'Collapse library panel', html: I.collapse, onclick: function () { setCollapsed(true); } })));
    var search = h('label', { class: 'lib-search' }, h('span', { html: I.search }),
      h('input', { type: 'search', placeholder: 'Search ' + l.title + '...', 'aria-label': 'Search ' + l.title, value: S.q, oninput: function (e) { S.q = e.target.value; var pos = e.target.selectionStart; renderList(); }, id: 'lib-q' }));
    var list = h('div', { class: 'lib-list', id: 'lib-list' });
    var foot = h('div', { class: 'lib-foot' }, h('div', { class: 'lib-note', text: 'Names are examples; meters are assigned by the user.' }),
      h('div', { class: 'lib-foot-btns' }, h('button', { type: 'button', title: 'New', 'aria-label': 'New item', html: I.plus, onclick: function () { EMS.toast('New item - mockup only'); } }),
        h('button', { type: 'button', title: 'New folder', 'aria-label': 'New folder', html: I.folderPlus, onclick: function () { EMS.toast('New folder - mockup only'); } }),
        h('button', { type: 'button', title: 'Home', 'aria-label': 'Home', html: I.home, onclick: function () { EMS.router.go(EMS.router.DEFAULTS.dashboards); } })));
    aside.appendChild(rail); aside.appendChild(h('div', { class: 'lib-main' }, head, search, h('div', { class: 'lib-back-slot', id: 'lib-back' }), list, foot));
    renderList();
  }
  function renderList() {
    var l = libs[S.tab], list = document.getElementById('lib-list'), back = document.getElementById('lib-back');
    if (!list) return;
    list.innerHTML = ''; back.innerHTML = '';
    var q = S.q.trim().toLowerCase();
    if (q) { /* live filter across all items */
      var n = 0;
      l.folders.forEach(function (f) { f.items.forEach(function (item, i) { if (item.name.toLowerCase().indexOf(q) >= 0) { list.appendChild(itemRow(f, item, i, !l.flat)); n++; } }); });
      if (!n) list.appendChild(h('div', { class: 'lib-empty', text: 'No matches' }));
      return;
    }
    if (l.flat) { l.folders[0].items.forEach(function (item, i) { list.appendChild(itemRow(l.folders[0], item, i)); }); return; }
    if (S.level === 'folders') {
      l.folders.forEach(function (f) {
        list.appendChild(h('div', { class: 'lib-row folder', role: 'button', tabindex: '0', onclick: function () { S.folderId = f.id; S.level = 'items'; renderList(); }, onkeydown: function (e) { if (e.key === 'Enter') { S.folderId = f.id; S.level = 'items'; renderList(); } } },
          h('span', { class: 'lib-ico', html: I.folder }), h('span', { class: 'lib-name', text: f.name }), h('span', { class: 'lib-chev', html: I.chevron })));
      });
      return;
    }
    var folder = l.folders.filter(function (f) { return f.id === S.folderId; })[0] || l.folders[0];
    back.appendChild(h('div', { class: 'lib-back' }, h('button', { type: 'button', class: 'lib-backbtn', onclick: function () { S.level = 'folders'; renderList(); } }, h('span', { html: I.back }), 'Back'), h('span', { class: 'lib-backname', text: folder.name })));
    folder.items.forEach(function (item, i) { list.appendChild(itemRow(folder, item, i)); });
  }
  EMS.library = { mount: mount, onRoute: onRoute, setCollapsed: setCollapsed, isCollapsed: collapsed };
})(window);
