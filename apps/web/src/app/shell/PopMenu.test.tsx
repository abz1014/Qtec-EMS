import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { PopMenu } from './PopMenu';

function setup() {
  const pick = vi.fn();
  render(
    <PopMenu
      label="More"
      triggerClass="t"
      trigger="x"
      items={[
        { label: 'One', onClick: pick },
        { label: 'Off', disabled: true },
        { label: 'Two' },
        { label: 'Three' },
      ]}
    />,
  );
  const trigger = screen.getByRole('button', { name: 'More' });
  fireEvent.click(trigger);
  return { trigger, pick, menu: screen.getByRole('menu') };
}

describe('PopMenu keyboard', () => {
  it('opens with focus on the first enabled item and roves with arrows, Home and End', () => {
    const { menu } = setup();
    const items = ['One', 'Two', 'Three'].map((n) => screen.getByRole('menuitem', { name: n }));
    expect(items[0]).toHaveFocus();
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(items[1]).toHaveFocus(); // the disabled item is skipped
    fireEvent.keyDown(menu, { key: 'End' });
    expect(items[2]).toHaveFocus();
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(items[0]).toHaveFocus(); // wraps
    fireEvent.keyDown(menu, { key: 'ArrowUp' });
    expect(items[2]).toHaveFocus();
    fireEvent.keyDown(menu, { key: 'Home' });
    expect(items[0]).toHaveFocus();
  });

  it('Escape closes and returns focus to the trigger', () => {
    const { trigger, menu } = setup();
    fireEvent.keyDown(menu, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(trigger).toHaveFocus();
  });

  it('choosing an item closes, runs it and returns focus to the trigger', () => {
    const { trigger, pick } = setup();
    fireEvent.click(screen.getByRole('menuitem', { name: 'One' }));
    expect(pick).toHaveBeenCalledOnce();
    expect(screen.queryByRole('menu')).toBeNull();
    expect(trigger).toHaveFocus();
  });

  it('Tab closes the menu', () => {
    const { menu } = setup();
    fireEvent.keyDown(menu, { key: 'Tab' });
    expect(screen.queryByRole('menu')).toBeNull();
  });
});
