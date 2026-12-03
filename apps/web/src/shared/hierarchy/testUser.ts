import { fireEvent } from '@testing-library/react';

/** Minimal stand-in for user-event (not a dependency): keyboard events on the focused element. */
export function setupUser() {
  const active = () => document.activeElement as HTMLElement;
  const key = (k: string) => {
    const el = active();
    if (fireEvent.keyDown(el, { key: k })) fireEvent.keyUp(el, { key: k });
  };
  return {
    keyboard(seq: string) {
      for (const m of seq.matchAll(/\{(\w+)\}|(.)/g)) key(m[1] ?? m[2]!);
    },
    click(el: Element) {
      fireEvent.click(el);
    },
    type(el: Element, text: string) {
      (el as HTMLInputElement).focus();
      fireEvent.change(el, { target: { value: text } });
    },
    clear(el: Element) {
      fireEvent.change(el, { target: { value: '' } });
    },
    /** Focus the n-th tabbable element in DOM order (roving tabindex aware). */
    tab(n = 1) {
      const all = [
        ...document.querySelectorAll<HTMLElement>(
          'input, button:not([tabindex="-1"]), [tabindex="0"]',
        ),
      ];
      const cur = all.indexOf(active());
      all[cur + n]?.focus();
    },
  };
}
