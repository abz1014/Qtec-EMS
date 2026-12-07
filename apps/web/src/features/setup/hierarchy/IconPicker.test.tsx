import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { HierarchyIcon } from '@qtech-ems/contracts';
import { IconPicker } from './HierarchyPage';

describe('IconPicker', () => {
  it('an unknown stored icon checks no option and leaves the first one focusable', () => {
    render(
      <IconPicker
        value={'sparkle' as unknown as HierarchyIcon}
        disabled={false}
        onChange={vi.fn()}
      />,
    );
    const radios = screen.getAllByRole('radio');
    expect(radios.filter((r) => r.getAttribute('aria-checked') === 'true')).toHaveLength(0);
    expect(radios.map((r) => r.tabIndex)).toEqual([0, ...radios.slice(1).map(() => -1)]);
  });
  it('a known value is checked and is the only tab stop; Default is checked for none', () => {
    const onChange = vi.fn();
    const { rerender } = render(<IconPicker value="fan" disabled={false} onChange={onChange} />);
    expect(screen.getByRole('radio', { name: 'Fan' })).toHaveAttribute('tabindex', '0');
    expect(screen.getAllByRole('radio').filter((r) => r.tabIndex === 0)).toHaveLength(1);
    fireEvent.keyDown(screen.getByRole('radio', { name: 'Fan' }), { key: 'ArrowRight' });
    expect(onChange).toHaveBeenCalledWith('pump');
    rerender(<IconPicker value={undefined} disabled={false} onChange={onChange} />);
    expect(screen.getByRole('radio', { name: 'Default' })).toBeChecked();
  });
});
