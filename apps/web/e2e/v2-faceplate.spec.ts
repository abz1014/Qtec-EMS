import { expect, test } from '@playwright/test';

// The faceplate practice page: what jsdom cannot check, with the real boxes and fonts of the browser.
test('faceplate practice page: nothing on a plate runs over anything else', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/__fidelity/faceplate?ui=v2');
  await expect(page.getByTestId('fp-diagram-200').getByTestId('faceplate').first()).toBeAttached();
  // the plate's font is loaded only when something asks for it
  const saira = await page.evaluate(async () => {
    const faces = await document.fonts.load('600 20px Saira');
    await document.fonts.ready;
    return faces.map((f) => f.status);
  });
  expect(saira).toEqual(['loaded']);

  const { plates, outside, faults } = await page.evaluate(() => {
    const faults: string[] = [];
    let plates = 0;
    let outside = 0;
    const box = (e: Element) => e.getBoundingClientRect();
    const overlap = (a: DOMRect, b: DOMRect) =>
      a.left < b.right - 0.5 &&
      b.left < a.right - 0.5 &&
      a.top < b.bottom - 0.5 &&
      b.top < a.bottom - 0.5;
    const within = (a: DOMRect, b: DOMRect) =>
      a.left >= b.left - 0.5 &&
      a.right <= b.right + 0.5 &&
      a.top >= b.top - 0.5 &&
      a.bottom <= b.bottom + 0.5;

    for (const section of document.querySelectorAll('[data-testid^="fp-"]')) {
      for (const figure of section.querySelectorAll('figure')) {
        const at = `${section.getAttribute('data-testid')} / ${figure.querySelector('figcaption')!.textContent}`;
        const fault = (what: string) => faults.push(`${at}: ${what}`);
        const plate = figure.querySelector('[data-testid="faceplate"]')!;
        const one = (sel: string) => plate.querySelector(sel);
        const all = (sel: string) => [...plate.querySelectorAll(sel)];
        plates++;

        const name = one('[data-part="name"]') as SVGTextElement;
        const clipId = /#([^")]+)/.exec(name.getAttribute('clip-path')!)![1]!;
        const clip = figure.querySelector(`[id="${clipId}"] rect`)!;
        // the clip is in the units of the text
        const ctm = name.getScreenCTM()!;
        const clipRight =
          ctm.e + ctm.a * (Number(clip.getAttribute('x')) + Number(clip.getAttribute('width')));
        const lamp = box(one('[data-part="lamp"]')!);
        if (box(name).right > clipRight + 0.5) fault('name is cut by its clip');
        if (box(name).right > lamp.left) fault('name runs into the lamp');

        const status = one('[data-part="status"]');
        if (status) {
          if (overlap(box(status), box(name))) fault('status runs into the name');
          if (box(status).right > lamp.left + 0.5) fault('status runs into the lamp');
        }

        const marks = all('[data-part="icon"] svg, [data-part="badge"]').map(box);
        if (marks.length === 2 && overlap(marks[0]!, marks[1]!)) fault('icon and badge overlap');
        if (marks.some((m) => overlap(m, box(name)))) fault('icon or badge overlaps the name');

        const digitPanels = all('[data-part="digit-panel"]').map(box);
        const digits = all('[data-row], use');
        for (const d of digits) {
          if (!digitPanels.some((p) => within(box(d), p))) fault('digits leave the dark panel');
        }

        // the compact plate has no light panel: its label stands on the case
        const lightPanels = all('[data-part="label-panel"]').map(box);
        if (lightPanels.length > 0) {
          for (const t of all('[data-unit], [data-part="energy-label"]')) {
            const b = box(t);
            // the line box of a text is taller than its letters: only its sides count
            const inside = lightPanels.some(
              (p) =>
                b.left >= p.left - 0.5 &&
                b.right <= p.right + 0.5 &&
                (b.top + b.bottom) / 2 > p.top &&
                (b.top + b.bottom) / 2 < p.bottom,
            );
            if (!inside) fault(`"${t.textContent}" leaves the light panel`);
          }
        }

        const under = figure.querySelector('[data-part="outside-status"]');
        if (under) {
          outside++;
          const range = document.createRange();
          range.selectNodeContents(under);
          const svg = box(figure.querySelector('svg')!);
          const text = range.getBoundingClientRect();
          if (text.width > svg.width + 0.5) {
            fault(`status "${under.textContent}" is wider than the plate (${text.width})`);
          }
        }
      }
    }
    return { plates, outside, faults };
  });

  // four sections of the same states; a guard against a selector that finds nothing
  expect(plates).toBeGreaterThan(130);
  expect(plates % 4).toBe(0);
  expect(outside).toBeGreaterThan(50);
  expect(faults, faults.join('\n')).toEqual([]);
});
