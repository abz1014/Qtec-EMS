/* period helpers. EMS.periods.get(id) -> {id,label,from,to,prevFrom,prevTo,grain,curLabel,prevLabel,subtitle}
   from/to are Pakistan wall-clock UTC ms, to exclusive. Today = 2026-12-03. */
(function (w) {
  'use strict';
  var EMS = w.EMS, F = EMS.fmt, DAY = 864e5;
  var TODAY = Date.UTC(2026, 11, 3);
  var wk = TODAY - new Date(TODAY).getUTCDay() * DAY;           /* Sunday of this week */
  var Y = Date.UTC(2026, 0, 1), M = Date.UTC(2026, 11, 1);
  var defs = {
    today: { label: 'Today', from: TODAY, to: TODAY + DAY, grain: 'hour' },
    yesterday: { label: 'Yesterday', from: TODAY - DAY, to: TODAY, grain: 'hour' },
    this_week_over_last: { label: 'This Week over Last Week', from: wk, to: wk + 7 * DAY, prevFrom: wk - 7 * DAY, prevTo: wk, grain: 'day', curLabel: 'This Week', prevLabel: 'Last Week', subFrom: wk - 7 * DAY, subTo: TODAY },
    last_7d: { label: 'Last 7 Days', from: TODAY - 6 * DAY, to: TODAY + DAY, grain: 'day', subFrom: TODAY - 6 * DAY, subTo: TODAY },
    last_30d: { label: 'Last 30 Days', from: TODAY - 29 * DAY, to: TODAY + DAY, grain: 'day', subFrom: TODAY - 29 * DAY, subTo: TODAY },
    this_month: { label: 'This Month', from: M, to: Date.UTC(2027, 0, 1), grain: 'day', subFrom: M, subTo: TODAY },
    last_month: { label: 'Last Month', from: Date.UTC(2026, 10, 1), to: M, grain: 'day', subFrom: Date.UTC(2026, 10, 1), subTo: M - DAY },
    this_year: { label: 'This Year', from: Y, to: Date.UTC(2027, 0, 1), grain: 'month', subFrom: Y, subTo: TODAY },
    last_12m_over_prev: { label: 'Last 12 Months over Previous', from: Y, to: Date.UTC(2027, 0, 1), prevFrom: Date.UTC(2025, 0, 1), prevTo: Y, grain: 'month', curLabel: 'Last 12 Months', prevLabel: 'Previous 12 Months', subFrom: Date.UTC(2025, 0, 1), subTo: TODAY }
  };
  function rangeText(a, b) { return a === b ? F.date(a) : F.date(a) + ' – ' + F.date(b); }
  EMS.periods = {
    ids: Object.keys(defs), TODAY: TODAY,
    label: function (id) { return defs[id] ? defs[id].label : id; },
    get: function (id) {
      var d = defs[id]; if (!d) throw new Error('Unknown period ' + id);
      var p = {}; for (var k in d) p[k] = d[k];
      p.id = id; p.hasPrev = d.prevFrom != null;
      var a = d.subFrom != null ? d.subFrom : d.from, b = d.subTo != null ? d.subTo : d.to - DAY;
      p.rangeText = rangeText(a, b);
      p.subtitle = p.rangeText;                       /* gadget appends " (Pakistan Time)" */
      return p;
    },
    /* compare(p, fn): fn(from,to,grain) must return [{t,label,v}] (e.g. EMS.data.energy('m01',...)).
       -> {labels, cur:[v|null], prev:[v|null]|null, curLabel, prevLabel}. Week/12-month periods give prev; others prev=null. */
    compare: function (p, fn) {
      var cur = fn(p.from, p.to, p.grain), prev = p.hasPrev ? fn(p.prevFrom, p.prevTo, p.grain) : null;
      var labels = cur.map(function (b) {
        if (p.grain === 'day' && p.to - p.from <= 7 * DAY) return F.dow(b.t);
        if (p.grain === 'month') return F.mon(b.t);
        return b.label;
      });
      return { labels: labels, cur: cur.map(function (b) { return b.v; }), prev: prev ? prev.map(function (b) { return b.v; }) : null, curLabel: p.curLabel || p.label, prevLabel: p.prevLabel || null, bins: cur, prevBins: prev };
    }
  };
})(window);
