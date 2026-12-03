/* What's New: release notes, quick links, what each tab does. */
(function () {
  'use strict';
  var EMS = window.EMS, h = EMS.h;

  var RELEASES = [
    { id: 'r-0-3', ver: 'v0.3', name: 'Dashboards and navigation redesign', date: '03 Dec 2026', tag: 'Mockup', items: [
      'New top navigation: What\'s New, Dashboards, Diagrams, Trends, Alarms, Reports and Saved Reports, with live alarm counters and meter health.',
      'Dashboard Library with folders, search and pinned "My" dashboards; gadgets share one card style with period selector, maximise and CSV export.',
      'One-line diagram, communications diagram and meter list with a device page per meter.',
      'Setup page (gear icon): hierarchy, site settings, tariff time-of-use rates, alarm rules and users.',
      'Reports now take a meter tree selection, period and rollup, and print cleanly with the Q-Tech header.'] },
    { id: 'r-0-2', ver: 'v0.2', name: 'Alarms and trends', date: '12 Nov 2026', tag: 'Released', items: [
      'Alarm lists: active, unacknowledged, history, by priority and system events, with acknowledge.',
      'Trend library: site load, voltages, current per phase, PF and reactive, demand versus MDI, energy by meter.',
      'Alarm rules for voltage, frequency, power factor, demand and communication loss.'] },
    { id: 'r-0-1', ver: 'v0.1', name: 'Data collection', date: '15 Oct 2026', tag: 'Released', items: [
      'Collector service polls meters over Modbus and stores 25 months of hourly history.',
      'Meter templates: assign any meter to a system; the EMS is meter-agnostic.',
      'First energy, demand and power factor calculations for the site total meter.'] }
  ];
  var TABS = [
    ['Dashboards', '#/dashboards/plant-energy/summary', 'Gadget dashboards: plant summary, energy, cost, ranking, heat maps, Sankey, live operations and power quality.'],
    ['Diagrams', '#/diagrams/one-line', 'One-line diagram, communications topology, meter list and per-meter device pages.'],
    ['Trends', '#/trends/site-load', 'Time-series charts for load, voltage, current, power factor, demand and energy; build your own.'],
    ['Alarms', '#/alarms/active', 'Active, unacknowledged and historical alarms plus system events, with acknowledge.'],
    ['Reports', '#/reports/energy-usage', 'Generate printable reports for energy, demand, power factor, data health, alarms and CO2.'],
    ['Saved Reports', '#/saved-reports', 'Previously saved report runs; open one to preview, print or export.'],
    ['Setup', '#/setup', 'Hierarchy, site settings, tariff, alarm rules and users (gear icon, top right).']
  ];

  function relCard(r, focus) {
    return h('article', { class: 'wn-rel' + (focus ? ' focus' : '') },
      h('div', { class: 'wn-relhead' }, h('span', { class: 'wn-ver', text: r.ver }), h('h3', { class: 'wn-name', text: r.name }), h('span', { class: 'g-badge' + (r.tag === 'Released' ? ' wn-ok' : ''), text: r.tag }), h('span', { class: 'wn-date', text: r.date })),
      h('ul', { class: 'wn-list' }, r.items.map(function (t) { return h('li', { text: t }); })));
  }

  function render(el, ctx) {
    el.classList.add('rep-view');
    var page = h('div', { class: 'rep-page' }); el.appendChild(page);
    var id = ctx.route.id, one = RELEASES.filter(function (r) { return r.id === id; })[0];
    var grid = h('div', { class: 'wn-grid' }); page.appendChild(grid);
    var left = h('div', { class: 'wn-col' }), right = h('div', { class: 'wn-col' }); grid.appendChild(left); grid.appendChild(right);

    var c1 = h('div', { class: 'rep-card' }); left.appendChild(c1);
    EMS.gadget(c1, { title: one ? one.ver + ' release notes' : 'Release notes', subtitleTz: false, subtitle: one ? 'Selected release' : 'Latest first',
      render: function (body) {
        var box = h('div', { class: 'wn-scroll' });
        (one ? [one] : RELEASES).forEach(function (r, i) { box.appendChild(relCard(r, !one && i === 0)); });
        if (one) box.appendChild(h('a', { class: 'wn-all', href: '#/whats-new', text: 'All releases' }));
        body.appendChild(box);
      } });

    var c2 = h('div', { class: 'rep-card' }); right.appendChild(c2);
    EMS.gadget(c2, { title: 'Quick links', subtitleTz: false, subtitle: 'Jump straight to a tab',
      render: function (body) {
        body.appendChild(h('div', { class: 'wn-links' }, TABS.map(function (t) { return h('a', { class: 'wn-link', href: t[1], text: t[0] }); })));
      } });
    var c3 = h('div', { class: 'rep-card' }); right.appendChild(c3);
    EMS.gadget(c3, { title: 'What each tab does', subtitleTz: false,
      render: function (body) {
        var dl = h('dl', { class: 'wn-tabs' });
        TABS.forEach(function (t) { dl.appendChild(h('div', null, h('dt', null, h('a', { href: t[1], text: t[0] })), h('dd', { text: t[2] }))); });
        body.appendChild(h('div', { class: 'wn-scroll' }, dl));
      } });
  }
  ['index', '*'].forEach(function (id) { EMS.registerView('whats-new', id, render); });
})();
