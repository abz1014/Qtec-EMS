import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { RatingField } from './HierarchyPage';

const setup = (value: number | undefined) => {
  const onChange = vi.fn();
  const onValidity = vi.fn();
  const ui = (v: number | undefined, syncKey = 0) => (
    <RatingField
      id="tx-kva"
      label="Rating (kVA)"
      value={v}
      readOnly={false}
      onChange={onChange}
      onValidity={onValidity}
      syncKey={syncKey}
    />
  );
  const r = render(ui(value));
  return {
    ...r,
    onChange,
    onValidity,
    rerenderWith: (v: number | undefined, syncKey = 0) => r.rerender(ui(v, syncKey)),
  };
};

describe('RatingField', () => {
  it('reports bad text as invalid and never as a value', () => {
    const { onChange, onValidity } = setup(1600);
    fireEvent.change(screen.getByLabelText('Rating (kVA)'), { target: { value: '12x' } });
    expect(onChange).not.toHaveBeenCalled();
    expect(onValidity).toHaveBeenLastCalledWith('tx-kva', true);
    fireEvent.change(screen.getByLabelText('Rating (kVA)'), { target: { value: '12' } });
    expect(onChange).toHaveBeenLastCalledWith(12);
    expect(onValidity).toHaveBeenLastCalledWith('tx-kva', false);
  });

  it('keeps a half-typed decimal while the value echoes back', () => {
    const { rerenderWith } = setup(undefined);
    fireEvent.change(screen.getByLabelText('Rating (kVA)'), { target: { value: '12.' } });
    rerenderWith(12); // the page stores the number
    expect(screen.getByLabelText('Rating (kVA)')).toHaveValue('12.');
  });

  it('resyncs the text when the value changes from outside (import, take theirs, restore)', () => {
    const { rerenderWith, onValidity } = setup(1600);
    fireEvent.change(screen.getByLabelText('Rating (kVA)'), { target: { value: '12x' } });
    rerenderWith(500); // imported value
    expect(screen.getByLabelText('Rating (kVA)')).toHaveValue('500');
    expect(onValidity).toHaveBeenLastCalledWith('tx-kva', false);
    rerenderWith(undefined);
    expect(screen.getByLabelText('Rating (kVA)')).toHaveValue('');
  });

  it('shows the restored number when a restore brings back the same value (bad text is dropped)', () => {
    const { rerenderWith, onValidity } = setup(1600);
    fireEvent.change(screen.getByLabelText('Rating (kVA)'), { target: { value: '12x' } });
    expect(onValidity).toHaveBeenLastCalledWith('tx-kva', true);
    rerenderWith(1600, 1); // the page replaced the tree with the stored one (same number)
    expect(screen.getByLabelText('Rating (kVA)')).toHaveValue('1600');
    expect(onValidity).toHaveBeenLastCalledWith('tx-kva', false);
  });

  it('drops its invalid mark when it goes away', () => {
    const { unmount, onValidity } = setup(1600);
    fireEvent.change(screen.getByLabelText('Rating (kVA)'), { target: { value: 'abc' } });
    unmount();
    expect(onValidity).toHaveBeenLastCalledWith('tx-kva', false);
  });
});
