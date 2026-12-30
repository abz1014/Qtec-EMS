import type { Locator } from '@playwright/test';

/**
 * The owner's meter (sld-handoff `Meter.tsx`): 1036 units across, shown 128 wide. Inside it the letters are the
 * drawing's own, so no least size in px holds for them: each keeps the drawing's share of the plate's width, so
 * that nobody makes one part larger or smaller than the others. The 9 px rule holds for the letters outside.
 */
/** The four word sizes, the only ones a version of the meter has changed: set them here, as OwnerMeter has them. */
const WORDS = { name: 53, live: 32, unit: 48, note: 33 } as const;

export const OWNER = {
  across: 1036,
  width: 128,
  height: 85,
  ...WORDS,
  letter: 60,
  badge: 72,
  digit: 92,
} as const;

/** Every part of every meter of the drawing that is not at the drawing's proportion; an empty list when all are. */
export const proportions = (svg: Locator) =>
  svg.evaluate((el, d) => {
    const faults: string[] = [];
    for (const m of el.querySelectorAll('.dg-meter[data-device]')) {
      const id = m.getAttribute('data-device')!;
      const plate = m.querySelector('.dg-hit')!.getBoundingClientRect();
      /** A length on screen in the drawing's units. */
      const units = (px: number) => (px / plate.width) * d.across;
      const hold = (what: string, got: number, want: number) => {
        if (Math.abs(got - want) > want * 0.01)
          faults.push(`${id}: ${what} is ${got.toFixed(1)} units, not ${want}`);
      };
      hold('the plate, high', units(plate.height), (d.height / d.width) * d.across);
      let texts = 0;
      for (const t of m.querySelectorAll<SVGTextElement>('.fp text')) {
        const part = t.getAttribute('data-part');
        const want =
          part === 'name'
            ? d.name
            : part === 'live'
              ? d.live
              : part === 'energy-label'
                ? d.note
                : t.hasAttribute('data-unit')
                  ? d.unit
                  : t.closest('[data-part="badge"]')
                    ? d.badge
                    : /^[PIE]$/.test(t.textContent!)
                      ? d.letter
                      : 0;
        if (!want) faults.push(`${id}: a text the drawing does not have, "${t.textContent}"`);
        else
          hold(
            `"${t.textContent}"`,
            units(parseFloat(getComputedStyle(t).fontSize) * t.getScreenCTM()!.a),
            want,
          );
        texts += 1;
      }
      // the name, the word, three letters, three units and the note
      if (texts < 9) faults.push(`${id}: only ${texts} texts`);
      const cells = [...m.querySelectorAll('.fp use')];
      if (cells.length !== 3) faults.push(`${id}: ${cells.length} rows of digits`);
      for (const c of cells) hold('a digit', units(c.getBoundingClientRect().height), d.digit);
    }
    return faults;
  }, OWNER);
