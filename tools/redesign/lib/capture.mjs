// Browser side of the harness: screenshot + element boxes + mask rects for one URL at one size.
import { BOX_SPECS, CHART_MASK_SEL, VOLATILE_MASK_SEL, appSelector } from './routes.mjs';

export const DEFAULT_CLOCK = '2026-12-03T21:16:29+05:00'; // clock shown in the reference shots

const FREEZE_CSS = '*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}';

/**
 * @param {import('@playwright/test').Browser} browser
 * @param {{url:string, kind:'mockup'|'app', size:{width:number,height:number}, steps?:{click:string}[], clock:string, settleMs?:number, fullPage?:boolean}} o
 */
export async function capture(browser, { url, kind, size, steps = [], clock, settleMs = 1500, fullPage = false }) {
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
      { specs: BOX_SPECS.map((s) => ({ name: s.name, sel: kind === 'app' ? appSelector(s) : s.sel })) },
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
    const [chartRects, volatileRects] = await Promise.all([rects(CHART_MASK_SEL), rects(VOLATILE_MASK_SEL)]);
    const png = await page.screenshot({ type: 'png', fullPage });
    return { png, boxes, chartRects, volatileRects };
  } finally {
    await context.close();
  }
}
