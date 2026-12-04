// Browser side of the harness: screenshot + element boxes + mask rects for one URL at one size.
import { BOX_SPECS, CHART_MASK_SEL, VOLATILE_MASK_SEL, appSelector } from './routes.mjs';

const floorRect = (r) => {
  const x = Math.floor(r.x);
  const y = Math.floor(r.y);
  return { x, y, width: Math.ceil(r.x + r.width) - x, height: Math.ceil(r.y + r.height) - y };
};

export const DEFAULT_CLOCK = '2026-12-03T21:16:29+05:00'; // clock shown in the reference shots

const FREEZE_CSS = '*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}';

/**
 * @param {import('@playwright/test').Browser} browser
 * Optional per-route options (route config files): `boxSpecs` (subset of BOX_SPECS to measure), `extraMask` (selectors masked in the
 * "masked" pixel pass on this side), `clip` (selector; the screenshot is cut to its box), `clipRect` (use this rect instead, so the app is
 * cut exactly where the mockup was).
 * @param {{url:string, kind:'mockup'|'app', size:{width:number,height:number}, steps?:{click:string}[], clock:string, settleMs?:number, fullPage?:boolean, boxSpecs?:typeof BOX_SPECS, extraMask?:string[], clip?:string, clipRect?:{x:number,y:number,width:number,height:number}}} o
 */
export async function capture(
  browser,
  { url, kind, size, steps = [], clock, settleMs = 1500, fullPage = false, boxSpecs = BOX_SPECS, extraMask = [], clip, clipRect },
) {
  const context = await browser.newContext({
    viewport: size,
    deviceScaleFactor: 1,
    locale: 'en-GB',
    timezoneId: 'Asia/Karachi',
    reducedMotion: 'reduce',
  });
  try {
    const page = await context.newPage();
    await page.clock.install({ time: new Date(clock) }); // starts at `clock`, then runs; a fixed (stopped) Date freezes echarts animations
    await page.goto(url, { waitUntil: kind === 'app' ? 'networkidle' : 'load' });
    if (kind === 'mockup') await page.waitForFunction(() => document.querySelector('#content')?.children.length > 0);
    await page.addStyleTag({ content: FREEZE_CSS });
    for (const step of steps) await page.click(step.click);
    await page.waitForTimeout(settleMs);

    const boxes = await page.evaluate(
      ({ specs }) => {
        const out = {};
        for (const s of specs) {
          out[s.name] = [...document.querySelectorAll(s.sel)]
            .map((el) => el.getBoundingClientRect())
            .filter((r) => r.width > 0 && r.height > 0)
            .map((r) => ({ x: r.x, y: r.y, width: r.width, height: r.height }));
        }
        return out;
      },
      { specs: boxSpecs.map((s) => ({ name: s.name, sel: kind === 'app' ? appSelector(s) : s.sel })) },
    );
    const rects = (sel) =>
      page.evaluate(
        (q) =>
          [...document.querySelectorAll(q)]
            .map((el) => el.getBoundingClientRect())
            .filter((r) => r.width > 0 && r.height > 0)
            .map((r) => ({ x: r.x, y: r.y, width: r.width, height: r.height })),
        sel,
      );
    const [chartRects0, volatileRects0, extraRects] = await Promise.all([
      rects(CHART_MASK_SEL),
      rects(VOLATILE_MASK_SEL),
      extraMask.length ? rects(extraMask.join(', ')) : [],
    ]);
    let region = clipRect;
    if (clip && !region) {
      const found = await rects(clip);
      if (found.length === 0) throw new Error(`clip selector "${clip}" matched nothing in the ${kind} at ${url}`);
      region = floorRect(found[0]);
    }
    // Mask rects are page coordinates; a clipped screenshot starts at the clip origin.
    const shift = (list) => (region ? list.map((r) => ({ ...r, x: r.x - region.x, y: r.y - region.y })) : list);
    const chartRects = shift([...chartRects0, ...extraRects]);
    const volatileRects = shift(volatileRects0);
    const png = await page.screenshot({ type: 'png', fullPage: region ? false : fullPage, ...(region ? { clip: region } : {}) });
    return { png, boxes, chartRects, volatileRects, clipRect: region };
  } finally {
    await context.close();
  }
}
