import type { Locator } from '@playwright/test';

/**
 * The owner's meter (sld-handoff `Meter.tsx`): 1036 units across, shown 128 wide. Inside it the letters are the
 * drawing's own, so no least size in px holds for them: each keeps the drawing's share of the plate's width, so
 * that nobody makes one part larger or smaller than the others. The 9 px rule holds for the letters outside.
 */
/**
 * The sizes in the drawing's units. The name and the status word take the most their room allows, as [least, most].
 * The owner's swap: the letter has the large size and the unit the small one, in brackets. The only note is the
 * warning "Shift, partial".
 */
export const OWNER = {
  across: 1036,
  width: 128,
  height: 85,
  name: [53, 91.3],
  live: [32, 55.1],
  letter: 93.7,
  unit: 60,
  note: 49.1,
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
      const hold = (what: string, got: number, want: number | readonly number[]) => {
        const [least, most] = typeof want === 'number' ? [want, want] : [want[0]!, want[1]!];
        if (got < least * 0.99 || got > most * 1.01)
          faults.push(`${id}: ${what} is ${got.toFixed(1)} units, not ${least} to ${most}`);
      };
      hold('the plate, high', units(plate.height), (d.height / d.width) * d.across);
      let texts = 0;
      let notes = 0;
      let badges = 0;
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
        const words = t.textContent!;
        if (t.hasAttribute('data-unit') && !/^\((kW|A|kWh|MW|kA|MWh)\)$/.test(words))
          faults.push(`${id}: the unit "${words}" is not in brackets`);
        if (part === 'energy-label') {
          notes += 1;
          if (words !== 'Shift, partial') faults.push(`${id}: the note "${words}"`);
        }
        if (t.closest('[data-part="badge"]')) badges += 1;
        texts += 1;
      }
      // the name, the word, three letters and three units; with them the warning, and an alarm's letter
      if (texts !== 8 + notes + badges || notes > 1 || badges > 1)
        faults.push(`${id}: ${texts} texts, ${notes} notes, ${badges} badges`);
      const cells = [...m.querySelectorAll('.fp use')];
      if (cells.length !== 3) faults.push(`${id}: ${cells.length} rows of digits`);
      for (const c of cells) hold('a digit', units(c.getBoundingClientRect().height), d.digit);
    }
    return faults;
  }, OWNER);
