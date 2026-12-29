import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator } from '@playwright/test';
import { freezeMockupClock } from './support/clock';

// G1: the redesign one-line diagram (fixture mode: the mockup's plant, deterministic live values).
const PAGE = '/diagrams/one-line?fixture=mockup&ui=v2';
const TWO = `${PAGE}&fixtureTransformers=2`;

/** The hover texts that carry the values the drawing no longer writes. */
function hoverTexts(svg: Locator) {
  return svg.evaluate((el) => {
    /** The <title> a pointer over this element would show: its own, else that of the nearest group around it. */
    const over = (e: Element | null): string => {
      for (let n = e; n && n !== el; n = n.parentElement) {
        const t = n.querySelector(':scope > title');
        if (t) return t.textContent ?? '';
      }
      return '';
    };
    return {
      supply: over(el.querySelector('[data-testid^="dg-supply-"] text')),
      transformer: over(el.querySelector('[data-testid^="dg-transformer-"] circle')),
      // the main buses and the areas' buses (an area with one drop has its hover line on the wire)
      buses: [...el.querySelectorAll('[data-testid^="dg-bus-"] > path.dg-over')].map(over),
      areaBuses: [...el.querySelectorAll('[data-testid^="dg-gv-"] > path.dg-over')].map(over),
      areas: [...el.querySelectorAll('text.dg-gn')].map(over),
    };
  });
}

/**
 * What lies where on screen: every plate's rows, every pair of things that overlap, every value written outside
 * a plate, and the smallest letter on a plate in px.
 */
function read(svg: Locator) {
  return svg.evaluate((el: SVGSVGElement) => {
    const canvas = document.createElement('canvas').getContext('2d')!;
    const words = (t: Element) => {
      const c = t.cloneNode(true) as Element;
      c.querySelectorAll('title').forEach((x) => x.remove());
      return (c.textContent ?? '').trim();
    };
    /** The box of the letters themselves, one line at a time. */
    const ink = (t: SVGTextContentElement) => {
      const f = getComputedStyle(t);
      canvas.font = `${f.fontWeight} ${f.fontSize} ${f.fontFamily}`;
      const m = canvas.measureText(words(t));
      const at = t.getScreenCTM()!;
      const base = at.f + at.d * t.getStartPositionOfChar(0).y;
      const box = t.getBoundingClientRect();
      const top = base - at.d * m.actualBoundingBoxAscent;
      return new DOMRect(box.x, top, box.width, base + at.d * m.actualBoundingBoxDescent - top);
    };
    type Thing = { kind: 'plate' | 'breaker' | 'symbol' | 'words'; name: string; box: DOMRect };
    const things: Thing[] = [];
    const add = (kind: Thing['kind'], name: string, box: DOMRect) =>
      things.push({ kind, name, box });
    const rows: string[] = [];
    const meters = [...el.querySelectorAll('.dg-meter[data-device]')];
    for (const m of meters) {
      const id = m.getAttribute('data-device')!;
      add('plate', `plate ${id}`, m.querySelector('.dg-hit')!.getBoundingClientRect());
      const got = [...m.querySelectorAll('path[data-row]')].map((p) => p.getAttribute('data-row'));
      if (got.join() !== 'p,i,e') rows.push(`${id}: ${got.join() || 'no row'}`);
    }
    for (const b of el.querySelectorAll('path.dg-zig'))
      add('breaker', `breaker at ${b.getAttribute('d')}`, b.getBoundingClientRect());
    for (const s of el.querySelectorAll('[data-testid^="dg-supply-"] svg'))
      add('symbol', 'supply symbol', s.getBoundingClientRect());
    for (const g of el.querySelectorAll('[data-testid^="dg-transformer-"]')) {
      const c = [...g.querySelectorAll('circle')].map((x) => x.getBoundingClientRect());
      const left = Math.min(...c.map((r) => r.left));
      const top = Math.min(...c.map((r) => r.top));
      const right = Math.max(...c.map((r) => r.right));
      const bottom = Math.max(...c.map((r) => r.bottom));
      add('symbol', 'transformer symbol', new DOMRect(left, top, right - left, bottom - top));
    }
    for (const t of el.querySelectorAll('.dg-trend rect'))
      add('symbol', 'voltage arrow', t.getBoundingClientRect());
    const values: string[] = [];
    for (const t of el.querySelectorAll('text')) {
      if (t.closest('.fp') || !words(t)) continue;
      if (/\d[\d,.]*\s*(kW|kVA|V|°C)(?![A-Za-z])/.test(words(t)) || words(t).startsWith('—'))
        values.push(words(t));
      const lines = [...t.querySelectorAll('tspan')];
      for (const line of lines.length ? lines : [t])
        if (words(line)) add('words', `"${words(line)}"`, ink(line));
    }
    const meets = (a: DOMRect, b: DOMRect) =>
      Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 &&
      Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;
    const faults: string[] = [];
    for (const [i, a] of things.entries())
      for (const b of things.slice(i + 1))
        if (meets(a.box, b.box)) faults.push(`${a.name} over ${b.name}`);
    const letters = [...el.querySelectorAll<SVGTextElement>('.fp text')]
      .filter((t) => words(t))
      .map((t) => parseFloat(getComputedStyle(t).fontSize) * t.getScreenCTM()!.d);
    const kinds = { plate: 0, breaker: 0, symbol: 0, words: 0 };
    for (const t of things) kinds[t.kind] += 1;
    return { plates: meters.length, rows, kinds, faults, values, letter: Math.min(...letters) };
  });
}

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
    // no value is written beside a symbol, a bus or an area: each one is in the hover text of its own thing
    const titles = await hoverTexts(svg);
    expect(titles.supply).toMatch(/\d\.\d kW/);
    expect(titles.supply).toMatch(/\d °C/);
    // the fixture's transformer has no rating: its hover text is its name alone
    expect(titles.transformer).toBe('Transformer 11/0.4 kV');
    expect(titles.buses.length).toBeGreaterThan(0);
    for (const t of titles.buses) expect(t).toMatch(/\d\.\d V/);
    expect(titles.areaBuses.length).toBeGreaterThan(0);
    for (const t of titles.areaBuses) expect(t).toMatch(/\d\.\d V|no meter online/);
    expect(titles.areaBuses.some((t) => /\d\.\d V/.test(t))).toBe(true);
    expect(titles.areas.length).toBeGreaterThan(0);
    for (const t of titles.areas) expect(t).toMatch(/\d\.\d kW|—/);
    expect(titles.areas.some((t) => /\d\.\d kW/.test(t))).toBe(true);
    // the pointer reaches each bus's hover line: most of its length is under no other drawing (the wires of
    // the drops below a bus cross it)
    const covered = await svg.evaluate((el) =>
      [...el.querySelectorAll('path.dg-over')]
        .filter((p) => {
          p.scrollIntoView({ block: 'center', inline: 'center' });
          const r = p.getBoundingClientRect();
          const at = (i: number) => {
            const x = r.width > r.height ? r.x + (r.width * i) / 10 : r.x + r.width / 2;
            const y = r.width > r.height ? r.y + r.height / 2 : r.y + (r.height * i) / 10;
            const hit = document.elementFromPoint(x, y);
            return !!hit && p.parentElement!.contains(hit);
          };
          return [1, 2, 3, 4, 5, 6, 7, 8, 9].filter(at).length < 5;
        })
        .map((p) => p.parentElement!.getAttribute('data-testid')),
    );
    expect(covered).toEqual([]);
    // retired meter (m12) is not drawn; the 11 live meters are
    await expect(svg.locator('.dg-meter[data-device]')).toHaveCount(11);
    await expect(svg.locator('.dg-meter[data-device="m12"]')).toHaveCount(0);
    await expect(page.locator('[data-testid^="dg-kw-"]').first()).toHaveText(/^\d[\d,]*\.\d kW$/);
    // the offline meter is drawn as such
    await expect(page.locator('.dg-meter.off')).toHaveCount(1);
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
    // on a laptop "Fit" stops at the smallest scale, where a plate still has its three rows
    await expect(svg).toHaveAttribute('data-plate', 'diagram');
    const scale = () =>
      svg.evaluate(
        (el: SVGSVGElement) => el.getBoundingClientRect().width / el.viewBox.baseVal.width,
      );
    expect(await scale()).toBeCloseTo(0.85, 2);
    await expect(page.getByRole('button', { name: 'Zoom out' })).toBeDisabled();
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
    expect(await scale()).toBeCloseTo(0.85, 2);
    // the steps of the buttons, up to the largest
    for (const step of [1, 1.25, 1.5, 2]) {
      await page.getByRole('button', { name: 'Zoom in' }).click();
      expect(await scale()).toBeCloseTo(step, 2);
    }
    await expect(page.getByRole('button', { name: 'Zoom in' })).toBeDisabled();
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
            // the size on screen: the drawing's 13 units times its scale
            px: Math.min(...statuses.map((s) => 13 * (s as SVGTextElement).getScreenCTM()!.d)),
            below: statuses.length - beside,
            beside,
            faults,
          };
        });
      for (const zoom of ['Fit', '100%']) {
        await page.getByRole('button', { name: zoom }).click();
        await expect(svg).toHaveAttribute('data-plate', 'diagram');
        for (const media of ['screen', 'print'] as const) {
          await page.emulateMedia({ media });
          const got = await read();
          // the font the status is measured in before it is written (fitStatus)
          expect(got.fonts).toEqual([`"Segoe UI", Arial, sans-serif | 600 | 13px`]);
          if (media === 'screen') expect(got.px, zoom).toBeGreaterThanOrEqual(11);
          expect(got.below, `${zoom} ${media}`).toBeGreaterThan(0);
          expect(got.beside, `${zoom} ${media}`).toBeGreaterThan(0);
          expect(got.faults, `${zoom} ${media}`).toEqual([]);
        }
        await page.emulateMedia({ media: 'screen' });
      }
    });
  }

  for (const [w, h] of [
    [1920, 1080],
    [1366, 768],
    [390, 844],
  ] as const) {
    for (const [what, url] of [
      ['one transformer', PAGE],
      ['two transformers', TWO],
    ] as const) {
      test(`at ${w}px every plate has its three rows and nothing lies over anything, ${what}`, async ({
        page,
      }) => {
        await page.setViewportSize({ width: w, height: h });
        await page.goto(url);
        const svg = page.getByRole('group', { name: 'One-line diagram' });
        await expect(svg.locator('.dg-meter[data-device]')).toHaveCount(11);
        await page.evaluate(() => document.fonts.ready);
        const scale = () =>
          svg.evaluate(
            (el: SVGSVGElement) => el.getBoundingClientRect().width / el.viewBox.baseVal.width,
          );
        for (const when of ['on opening', 'at the smallest zoom']) {
          if (when === 'at the smallest zoom') {
            const out = page.getByRole('button', { name: 'Zoom out' });
            for (let i = 0; i < 6 && (await out.isEnabled()); i += 1) await out.click();
            await expect(out).toBeDisabled();
            expect(await scale(), when).toBeCloseTo(0.85, 2);
          }
          expect(await scale(), when).toBeGreaterThanOrEqual(0.849);
          await expect(svg).toHaveAttribute('data-plate', /^(diagram|full)$/);
          const got = await read(svg);
          expect(got.plates, when).toBe(11);
          expect(got.rows, when).toEqual([]);
          expect(got.kinds, when).toEqual({
            plate: 11,
            breaker: expect.any(Number),
            symbol: expect.any(Number),
            words: expect.any(Number),
          });
          expect(got.kinds.breaker, when).toBeGreaterThanOrEqual(11);
          expect(got.kinds.symbol, when).toBeGreaterThanOrEqual(3);
          expect(got.kinds.words, when).toBeGreaterThanOrEqual(4);
          expect(got.faults, when).toEqual([]);
          expect(got.values, when).toEqual([]);
          await expect(svg.locator('.dg-field')).toHaveCount(0);
          test.info().annotations.push({
            type: 'smallest letter on a plate',
            description: `${what}, ${w}px ${when}: ${got.letter.toFixed(1)} px`,
          });
          console.log(
            `smallest letter on a plate, ${what}, ${w}px ${when}: ${got.letter.toFixed(1)} px at ${((await scale()) * 100).toFixed(0)} %`,
          );
        }
      });
    }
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
      // the alarms come after the drawing and make the navigator taller, the card under it shorter: first that
      await expect(page.locator('.dg-nav-who')).toBeVisible();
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
      // to the largest step
      const zoomIn = page.getByRole('button', { name: 'Zoom in' });
      for (let i = 0; i < 6 && (await zoomIn.isEnabled()); i += 1) await zoomIn.click();
      await expect(zoomIn).toBeDisabled();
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
