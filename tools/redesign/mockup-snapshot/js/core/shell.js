/* shell: top bar, tabs, status chips, clock, route -> view dispatch */
(function (w) {
  'use strict';
  var EMS = w.EMS, h = EMS.h, I = EMS.icons;
  var TABS = [['whats-new', "WHAT'S NEW"], ['dashboards', 'DASHBOARDS'], ['diagrams', 'DIAGRAMS'], ['trends', 'TRENDS'], ['alarms', 'ALARMS'], ['reports', 'REPORTS'], ['saved-reports', 'SAVED REPORTS']];
  var tabEls = {}, cleanups = [], content, chips = {}, healthEl, clockEl, gearEl;

  function buildTopbar(bar) {
    var logo = h('a', { class: 'brand', href: EMS.router.DEFAULTS.dashboards, 'aria-label': 'Q-Tech EMS home', html: '<img src="assets/logo-qtech-mark.png" alt="" width="30" height="30"><span class="brand-name">Q-Tech EMS</span>' });
    var nav = h('nav', { class: 'tabs', 'aria-label': 'Main' });
    TABS.forEach(function (t) {
      var a = h('a', { class: 'tab', href: EMS.router.DEFAULTS[t[0]], text: t[1], onclick: function (e) { e.preventDefault(); EMS.router.go(EMS.router.lastFor(t[0])); } });
      tabEls[t[0]] = a; nav.appendChild(a);
    });
    var right = h('div', { class: 'tb-right' });
    right.appendChild(h('span', { class: 'tb-site', text: EMS.config.siteName }));
    var alarms = h('a', { class: 'tb-alarms', href: '#/alarms/active', title: 'Active alarms (High / Medium / Low)', 'aria-label': 'Active alarms' });
    ['H', 'M', 'L'].forEach(function (p) { chips[p] = h('span', { class: 'chip p-' + p, text: '0', title: { H: 'High', M: 'Medium', L: 'Low' }[p] + ' priority active alarms' }); alarms.appendChild(chips[p]); });
    right.appendChild(alarms);
    healthEl = h('a', { class: 'tb-health', href: '#/diagrams/comms', title: 'Data health: share of active meters reporting' });
    right.appendChild(healthEl);
    clockEl = h('span', { class: 'tb-clock', title: EMS.config.tzLabel });
    right.appendChild(clockEl);
    gearEl = h('a', { class: 'tb-btn', href: '#/setup', title: 'Setup', 'aria-label': 'Setup', html: I.gear });
    right.appendChild(gearEl);
    var user = h('button', { class: 'tb-user', type: 'button', title: 'User menu', 'aria-label': 'User menu', text: 'DU', onclick: function (e) {
      EMS.menu(e.currentTarget, [{ label: 'Demo User (example)', onClick: function () { } }, { sep: true }, { label: 'Profile', onClick: function () { EMS.toast('Profile - mockup only'); } }, { label: 'Sign out', onClick: function () { EMS.toast('Sign out - mockup only'); } }]);
    } });
    right.appendChild(user);
    bar.appendChild(logo); bar.appendChild(nav); bar.appendChild(right);
  }
  function updateCounters() {
    var c = EMS.data.activeCounts();
    ['H', 'M', 'L'].forEach(function (p) { chips[p].textContent = c[p]; });
    healthEl.innerHTML = I.heart + '<span>' + EMS.data.health() + '%</span>';
    healthEl.setAttribute('aria-label', 'Data health ' + EMS.data.health() + ' percent');
  }
  function tickClock() {
    var t = EMS.data.clockNow();
    clockEl.textContent = EMS.fmt.dow(t) + ' ' + EMS.fmt.date(t) + '  ' + EMS.fmt.timeSec(t) + ' ' + EMS.config.tzShort;
  }
  function setBg(name) { content.parentNode.setAttribute('data-bg', name || 'sky'); }

  function onRoute(r) {
    EMS.closeMenu();
    cleanups.forEach(function (f) { try { f(); } catch (e) { /* ignore */ } }); cleanups = [];
    Object.keys(tabEls).forEach(function (k) { tabEls[k].classList.toggle('active', k === r.tab); if (k === r.tab) tabEls[k].setAttribute('aria-current', 'page'); else tabEls[k].removeAttribute('aria-current'); });
    gearEl.classList.toggle('active', r.tab === 'setup');
    EMS.library.onRoute(r);
    content.innerHTML = ''; content.scrollTop = 0; EMS.chart.gc(); setBg('sky');
    var host = h('div', { class: 'view', 'data-view': r.tab + (r.id ? '/' + r.id : '') });
    content.appendChild(host);
    var ctx = {
      route: r, params: r.params, tab: r.tab, folder: r.folder, item: EMS.libraryItem(r.tab, r.folder, r.item) || { id: r.item, name: r.item },
      periods: EMS.periods, data: EMS.data, gadget: EMS.gadget, grid: EMS.grid, chart: EMS.chart, toast: EMS.toast, bg: setBg,
      onTick: function (cb) { cleanups.push(EMS.data.onTick(cb)); },
      onCleanup: function (fn) { cleanups.push(fn); }
    };
    var fn = EMS.getView(r.tab, r.id);
    try {
      if (fn) fn(host, ctx); else EMS.placeholder(host, ctx);
    } catch (e) { console.error(e); host.appendChild(h('div', { class: 'g-error', text: 'View error: ' + e.message })); }
    document.title = (ctx.item.name || 'Q-Tech EMS') + ' - Q-Tech EMS (mockup)';
  }

  EMS.start = function () {
    var bar = document.getElementById('topbar'), lib = document.getElementById('library');
    content = document.getElementById('content');
    buildTopbar(bar); EMS.library.mount(lib);
    updateCounters(); tickClock(); setInterval(tickClock, 1000);
    EMS.on('alarms:changed', updateCounters);
    EMS.on('tick', updateCounters);
    EMS.router.start(onRoute);
  };
})(window);
