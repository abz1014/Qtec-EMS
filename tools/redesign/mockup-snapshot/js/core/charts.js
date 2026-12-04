/* ECharts wrappers with the reference styling. EMS.chart.<kind>(el, opts) -> echarts instance.
   Instances auto-resize (ResizeObserver) and are disposed when their element leaves the DOM (EMS.chart.gc()). */
(function (w) {
  'use strict';
  var EMS = w.EMS, echarts = w.echarts;
  var FONT = 'Segoe UI, Arial, sans-serif';
  var instances = [];

  function colors() {
    var cs = getComputedStyle(document.documentElement);
    function v(n, d) { return (cs.getPropertyValue(n) || '').trim() || d; }
    return {
      brand: v('--brand', '#2E9E48'), dark: v('--brand-dark', '#1F7A35'), light: v('--brand-light', '#A9D8B3'),
      series: [v('--s1', '#2E9E48'), v('--s2', '#3E78C2'), v('--s3', '#E6A423'), v('--s4', '#6B7788'), v('--s5', '#8A63C9'), v('--s6', '#1F9E9A')],
      text: '#6b7280', grid: '#e6e9ed', axis: '#c9ced6', hi: v('--p-hi', '#DA5A5A'), med: v('--p-med', '#E6A423'), lo: v('--p-lo', '#4F86D9')
    };
  }
  EMS.colors = colors;
  function nf(n) { return n == null ? '-' : Number(n).toLocaleString('en-US', { maximumFractionDigits: Math.abs(n) < 10 ? 2 : 0 }); }
  EMS.chart = EMS.chart || {};

  function mount(el, option, opts) {
    var inst = echarts.getInstanceByDom(el);
    if (!inst) {
      inst = echarts.init(el, null, { renderer: 'canvas' });
      var rec = { el: el, inst: inst };
      if (w.ResizeObserver) { rec.ro = new ResizeObserver(function () { if (el.clientWidth && el.clientHeight) inst.resize(); }); rec.ro.observe(el); }
      instances.push(rec);
    }
    inst.setOption(option, true);
    return inst;
  }
  EMS.chart.gc = function () {
    instances = instances.filter(function (r) {
      if (r.el.isConnected) return true;
      if (r.ro) r.ro.disconnect();
      try { r.inst.dispose(); } catch (e) { /* ignore */ }
      return false;
    });
  };
  EMS.chart.resizeAll = function () { instances.forEach(function (r) { if (r.el.isConnected) r.inst.resize(); }); };
  w.addEventListener('resize', function () { EMS.chart.resizeAll(); });

  function base(o, C) {
    var legend = o.legend !== false;
    return {
      animationDuration: 300, textStyle: { fontFamily: FONT, color: C.text },
      color: o.colors || C.series,
      grid: { left: o.yName ? 22 : 6, right: 14, top: o.top != null ? o.top : 18, bottom: legend ? 34 : 6, containLabel: true },
      legend: legend ? { bottom: 2, left: 'center', icon: 'circle', itemWidth: 8, itemHeight: 8, itemGap: 14, textStyle: { fontSize: 11, color: C.text } } : { show: false },
      tooltip: { confine: true, backgroundColor: '#fff', borderColor: '#d5dbe6', textStyle: { color: '#333', fontSize: 12 } }
    };
  }
  function valAxis(o, C, name, extra) {
    var a = { type: 'value', name: name, nameLocation: 'middle', nameGap: 46, nameRotate: 90, nameTextStyle: { color: C.text, fontSize: 11 }, axisLabel: { color: C.text, fontSize: 11, formatter: function (v) { return v.toLocaleString('en-US'); } }, splitLine: { lineStyle: { color: C.grid } }, axisLine: { show: false }, axisTick: { show: false } };
    for (var k in extra) a[k] = extra[k];
    return a;
  }
  function catAxis(cats, C, extra) {
    var a = { type: 'category', data: cats, axisLabel: { color: C.text, fontSize: 11 }, axisLine: { lineStyle: { color: C.axis } }, axisTick: { show: false } };
    for (var k in extra) a[k] = extra[k];
    return a;
  }
  function tip(unit) {
    return { trigger: 'axis', axisPointer: { type: 'shadow', shadowStyle: { color: 'rgba(0,0,0,0.04)' } }, formatter: function (ps) {
      if (!Array.isArray(ps)) ps = [ps];
      var s = '<b>' + ps[0].axisValueLabel + '</b>';
      ps.forEach(function (p) { s += '<br/>' + p.marker + ' ' + p.seriesName + ': <b>' + nf(Array.isArray(p.value) ? p.value[1] : p.value) + '</b> ' + (unit || ''); });
      return s;
    } };
  }
  function barSeries(o, C, stack) {
    var n = (o.series || []).length, pair = n === 2 && !stack && !o.colors;
    return o.series.map(function (s, i) {
      var col = s.color || (pair ? (i === 0 ? C.light : C.dark) : (o.colors || C.series)[i % (o.colors || C.series).length]);
      return { name: s.name, type: 'bar', stack: stack ? 'a' : undefined, data: s.data, itemStyle: { color: col, borderRadius: stack ? 0 : [2, 2, 0, 0] }, barMaxWidth: 26, barGap: '4%', barCategoryGap: '30%', emphasis: { focus: 'series' } };
    });
  }
  function cartesian(el, o, stack) {
    var C = colors(), opt = base(o, C);
    opt.tooltip = Object.assign(opt.tooltip, tip(o.unit));
    opt.xAxis = catAxis(o.categories, C, o.xAxis || {});
    opt.yAxis = valAxis(o, C, o.yName, o.yAxis || {});
    opt.series = barSeries(o, C, stack);
    if (o.limit) opt.series[0].markLine = { silent: true, symbol: 'none', lineStyle: { color: C.hi, type: 'dashed' }, label: { formatter: o.limit.label || '', color: C.hi, fontSize: 11, position: 'insideStartTop' }, data: [{ yAxis: o.limit.value }] };
    return mount(el, opt);
  }
  /* bar: {categories, series:[{name,data,color?}], yName, unit, legend, colors, limit:{value,label}} */
  EMS.chart.bar = function (el, o) { return cartesian(el, o, false); };
  /* groupedBar: same opts; with exactly 2 series the first is the lighter (previous) shade, the second the darker (current) */
  EMS.chart.groupedBar = function (el, o) { return cartesian(el, o, false); };
  EMS.chart.stackedBar = function (el, o) { return cartesian(el, o, true); };
  /* hbar: {categories, values | series:[{name,data}], unit, colors, labels:true} */
  EMS.chart.hbar = function (el, o) {
    var C = colors(), opt = base(Object.assign({ legend: false }, o), C);
    var series = o.series || [{ name: o.name || '', data: o.values }];
    opt.grid.left = 8; opt.grid.right = 56;
    opt.tooltip = Object.assign(opt.tooltip, tip(o.unit), { axisPointer: { type: 'none' } });
    opt.xAxis = valAxis(o, C, null, { nameRotate: 0 });
    opt.yAxis = { type: 'category', inverse: true, data: o.categories, axisLabel: { color: '#4b5563', fontSize: 12 }, axisLine: { lineStyle: { color: C.axis } }, axisTick: { show: false } };
    opt.series = series.map(function (s, i) {
      return { name: s.name, type: 'bar', data: s.data.map(function (v, j) { return { value: v, itemStyle: { color: (o.colors && o.colors[j]) || s.color || (i ? C.series[i] : C.brand) } }; }), barMaxWidth: 20, label: o.labels === false ? { show: false } : { show: true, position: 'right', color: '#4b5563', fontSize: 11, formatter: function (p) { return nf(p.value); } }, itemStyle: { borderRadius: [0, 2, 2, 0] } };
    });
    return mount(el, opt);
  };
  /* pie / donut: {data:[{name,value}], unit, colors, center:{label,value} (donut)} */
  function pieLike(el, o, donut) {
    var C = colors(), opt = base(o, C);
    opt.grid = undefined;
    opt.tooltip = { trigger: 'item', confine: true, formatter: function (p) { return p.marker + ' ' + p.name + ': <b>' + nf(p.value) + '</b> ' + (o.unit || '') + ' (' + p.percent + '%)'; } };
    opt.series = [{ type: 'pie', radius: donut ? ['50%', '72%'] : ['0%', '70%'], center: ['50%', '46%'], data: o.data, startAngle: 90, avoidLabelOverlap: true, itemStyle: { borderColor: '#fff', borderWidth: 1.5 }, label: { show: o.labels !== false, formatter: '{d}%', color: C.text, fontSize: 11 }, labelLine: { length: 8, length2: 6 } }];
    if (donut && o.center) opt.graphic = [{ type: 'text', left: 'center', top: '38%', style: { text: o.center.value, fontSize: 20, fontWeight: 600, fill: '#374151', textAlign: 'center' } }, { type: 'text', left: 'center', top: '48%', style: { text: o.center.label || '', fontSize: 11, fill: C.text, textAlign: 'center' } }];
    return mount(el, opt);
  }
  EMS.chart.pie = function (el, o) { return pieLike(el, o, false); };
  EMS.chart.donut = function (el, o) { return pieLike(el, o, true); };
  /* line: {categories, series:[{name,data,color,area,dashed,step}], yName, unit, limit, zoom} */
  EMS.chart.line = function (el, o) {
    var C = colors(), opt = base(o, C);
    opt.tooltip = Object.assign(opt.tooltip, tip(o.unit), { axisPointer: { type: 'line' } });
    opt.xAxis = catAxis(o.categories, C, Object.assign({ boundaryGap: false }, o.xAxis || {}));
    opt.yAxis = valAxis(o, C, o.yName, o.yAxis || {});
    opt.series = o.series.map(function (s, i) {
      var col = s.color || C.series[i % C.series.length];
      return { name: s.name, type: 'line', data: s.data, showSymbol: false, step: s.step ? 'end' : false, smooth: false, lineStyle: { width: 1.6, color: col, type: s.dashed ? 'dashed' : 'solid' }, itemStyle: { color: col }, areaStyle: s.area ? { color: col, opacity: 0.12 } : undefined, connectNulls: false };
    });
    if (o.limit) opt.series[0].markLine = { silent: true, symbol: 'none', lineStyle: { color: C.hi, type: 'dashed' }, label: { formatter: o.limit.label || '', color: C.hi, fontSize: 11, position: 'insideStartTop' }, data: [{ yAxis: o.limit.value }] };
    if (o.zoom) { opt.dataZoom = [{ type: 'inside' }, { type: 'slider', height: 14, bottom: 22 }]; opt.grid.bottom += 20; }
    return mount(el, opt);
  };
  /* lineOverlayBar: {categories, bars:[{name,data}], lines:[{name,data,color,dashed}], yName, y2Name, unit} */
  EMS.chart.lineOverlayBar = function (el, o) {
    var C = colors(), opt = base(o, C);
    opt.tooltip = Object.assign(opt.tooltip, tip(o.unit));
    opt.xAxis = catAxis(o.categories, C, {});
    opt.yAxis = [valAxis(o, C, o.yName, {})];
    var dual = !!o.y2Name; if (dual) { opt.yAxis.push(valAxis(o, C, o.y2Name, { splitLine: { show: false }, position: 'right' })); opt.grid.right = 40; }
    var b = barSeries({ series: o.bars, colors: o.colors }, C, false);
    var l = (o.lines || []).map(function (s, i) {
      var col = s.color || C.series[(i + 2) % C.series.length];
      return { name: s.name, type: 'line', yAxisIndex: dual ? 1 : 0, data: s.data, showSymbol: false, lineStyle: { width: 2, color: col, type: s.dashed ? 'dashed' : 'solid' }, itemStyle: { color: col } };
    });
    opt.series = b.concat(l);
    return mount(el, opt);
  };
  /* heatmap: {xLabels, yLabels, data:[[xi,yi,v]], min, max, unit, colors} */
  EMS.chart.heatmap = function (el, o) {
    var C = colors(), opt = base(Object.assign({ legend: false }, o), C);
    var vals = o.data.map(function (d) { return d[2]; });
    opt.grid = { left: 8, right: 14, top: 8, bottom: 38, containLabel: true };
    opt.tooltip = { confine: true, formatter: function (p) { return o.xLabels[p.value[0]] + ' / ' + o.yLabels[p.value[1]] + ': <b>' + nf(p.value[2]) + '</b> ' + (o.unit || ''); } };
    opt.xAxis = { type: 'category', data: o.xLabels, splitArea: { show: false }, axisLabel: { color: C.text, fontSize: 10 }, axisLine: { show: false }, axisTick: { show: false } };
    opt.yAxis = { type: 'category', data: o.yLabels, inverse: true, axisLabel: { color: C.text, fontSize: 10 }, axisLine: { show: false }, axisTick: { show: false } };
    opt.visualMap = { min: o.min != null ? o.min : Math.min.apply(null, vals), max: o.max != null ? o.max : Math.max.apply(null, vals), calculable: false, orient: 'horizontal', left: 'center', bottom: 0, itemWidth: 10, itemHeight: 120, textStyle: { color: C.text, fontSize: 10 }, inRange: { color: o.colors || ['#eaf6ec', '#a9d8b3', '#2E9E48', '#14532d'] } };
    opt.series = [{ type: 'heatmap', data: o.data, itemStyle: { borderColor: '#fff', borderWidth: 1 }, emphasis: { itemStyle: { borderColor: '#333', borderWidth: 1 } } }];
    return mount(el, opt);
  };
  /* ITIC / CBEMA scatter: {points:[{durationS, pct, name?, outside?}]} */
  EMS.chart.scatterItic = function (el, o) {
    var C = colors(), opt = base(Object.assign({ legend: false }, o), C);
    var upper = [[1e-4, 500], [1e-3, 200], [3e-3, 140], [3e-3, 120], [0.5, 120], [0.5, 110], [100, 110]];
    var lower = [[0.02, 0], [0.02, 70], [0.5, 70], [0.5, 80], [10, 80], [10, 90], [100, 90]];
    opt.grid = { left: 8, right: 20, top: 14, bottom: 44, containLabel: true };
    opt.tooltip = { confine: true, formatter: function (p) { return p.seriesName === 'Events' ? (p.data.name || 'Voltage event') + '<br/>Duration: <b>' + nf(p.value[0]) + ' s</b><br/>Magnitude: <b>' + nf(p.value[1]) + ' %</b>' : ''; } };
    opt.xAxis = { type: 'log', min: 1e-4, max: 100, name: 'Duration (s)', nameLocation: 'middle', nameGap: 26, nameTextStyle: { color: '#374151', fontWeight: 600, fontSize: 11 }, axisLabel: { color: C.text, fontSize: 10, formatter: function (v) { return String(v); } }, splitLine: { lineStyle: { color: C.grid } }, axisLine: { lineStyle: { color: C.brand } } };
    opt.yAxis = { type: 'value', min: 0, max: 500, interval: 100, name: 'Magnitude (% nominal)', nameLocation: 'middle', nameGap: 38, nameRotate: 90, nameTextStyle: { color: '#374151', fontWeight: 600, fontSize: 11 }, axisLabel: { color: C.text, fontSize: 10 }, splitLine: { lineStyle: { color: C.grid } }, axisLine: { show: true, lineStyle: { color: C.brand } } };
    var line = { type: 'line', showSymbol: false, silent: true, lineStyle: { color: '#6b7280', width: 1.4 }, z: 1 };
    opt.series = [
      Object.assign({ name: 'ITIC upper', data: upper, areaStyle: { color: 'rgba(46,158,72,0.06)' } }, line),
      Object.assign({ name: 'ITIC lower', data: lower }, line),
      { name: 'Events', type: 'scatter', symbol: 'rect', symbolSize: 7, z: 3, data: (o.points || []).map(function (p) { return { value: [p.durationS, p.pct], name: p.name, itemStyle: { color: p.outside ? C.hi : C.dark } }; }) }
    ];
    return mount(el, opt);
  };
  /* sankey: {nodes:[{name}], links:[{source,target,value}], unit} */
  EMS.chart.sankey = function (el, o) {
    var C = colors(), opt = base(Object.assign({ legend: false }, o), C);
    opt.grid = undefined;
    opt.tooltip = { trigger: 'item', confine: true, formatter: function (p) { return p.dataType === 'edge' ? p.data.source + ' → ' + p.data.target + ': <b>' + nf(p.value) + '</b> ' + (o.unit || '') : p.name + ': <b>' + nf(p.value) + '</b> ' + (o.unit || ''); } };
    opt.series = [{ type: 'sankey', left: 8, right: 90, top: 8, bottom: 8, nodeAlign: 'left', nodeWidth: 14, nodeGap: 10, data: o.nodes, links: o.links, emphasis: { focus: 'adjacency' }, lineStyle: { color: 'gradient', opacity: 0.35, curveness: 0.5 }, label: { color: '#374151', fontSize: 11 } }];
    return mount(el, opt);
  };
})(window);
