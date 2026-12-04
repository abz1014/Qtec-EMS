# Q-Tech EMS - clickable UI mockup

Static HTML/CSS/vanilla JS. No build, no fetch. Double-click `index.html` (file://). ECharts is vendored (`vendor/echarts.min.js`).
Brand: white + Q-Tech green. `--brand: #2E9E48` in `css/base.css` is a PLACEHOLDER (no official colour found in the repo) - owner to confirm.
All load/meter names are examples (meter-agnostic EMS; the user assigns meters). Today = 2026-12-03, site timezone Pakistan Time.

## Workers and files
Never edit `index.html` (all scripts/styles are already linked). Each worker owns only its files:
T1 `js/views/dash-energy.js`, `css/views/dash-energy.css` | T2 `dash-plant.js`, `dash-ops.js`, `css/views/dash-plant.css` |
T3 `diagrams.js`, `sld-layout.js`, `device.js`, `css/views/diagrams.css` | T4 `trends.js`, `alarms.js`, `css/views/trends-alarms.css` |
T5 `reports.js`, `saved.js`, `whatsnew.js`, `setup.js`, `css/views/reports.css`. Prefix your CSS classes (e.g. `.trd-`, `.alm-`).
A stub is an IIFE that calls `EMS.registerView(tab, id, fn)` with `EMS.placeholder(el, ctx)`; replace the body of the callback.

## Routes and registered ids
`#/dashboards/<folder>/<item>`, `#/diagrams/<id>`, `#/diagrams/device/<meterId>`, `#/trends/<id>`, `#/alarms/<id>`, `#/reports/<id>`, `#/saved-reports[/<id>]`, `#/whats-new[/<id>]`, `#/setup`.
- dashboards: folder `plant-energy`: summary, annual, last30, cost, ranking, heatmaps, sankey, status | `operations`: live, pq, balance, health | `my`: copy-summary. View id = `'<folder>/<item>'`.
- diagrams: one-line, comms, meter-list, device (params.meterId) | trends: site-load, site-voltage, current-phase, pf-reactive, demand-mdi, energy-meter, new
- alarms: active, unacked, history, priority, events | reports: energy-usage, demand-mdi, power-factor, data-health, alarm-summary, co2
- saved-reports: view `index` and `'*'` (ids run-001..run-004) | whats-new: `index`, `'*'` (ids r-0-3, r-0-2, r-0-1) | setup: `index`
Library lists live in `js/core/library.js` (`EMS.registerLibrary(tab, folders[, {title, flat}])`; folders `[{id,name,items:[{id,name,badge?,noNumber?}]}]`; every tab except dashboards is flat = one folder). Re-register to change a list. Tabs without a library (setup) hide the panel.

## Contract
```js
EMS.registerView(tab, id, function render(el, ctx) {...});   // id '*' = fallback for any id of that tab
// ctx: {route, params:{tab,folder,item,id,meterId}, item:{id,name,folderName}, periods, data, gadget, grid, chart, toast,
//       bg('sky'|'night'|'plain'), onTick(cb) /*auto-unsubscribed on route change*/, onCleanup(fn)}

EMS.gadget(el, {title, subtitleTz /*true|false|'Pakistan Time'*/, subtitle /*string|fn(period)*/, period:'last_30d',
  periods:['last_30d',...], badge:'Preview - needs tariff setup', trendId:'site-load', span:{c:2,r:1}|2,
  render(body, period, info){ /* info.maximized */ }, toCsv(period){ return {headers:[...], rows:[[...]], filename} } })
  -> {el, body, refresh(), setPeriod(id), getPeriod(), setBadge(text)}
// Put charts in a block inside body: var d = EMS.h('div',{class:'chart'}); body.appendChild(d); EMS.chart.groupedBar(d, {...});
EMS.grid(el, {cols:3, rows:2, gap:8, minRow:250, cells:[{w:1,h:1,c?,r?}, ...]}) -> [cellEl,...]   // then EMS.gadget(cellEl, ...)
EMS.h('div', {class, text, html, onclick, style:{}}, ...children); EMS.fmt.{num(n,dp), pkr, date, dateShort, time, dateTime, dow, mon};
EMS.toast(msg); EMS.menu(anchor, [{label,onClick,danger}|{sep:true}]); EMS.downloadCsv(name, headers, rows); EMS.router.go('#/...');
EMS.on(evt, cb)/EMS.emit(evt): events 'alarms:changed', 'tick'. EMS.colors() -> {brand, dark, light, series[], ...}

EMS.chart.bar|groupedBar|stackedBar(el,{categories, series:[{name,data,color?}], yName, unit, legend:false?, colors?, limit:{value,label}})
  (groupedBar with exactly 2 series: first = lighter previous period, second = darker current)
EMS.chart.hbar(el,{categories, values | series, unit, colors[], labels})   EMS.chart.pie|donut(el,{data:[{name,value}], unit, center:{label,value}})
EMS.chart.line(el,{categories, series:[{name,data,color,area,dashed,step}], yName, unit, limit, zoom})
EMS.chart.lineOverlayBar(el,{categories, bars:[{name,data}], lines:[{name,data,color,dashed}], yName, y2Name, unit})
EMS.chart.heatmap(el,{xLabels, yLabels, data:[[xi,yi,v]], min, max, unit, colors})   EMS.chart.scatterItic(el,{points:[{durationS,pct,name,outside}]})
EMS.chart.sankey(el,{nodes:[{name}], links:[{source,target,value}], unit})
// all return the echarts instance, auto-resize (ResizeObserver, library collapse) and are disposed when removed from the DOM.

EMS.periods.get(id) -> {id,label,from,to(excl),prevFrom,prevTo,grain,curLabel,prevLabel,subtitle,hasPrev}
  ids: today yesterday this_week_over_last last_7d last_30d this_month last_month this_year last_12m_over_prev
EMS.periods.compare(p, (from,to,grain)=>[{t,label,v}]) -> {labels, cur[], prev[]|null, curLabel, prevLabel}
```

## Data contract (`EMS.data`, js/data/demo-data.js)
One seeded deterministic generator; gadgets must not hold literal numbers. All times are Pakistan wall-clock as UTC ms; ranges are `[from,to)`.
Every query takes `sel` first: a node id, an array of ids, or empty (null/undefined/[]).
```js
EMS.data.hierarchy (tree), .node(id), .meters() (active only), .allMeters() (incl. retired), .leafMeterIds(), .leafIdsOf(id), .resolve(sel), .MAIN ('m01'), .contractMdiKw, .tariff
energy(sel,from,to,grain) / kvarh(...) / carbon(...)   // grain 'hour|day|week|month|year' -> [{t,label,v}] (v=null = no data yet); 'total' -> number (kWh / kvarh / tCO2e)
peakDemand(sel,from,to,grain)                          // -> [{t,label,v(kW),at}]; 'total' -> {v,at}
cost(sel,from,to,grain)                                // -> {offpeak,peak,mdi,fixed,total} (PKR) or array of {t,label,...}
live(meterId) -> {kW,VLL,VLN[3],I[3],PF,Hz,online,lastSeen}; onTick(cb)->unsub (every 5 s)
alarms({kind:'alarm'|'event', active, acked, priority:'H|M|L', type, meterId, from, to, limit}) newest first; activeCounts(); ackAlarm(id)
weather(), health() (% active meters online), clockNow(), selfCheck() -> {ok, details:[{name,ok,info}]}
```
Alarm types: voltage_ln, frequency, power_factor, demand_mdi, comm_loss; system events have `kind:'event'`. Voltage events carry `durationS`, `magnitudePct`.

### Binding data rules
1. An empty/omitted meter selection means the site total meter (isTotal root, `m01`), never "sum of all meters".
2. Never add a meter together with its own ancestor or descendant: if a selection holds both, the ancestor wins and its children are not added again (`EMS.data.resolve`). Applies to every gadget: pass selections through `EMS.data` functions, do not sum yourself.
3. Retired meters (demo: `m12`) never count in any total or meter count. Use `EMS.data.meters()` for counts; `allMeters()` only to show retired ones explicitly.
`EMS.data.selfCheck()` asserts these three plus: children + 3-5 % loss = incomer every hour, and year/month/week totals agree across hour/day/week/month grains.
