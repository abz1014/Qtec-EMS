import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Menu } from './Menu';

const items = [{ id: 'a', label: 'Do it', onSelect: vi.fn() }];
const open = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

describe('Menu (L5.1)', () => {
  it('closes on a click outside it, but not on a click inside', () => {
    render(
      <div>
        <Menu label="First" items={items} />
        <p>elsewhere</p>
      </div>,
    );
    open('First');
    fireEvent.mouseDown(screen.getByRole('menu'));
    expect(screen.getByRole('menu')).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByText('elsewhere'));
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('closes on a click outside even when that element stops the event (capture phase)', () => {
    render(
      <div>
        <Menu label="First" items={items} />
        <p onMouseDown={(e) => e.stopPropagation()}>elsewhere</p>
      </div>,
    );
    open('First');
    fireEvent.mouseDown(screen.getByText('elsewhere'));
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('Escape on an item closes it once and returns the focus to the trigger', () => {
    render(<Menu label="First" items={items} />);
    open('First');
    fireEvent.keyDown(screen.getByRole('menuitem'), { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.getByRole('button', { name: 'First' })).toHaveFocus();
  });

  it('closes on Escape wherever the focus is, and gives the focus back to the trigger', () => {
    render(<Menu label="First" items={items} />);
    open('First');
    (document.activeElement as HTMLElement).blur();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.getByRole('button', { name: 'First' })).toHaveFocus();
  });

  it('keeps one menu open at a time', () => {
    render(
      <div>
        <Menu label="First" items={items} />
        <Menu label="Second" items={items} />
      </div>,
    );
    open('First');
    open('Second');
    expect(screen.getAllByRole('menu')).toHaveLength(1);
    expect(screen.getByRole('menu')).toHaveAccessibleName('Second');
  });

  it('opens upward when it would pass the bottom of .alarms-scroll and there is room above', () => {
    const rect = (top: number, bottom: number) =>
      ({ top, bottom, height: bottom - top, left: 0, right: 0, width: 0 }) as DOMRect;
    const spy = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      if (this.classList.contains('alarms-scroll')) return rect(0, 300);
      if (this.getAttribute('role') === 'menu') return rect(290, 340);
      return rect(266, 290);
    });
    try {
      render(
        <div className="alarms-scroll">
          <Menu label="Row" items={items} />
        </div>,
      );
      open('Row');
      expect(screen.getByRole('menu')).toHaveClass('up');
    } finally {
      spy.mockRestore();
    }
  });

  it('stays below when it fits', () => {
    render(
      <div className="alarms-scroll">
        <Menu label="Row" items={items} />
      </div>,
    );
    open('Row');
    expect(screen.getByRole('menu')).not.toHaveClass('up');
  });
});
