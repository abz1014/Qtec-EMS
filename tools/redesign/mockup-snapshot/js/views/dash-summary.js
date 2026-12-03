/* Plant Summary (and "Copy of Plant Summary"): Green KPIs, Energy Usage, Energy Cost Breakdown, Weather, Recent Voltage Events */
(function () {
  'use strict';
  var EMS = window.EMS, h = EMS.h, F = EMS.fmt;

  var LEAF = '<svg viewBox="0 0 120 120" width="100%" height="100%" aria-hidden="true">' +
    '<path d="M18 74C14 38 40 14 88 12c6 0 10 4 9 10-2 44-26 70-62 66-8-1-15-6-17-14z" fill="#43b04a" stroke="#14301a" stroke-width="5" stroke-linejoin="round"/>' +
    '<path d="M24 84C42 62 58 44 84 24" fill="none" stroke="#14301a" stroke-width="5" stroke-linecap="round"/>' +
    '<path d="M42 66l-12-2M52 54l-10-10M64 44l-2-14M60 56l14-2M48 74l8 10" fill="none" stroke="#14301a" stroke-width="4" stroke-linecap="round"/>' +
    '<path d="M34 90c-8 12-6 22 6 24 12 2 20-4 22-14" fill="none" stroke="#14301a" stroke-width="5" stroke-linecap="round"/>' +
    '<rect x="64" y="94" width="22" height="12" rx="3" transform="rotate(-35 75 100)" fill="#f2c94c" stroke="#14301a" stroke-width="4"/>' +
    '<path d="M82 80l8-8M92 90l8-8" stroke="#14301a" stroke-width="4" stroke-linecap="round"/></svg>';

  function wxIcon(kind) {
    var cloud = '<path d="M26 56a14 14 0 0 1 4-27 20 20 0 0 1 38 4 12 12 0 0 1 2 23z" fill="#e9edf1" stroke="#7b8794" stroke-width="3" stroke-linejoin="round"/>';
    var sun = '<circle cx="34" cy="30" r="11" fill="#f6c343" stroke="#c9961a" stroke-width="2.5"/><g stroke="#c9961a" stroke-width="2.5" stroke-linecap="round"><path d="M34 10v5M34 45v5M14 30h5M49 30h5M20 16l4 4M44 40l4 4M20 44l4-4M44 20l4-4"/></g>';
    var inner = kind === 'sun' ? sun : kind === 'partly' ? sun + '<g transform="translate(8,12)">' + cloud + '</g>' : '<g transform="translate(4,6)">' + cloud + '</g>';
    return '<svg viewBox="0 0 96 80" width="96" height="80" aria-hidden="true">' + inner + '</svg>';
  }
  function compass(deg, label, kmh) {
    return '<svg viewBox="0 0 90 90" width="84" height="84" role="img" aria-label="Wind from ' + EMS.esc(label) + '"><circle cx="45" cy="45" r="38" fill="none" stroke="#7b8794" stroke-width="3"/>' +
      '<text x="45" y="14" text-anchor="middle" font-size="9" fill="#7b8794">N</text>' +
      '<g transform="rotate(' + deg + ' 45 45)"><path d="M45 14l9 20h-18z" fill="#37424d"/><path d="M45 34v34" stroke="#37424d" stroke-width="3"/></g>' +
      '</svg>';
  }
  function cardinal(deg) { return ['North', 'North-east', 'East', 'South-east', 'South', 'South-west', 'West', 'North-west'][Math.round(deg / 45) % 8]; }

  function render(el, ctx) {
    var D = EMS.data, MAIN = D.MAIN;
    var cells = EMS.grid(el, { cols: 3, rows: 2, cells: [{}, {}, {}, {}, { w: 2 }] });

    /* 1. Green KPIs */
    EMS.gadget(cells[0], {
      title: 'Green KPIs', periods: ['this_year', 'this_month', 'last_30d'], period: 'this_year', trendId: 'energy-meter',
      render: function (body, p) {
        var t = D.carbon(null, p.from, p.to, 'total');
        body.innerHTML = '<div class="kpi"><div class="kpi-row"><div class="kpi-icon">' + LEAF + '</div><div class="kpi-val"><span>' + F.num(t, 1) + '</span> tCO₂e</div></div><div class="kpi-cap">Carbon Emissions</div><div class="kpi-note">Grid factor ' + EMS.config.co2Factor + ' kg/kWh (example)</div></div>';
      },
      toCsv: function (p) {
        var rows = D.carbon(null, p.from, p.to, p.grain === 'hour' ? 'day' : p.grain === 'month' ? 'month' : 'day').map(function (b) { return [b.label, b.v == null ? '' : +b.v.toFixed(3)]; });
        return { headers: ['Period', 'tCO2e'], rows: rows, filename: 'carbon-emissions' };
      }
    });

    /* 2. Energy Usage (kWh) grouped bars */
    EMS.gadget(cells[1], {
      title: 'Energy Usage (kWh)', periods: ['this_week_over_last', 'last_12m_over_prev', 'last_7d', 'last_30d', 'this_month'], period: 'this_week_over_last', trendId: 'energy-meter',
      render: function (body, p) {
        var c = EMS.periods.compare(p, function (f, t, g) { return D.energy(null, f, t, g); });
        var chart = h('div', { class: 'chart' }); body.appendChild(chart);
        var series = c.prev ? [{ name: c.prevLabel, data: c.prev }, { name: c.curLabel, data: c.cur }] : [{ name: c.curLabel, data: c.cur }];
        EMS.chart.groupedBar(chart, { categories: c.labels, series: series, yName: 'kWh', unit: 'kWh' });
      },
      toCsv: function (p) {
        var c = EMS.periods.compare(p, function (f, t, g) { return D.energy(null, f, t, g); });
        var hd = c.prev ? ['Period', c.prevLabel + ' (kWh)', c.curLabel + ' (kWh)'] : ['Period', 'kWh'];
        return { headers: hd, rows: c.labels.map(function (l, i) { var r = [l]; if (c.prev) r.push(c.prev[i] == null ? '' : Math.round(c.prev[i])); r.push(c.cur[i] == null ? '' : Math.round(c.cur[i])); return r; }), filename: 'energy-usage' };
      }
    });

    /* 3. Energy Cost Breakdown pie */
    EMS.gadget(cells[2], {
      title: 'Energy Cost Breakdown', badge: 'Preview — needs tariff setup', periods: ['last_30d', 'this_month', 'last_month', 'this_year'], period: 'last_30d', trendId: 'energy-meter',
      render: function (body, p) {
        var c = D.cost(null, p.from, p.to, 'total');
        var chart = h('div', { class: 'chart' }); body.appendChild(chart);
        EMS.chart.pie(chart, { unit: 'PKR', data: [{ name: 'Off-peak energy', value: Math.round(c.offpeak) }, { name: 'Peak energy', value: Math.round(c.peak) }, { name: 'MDI charge', value: Math.round(c.mdi) }, { name: 'Fixed charge', value: Math.round(c.fixed) }], colors: EMS.colors().series });
      },
      toCsv: function (p) {
        var c = D.cost(null, p.from, p.to, 'total');
        return { headers: ['Component', 'PKR'], rows: [['Off-peak energy', Math.round(c.offpeak)], ['Peak energy', Math.round(c.peak)], ['MDI charge', Math.round(c.mdi)], ['Fixed charge', Math.round(c.fixed)], ['Total', Math.round(c.total)]], filename: 'energy-cost-breakdown' };
      }
    });

    /* 4. Weather tile (no period) */
    EMS.gadget(cells[3], {
      title: 'Weather', badge: 'Preview — needs weather feed', trendId: 'site-load',
      render: function (body) {
        var wx = D.weather(), warmer = wx.tomorrow.high > wx.today.high;
        body.innerHTML = '<div class="wx"><div class="wx-bar"></div>' +
          '<div class="wx-line"><b>Location : ' + EMS.esc(wx.location) + '</b><span>Updated ' + wx.updatedMinAgo + ' min ago</span></div>' +
          '<div class="wx-main"><div class="wx-cond">' + wxIcon(wx.icon) + '<div>' + EMS.esc(wx.condition) + '</div></div>' +
          '<div class="wx-temp"><div class="wx-big">' + wx.tempC + '<small>°C</small></div><div class="wx-feels">Feels Like <b>' + wx.feelsC + '</b> °C</div></div>' +
          '<div class="wx-wind">' + compass(wx.windDirDeg, cardinal(wx.windDirDeg), wx.windKmh) + '<div>Wind from ' + cardinal(wx.windDirDeg) + '<br><b>' + wx.windKmh + ' km/h</b></div></div></div>' +
          '<div class="wx-note ' + (warmer ? 'warm' : 'cool') + '">Tomorrow is expected to be ' + (warmer ? 'WARMER' : 'COOLER') + ' than today.</div>' +
          '<div class="wx-cols"><div><div class="wx-day">Today</div><div class="wx-hl">High <b>' + wx.today.high + '</b> | Low <b>' + wx.today.low + '</b> °C</div><div class="wx-rain">' + wx.rainChancePct + ' % Chance of Rain</div></div>' +
          '<div><div class="wx-day">Yesterday</div><div class="wx-hl">High <b>' + wx.yesterday.high + '</b> | Low <b>' + wx.yesterday.low + '</b> °C</div><div class="wx-rain">Precipitation ' + wx.yesterdayRainMm + ' mm</div></div></div></div>';
      }
    });

    /* 5. Recent Voltage Events (ITIC / CBEMA) */
    EMS.gadget(cells[4], {
      title: 'Recent Voltage Events', periods: ['last_30d', 'last_7d'], period: 'last_30d', trendId: 'site-voltage',
      render: function (body, p) {
        var ev = D.alarms({ type: 'voltage_ln', from: p.from, to: p.to }).filter(function (a) { return a.durationS != null; });
        var wrap = h('div', { class: 'chart' }); body.appendChild(wrap); wrap.style.height = 'calc(100% - 16px)';
        body.appendChild(h('div', { class: 'itic-note', text: 'ITIC / CBEMA envelope. Events shorter than the 5 s poll need a PQ-capable meter.' }));
        EMS.chart.scatterItic(wrap, { points: ev.map(function (a) { var outside = a.magnitudePct < (a.durationS < 0.5 ? 70 : a.durationS < 10 ? 80 : 90) || a.magnitudePct > (a.durationS < 0.5 ? 120 : 110); return { durationS: a.durationS, pct: +a.magnitudePct.toFixed(1), name: a.meterName + ' - ' + F.dateTime(a.time), outside: outside }; }) });
      },
      toCsv: function (p) {
        var ev = D.alarms({ type: 'voltage_ln', from: p.from, to: p.to });
        return { headers: ['Time', 'Meter', 'Duration (s)', 'Magnitude (% nominal)', 'Priority'], rows: ev.map(function (a) { return [F.dateTime(a.time), a.meterName, a.durationS, a.magnitudePct == null ? '' : +a.magnitudePct.toFixed(1), a.priority]; }), filename: 'voltage-events' };
      }
    });
  }
  EMS.registerView('dashboards', 'plant-energy/summary', render);
  EMS.registerView('dashboards', 'my/copy-summary', render);
})();
