import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator } from '@playwright/test';
import { freezeMockupClock } from './support/clock';

// G1: the redesign one-line diagram (fixture mode: the mockup's plant, deterministic live values).
const PAGE = '/diagrams/one-line?fixture=mockup&ui=v2';
const TWO = `${PAGE}&fixtureTransformers=2`;

test.describe('v2 one-line diagram', () => {
  test.beforeEach(async ({ page }) => {
    await freezeMockupClock(page);
  });

  test.afterEach(async ({ page }) => {
    // the two-transformer switch is remembered for the tab: clear it
    await page.evaluate(() => sessionStorage.clear()).catch(() => undefined);
  });

  test('draws the plant: utility, transformer, incomer, area buses and live kW', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(PAGE);
    const svg = page.getByRole('group', { name: 'One-line diagram' });
    await expect(svg).toBeVisible();
    await expect(page.getByTestId('dg-supply-utility')).toContainText('Utility 11 kV');
    await expect(page.getByTestId('dg-transformer-xfmr')).toBeVisible();
    await expect(page.getByTestId('dg-temp')).toHaveText(/\d+ °C/);
    // retired meter (m12) is not drawn; the 11 live meters are
    await expect(svg.locator('.dg-meter[data-device]')).toHaveCount(11);
    await expect(svg.locator('.dg-meter[data-device="m12"]')).toHaveCount(0);
    await expect(page.locator('[data-testid^="dg-kw-"]').first()).toHaveText(/^\d[\d,]*\.\d kW$/);
    // an offline meter shows a dash, an area with online meters shows a voltage
    await expect(page.locator('.dg-meter.off')).toHaveCount(1);
    await expect(page.locator('[data-testid^="dg-gv-"]').first()).toHaveText(/^\d+\.\d V$/);
    // no horizontal page scroll with the library open
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });

  test('clicking a meter opens its device page', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(PAGE);
    const meter = page.locator('.dg-meter[data-device]').nth(3);
    const id = await meter.getAttribute('data-device');
    await meter.locator('.dg-hit').click();
    await expect(page).toHaveURL(new RegExp(`/diagrams/device/${id}`));
  });

  test('hover shows the meter readings; Enter on a focused meter opens it', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(PAGE);
    const meter = page.locator('.dg-meter[data-device]:not(.off)').nth(2);
    await meter.locator('.dg-hit').hover();
    const tip = page.getByRole('tooltip');
    await expect(tip).toContainText('Voltage L-L');
    await expect(tip).toContainText('Click to open device page');
    const id = await meter.getAttribute('data-device');
    await meter.locator('.dg-hit').focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`/diagrams/device/${id}`));
  });

  test('the voltage alarm navigator steps through the alarms', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(PAGE);
    const nav = page.getByTestId('dg-nav');
    await expect(nav).toContainText('(Most Recent)');
    await page.getByRole('button', { name: 'Older voltage alarm' }).click();
    await expect(nav).toContainText(/Alarm 2 of \d+/);
  });

  test('two transformers draw two branches', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(TWO);
    await expect(page.getByTestId('dg-transformer-xfmr')).toBeVisible();
    await expect(page.getByTestId('dg-transformer-xfmr2')).toBeVisible();
    await expect(page.getByTestId('dg-supply-utility')).toHaveCount(1);
    await expect(page.locator('.dg-meter[data-device]')).toHaveCount(11);
  });

  test('zoom: opens on "Fit", steps by button and by keyboard, is not printed', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(PAGE);
    const svg = page.getByRole('group', { name: 'One-line diagram' });
    await expect(page.getByRole('button', { name: 'Fit' })).toHaveAttribute('aria-pressed', 'true');
    // on a laptop "Fit" stops at the smallest scale: a plate 144 px wide, the compact look
    await expect(svg).toHaveAttribute('data-plate', 'compact');
    const scale = () =>
      svg.evaluate(
        (el: SVGSVGElement) => el.getBoundingClientRect().width / el.viewBox.baseVal.width,
      );
    expect(await scale()).toBeCloseTo(0.6, 2);
    await page.getByRole('button', { name: '100%' }).click();
    await expect(svg).toHaveAttribute('data-plate', 'diagram');
    expect(await scale()).toBeCloseTo(1, 2);
    await page.getByRole('region', { name: /plus and minus keys zoom/ }).focus();
    await page.keyboard.press('+');
    await page.keyboard.press('+');
    await expect(svg).toHaveAttribute('data-plate', 'full');
    await page.keyboard.press('-');
    expect(await scale()).toBeCloseTo(1.25, 2);
    await page.keyboard.press('0');
    expect(await scale()).toBeCloseTo(1, 2);
    // the buttons themselves work from the keyboard
    await page.getByRole('button', { name: 'Zoom out' }).focus();
    await page.keyboard.press('Enter');
    expect(await scale()).toBeCloseTo(0.8, 2);
    await page.emulateMedia({ media: 'print' });
    await expect(page.locator('.dg-zoom')).toBeHidden();
    await expect(svg).toBeVisible();
  });

  for (const [what, url] of [
    ['one transformer', PAGE],
    ['two transformers', TWO],
  ] as const) {
    test(`the status words outside the plates keep clear of everything, ${what}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1366, height: 768 });
      await page.goto(url);
      const svg = page.getByRole('group', { name: 'One-line diagram' });
      await expect(svg.locator('.dg-status').first()).toBeVisible();
      /** The font the status is written in, and every status that breaks a rule, from the boxes on screen. */
      const read = () =>
        svg.evaluate((el: SVGSVGElement) => {
          const drawing = el.getBoundingClientRect();
          const plates = [...el.querySelectorAll('.dg-meter .dg-hit')];
          const texts = [...el.querySelectorAll('text.dg-t')];
          const statuses = texts.filter((t) => t.classList.contains('dg-status'));
          const meets = (a: DOMRect, b: DOMRect) =>
            Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 &&
            Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;
          /** The box of the letters themselves: an SVG text's box also has the font's empty room above and below. */
          const canvas = document.createElement('canvas').getContext('2d')!;
          const ink = (t: Element) => {
            const f = getComputedStyle(t);
            canvas.font = `${f.fontWeight} ${f.fontSize} ${f.fontFamily}`;
            const m = canvas.measureText(t.textContent!);
            const at = (t as SVGTextElement).getScreenCTM()!;
            const base = at.f + at.d * Number(t.getAttribute('y'));
            const box = t.getBoundingClientRect();
            const top = base - at.d * m.actualBoundingBoxAscent;
            const bottom = base + at.d * m.actualBoundingBoxDescent;
            return new DOMRect(box.x, top, box.width, bottom - top);
          };
          const faults: string[] = [];
          let beside = 0;
          for (const s of statuses) {
            const box = ink(s);
            const words = s.textContent!;
            const own = s.parentElement!.querySelector('.dg-hit')!.getBoundingClientRect();
            // beside a main meter the status has the room up to the end of its branch, under a plate the plate's
            if (s.getAttribute('text-anchor') === 'start') {
              beside += 1;
              if (box.right > drawing.right + 0.5) faults.push(`${words}: leaves the drawing`);
            } else if (box.width > own.width + 0.5) faults.push(`${words}: wider than its plate`);
            if (plates.some((p) => meets(box, p.getBoundingClientRect())))
              faults.push(`${words}: over a plate`);
            for (const other of texts)
              if (other !== s && meets(box, ink(other)))
                faults.push(`${words}: over "${other.textContent}"`);
          }
          const fonts = statuses.map((s) => {
            const f = getComputedStyle(s);
            return `${f.fontFamily} | ${f.fontWeight} | ${f.fontSize}`;
          });
          return {
            fonts: [...new Set(fonts)],
            size: el.style.getPropertyValue('--dg-name'),
            below: statuses.length - beside,
            beside,
            faults,
          };
        });
      for (const zoom of ['Fit', '100%']) {
        await page.getByRole('button', { name: zoom }).click();
        await expect(svg).toHaveAttribute('data-plate', zoom === 'Fit' ? 'compact' : 'diagram');
        for (const media of ['screen', 'print'] as const) {
          await page.emulateMedia({ media });
          const got = await read();
          // the font the status is measured in before it is written (fitStatus)
          expect(got.fonts).toEqual([`"Segoe UI", Arial, sans-serif | 600 | ${got.size}`]);
          expect(got.below, `${zoom} ${media}`).toBeGreaterThan(0);
          expect(got.beside, `${zoom} ${media}`).toBeGreaterThan(0);
          expect(got.faults, `${zoom} ${media}`).toEqual([]);
        }
        await page.emulateMedia({ media: 'screen' });
      }
    });
  }

  /**
   * Whether the plate stands inside what the card shows of the diagram. A plate that is wider than the card
   * (a phone, zoomed in) cannot: it has to show its start and fill the card.
   */
  const inView = (hit: Locator) =>
    hit.evaluate((el) => {
      const a = el.closest('.dg-area')!;
      const view = a.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      const along = (lo: number, hi: number, size: number) =>
        hi - lo > size ? Math.abs(lo) <= 1 : lo >= -0.5 && hi <= size + 0.5;
      return (
        along(r.left - view.left, r.right - view.left, a.clientWidth) &&
        along(r.top - view.top, r.bottom - view.top, a.clientHeight)
      );
    });

  for (const [w, h] of [
    [1366, 768],
    [390, 844],
  ] as const) {
    test(`at ${w}px "100%" keeps the main meter in view`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      await page.goto(PAGE);
      const main = page.locator('.dg-meter[data-device="m01"] .dg-hit');
      await expect(main).toBeVisible();
      await expect.poll(() => inView(main)).toBe(true);
      await page.getByRole('button', { name: '100%' }).click();
      await expect.poll(() => inView(main)).toBe(true);
    });

    test(`at ${w}px a zoom by keys keeps the focused plate in view`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      await page.goto(PAGE);
      // the last plate of the drawing: far to the right of the middle
      const hit = page.locator('.dg-meter[data-device] .dg-hit').last();
      await hit.focus();
      await expect.poll(() => inView(hit)).toBe(true);
      for (const key of ['+', '+', '+', '+', '-', '-', '0']) {
        await page.keyboard.press(key);
        expect(await inView(hit), key).toBe(true);
      }
    });
  }

  test('a zoom keeps the middle of the card, and the top at the top', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(PAGE);
    const svg = page.getByRole('group', { name: 'One-line diagram' });
    await page.getByRole('button', { name: '100%' }).click();
    await expect(svg).toHaveAttribute('data-plate', 'diagram');
    const area = page.getByRole('region', { name: /plus and minus keys zoom/ });
    await area.evaluate((el) => (el.scrollLeft = 300));
    /** The point of the drawing, in its own units, under the middle of the card's upper edge. */
    const middle = () =>
      area.evaluate((a) => {
        const el = a.querySelector<SVGSVGElement>('.dg-svg > svg')!;
        const d = el.getBoundingClientRect();
        const scale = d.width / el.viewBox.baseVal.width;
        const x = a.getBoundingClientRect().left + a.clientWidth / 2;
        return { u: (x - d.left) / scale, top: a.scrollTop };
      });
    const before = await middle();
    for (const name of ['Zoom in', 'Zoom in', 'Zoom out']) {
      await page.getByRole('button', { name }).click();
      const now = await middle();
      expect(Math.abs(now.u - before.u), name).toBeLessThan(3);
      expect(now.top, name).toBe(0);
    }
  });

  test('a plate with the red ring of the voltage navigator shows the keyboard focus too', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(PAGE);
    const lit = page.locator('.dg-meter.hl');
    await expect(lit).toHaveCount(1);
    const style = (meter: Locator, part: string) =>
      meter.locator(part).evaluate((el) => {
        const f = getComputedStyle(el);
        return { stroke: f.stroke, width: f.strokeWidth, pulse: f.animationName };
      });
    const red = await style(lit, '.dg-ring');
    expect(red).toMatchObject({ width: '3px', pulse: 'dgpulse' });
    const other = page.locator('.dg-meter[data-device]:not(.hl)').first();
    await other.locator('.dg-hit').focus();
    const focus = await style(other, '.dg-ring');
    expect(focus.stroke).not.toBe(red.stroke);
    await lit.locator('.dg-hit').focus();
    // the ring is the focus ring of every plate, and the red one is still there, at the plate's edge
    expect(await style(lit, '.dg-ring')).toEqual(focus);
    expect(await style(lit, '.dg-hit')).toEqual(red);
    await lit.locator('.dg-hit').blur();
    expect(await style(lit, '.dg-ring')).toEqual(red);
  });

  for (const width of [1366, 390]) {
    test(`at ${width}px the diagram scrolls inside its card, never the page`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await page.goto(PAGE);
      await expect(page.getByRole('group', { name: 'One-line diagram' })).toBeVisible();
      for (let i = 0; i < 5; i += 1) await page.getByRole('button', { name: 'Zoom in' }).click();
      const over = await page.evaluate(() => {
        const area = document.querySelector('.dg-area')!;
        return {
          page: document.documentElement.scrollWidth - window.innerWidth,
          card: area.scrollWidth - area.clientWidth,
        };
      });
      expect(over.page).toBeLessThanOrEqual(0);
      expect(over.card).toBeGreaterThan(0);
    });
  }

  for (const [w, h] of [
    [1366, 768],
    [390, 844],
  ] as const) {
    test(`has no axe violations at ${w}px`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      await page.goto(PAGE);
      await expect(page.getByRole('group', { name: 'One-line diagram' })).toBeVisible();
      const res = await new AxeBuilder({ page })
        .include('.dg-ref')
        .disableRules(['color-contrast'])
        .analyze();
      expect(res.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
      // contrast is checked on the whole card too (SVG text included)
      const contrast = await new AxeBuilder({ page })
        .include('.dg-ref')
        .withRules(['color-contrast'])
        .analyze();
      expect(contrast.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
    });
  }
});
