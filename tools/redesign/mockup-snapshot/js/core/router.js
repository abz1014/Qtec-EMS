/* hash router: #/dashboards/<folder>/<item>, #/diagrams/<id>, #/diagrams/device/<meterId>, #/trends/<id>, #/alarms/<id>,
   #/reports/<id>, #/saved-reports[/<id>], #/whats-new[/<id>], #/setup */
(function (w) {
  'use strict';
  var EMS = w.EMS;
  var DEFAULTS = {
    dashboards: '#/dashboards/plant-energy/summary', diagrams: '#/diagrams/one-line', trends: '#/trends/site-load',
    alarms: '#/alarms/active', reports: '#/reports/energy-usage', 'saved-reports': '#/saved-reports', 'whats-new': '#/whats-new', setup: '#/setup'
  };
  var last = {};
  var cb = null;
  var current = null;

  function parse(hash) {
    var raw = (hash || '').replace(/^#\/?/, ''), qs = raw.split('?')[1] || '', query = {};
    qs.split('&').forEach(function (kv) { if (!kv) return; var a = kv.split('='); query[decodeURIComponent(a[0])] = decodeURIComponent(a[1] || ''); });
    var h = raw.split('?')[0];
    var parts = h.split('/').filter(Boolean).map(decodeURIComponent);
    if (!parts.length || !DEFAULTS[parts[0]]) return null;
    var tab = parts[0], r = { tab: tab, folder: null, item: null, id: null, params: {}, parts: parts, hash: '#/' + parts.join('/'), query: query };
    if (tab === 'dashboards') {
      if (parts.length < 3) return null;
      r.folder = parts[1]; r.item = parts[2]; r.id = parts[1] + '/' + parts[2];
    } else if (tab === 'diagrams' && parts[1] === 'device') {
      r.item = 'device'; r.id = 'device'; r.params.meterId = parts[2] || null;
    } else if (tab === 'setup') {
      r.item = 'index'; r.id = 'index';
    } else {
      r.item = parts[1] || 'index'; r.id = r.item;
    }
    r.params.query = query; r.params.tab = tab; r.params.folder = r.folder; r.params.item = r.item; r.params.id = r.id;
    return r;
  }
  function handle() {
    var r = parse(location.hash);
    if (!r) { var d = (location.hash && DEFAULTS[(location.hash.replace(/^#\/?/, '').split('/')[0])]) || DEFAULTS.dashboards; location.replace(d); return; }
    current = r; last[r.tab] = r.hash;
    if (cb) cb(r);
  }
  EMS.router = {
    DEFAULTS: DEFAULTS, parse: parse,
    go: function (hash) { if (location.hash === hash) handle(); else location.hash = hash; },
    current: function () { return current; },
    lastFor: function (tab) { return last[tab] || DEFAULTS[tab]; },
    start: function (onRoute) { cb = onRoute; w.addEventListener('hashchange', handle); handle(); }
  };
})(window);
