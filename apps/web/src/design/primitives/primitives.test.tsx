import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import {
  Button,
  Dialog,
  DisabledReason,
  EmptyState,
  Field,
  Menu,
  Panel,
  Pill,
  Segmented,
  Select,
  Skeleton,
  Tabs,
  TextInput,
  Tooltip,
} from './index';

describe('Panel / Pill / EmptyState / Skeleton', () => {
  it('Panel renders title, actions and body', () => {
    render(
      <Panel title="Power" actions={<span>act</span>}>
        body
      </Panel>,
    );
    expect(screen.getByRole('heading', { name: 'Power' })).toBeInTheDocument();
    expect(screen.getByText('act')).toBeInTheDocument();
    expect(screen.getByText('body')).toBeInTheDocument();
  });
  it('Pill with shape renders a shape plus text', () => {
    const { container } = render(
      <Pill tone="warn" shape>
        Stale
      </Pill>,
    );
    expect(container.querySelector('[data-shape="warn"]')).not.toBeNull();
    expect(screen.getByText('Stale')).toBeInTheDocument();
  });
  it('EmptyState shows title, description, action', () => {
    render(<EmptyState title="Nothing" description="Add one" action={<button>Add</button>} />);
    expect(screen.getByText('Nothing')).toBeInTheDocument();
    expect(screen.getByText('Add one')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add' })).toBeInTheDocument();
  });
  it('Skeleton is hidden from assistive tech', () => {
    render(<Skeleton />);
    expect(screen.getByTestId('skeleton')).toHaveAttribute('aria-hidden', 'true');
  });
});

describe('Button and DisabledReason', () => {
  it('fires onClick when enabled', () => {
    const f = vi.fn();
    render(<Button onClick={f}>Go</Button>);
    fireEvent.click(screen.getByRole('button', { name: 'Go' }));
    expect(f).toHaveBeenCalledOnce();
  });
  it('disabled with reason: stays focusable, does not fire, explains on focus via aria-describedby', () => {
    const f = vi.fn();
    render(
      <Button onClick={f} disabledReason="Needs Engineer role">
        Save
      </Button>,
    );
    const b = screen.getByRole('button', { name: 'Save' });
    expect(b).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(b);
    expect(f).not.toHaveBeenCalled();
    const tip = screen.getByRole('tooltip', { hidden: true });
    expect(tip).toHaveAttribute('hidden');
    fireEvent.focus(b);
    expect(screen.getByRole('tooltip')).toHaveTextContent('Needs Engineer role');
    expect(b.getAttribute('aria-describedby')).toBe(screen.getByRole('tooltip').id);
  });
  it('stableTree keeps the focused button (same element) when it goes from enabled to aria-disabled', () => {
    const { rerender } = render(
      <Button stableTree disabledReason="">
        Save
      </Button>,
    );
    const b = screen.getByRole('button', { name: 'Save' });
    b.focus();
    expect(document.activeElement).toBe(b);
    rerender(
      <Button stableTree disabledReason="Saving">
        Save
      </Button>,
    );
    expect(screen.getByRole('button', { name: 'Save' })).toBe(b);
    expect(b).toHaveAttribute('aria-disabled', 'true');
    expect(document.activeElement).toBe(b);
    rerender(
      <Button stableTree disabledReason="">
        Save
      </Button>,
    );
    expect(document.activeElement).toBe(b);
    expect(b).not.toHaveAttribute('aria-disabled');
  });
  it('shows reason on hover', () => {
    render(
      <DisabledReason reason="Read-only">
        <button>x</button>
      </DisabledReason>,
    );
    fireEvent.mouseEnter(screen.getByText('x').parentElement!);
    expect(screen.getByRole('tooltip')).toHaveTextContent('Read-only');
  });
  it('is transparent when no reason', () => {
    render(
      <DisabledReason>
        <button>x</button>
      </DisabledReason>,
    );
    expect(screen.queryByRole('tooltip', { hidden: true })).toBeNull();
  });
});

describe('Segmented', () => {
  it('selects an option', () => {
    const f = vi.fn();
    render(
      <Segmented
        aria-label="Period"
        value="day"
        onChange={f}
        options={[
          { value: 'day', label: 'Day' },
          { value: 'week', label: 'Week' },
        ]}
      />,
    );
    expect(screen.getByRole('radio', { name: 'Day' })).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(screen.getByRole('radio', { name: 'Week' }));
    expect(f).toHaveBeenCalledWith('week');
  });
});

function TabsHarness() {
  const [v, setV] = useState('a');
  return (
    <Tabs
      aria-label="t"
      value={v}
      onChange={setV}
      tabs={[
        { id: 'a', label: 'A', content: 'pa' },
        { id: 'b', label: 'B', content: 'pb' },
        { id: 'c', label: 'C', content: 'pc' },
      ]}
    />
  );
}

describe('Tabs keyboard', () => {
  it('uses roving tabindex and arrow/Home/End keys with wraparound', () => {
    render(<TabsHarness />);
    const a = screen.getByRole('tab', { name: 'A' });
    expect(a).toHaveAttribute('tabindex', '0');
    expect(screen.getByRole('tab', { name: 'B' })).toHaveAttribute('tabindex', '-1');
    fireEvent.keyDown(a, { key: 'ArrowRight' });
    const b = screen.getByRole('tab', { name: 'B' });
    expect(b).toHaveAttribute('aria-selected', 'true');
    expect(b).toHaveFocus();
    expect(screen.getByRole('tabpanel')).toHaveTextContent('pb');
    fireEvent.keyDown(b, { key: 'End' });
    expect(screen.getByRole('tab', { name: 'C' })).toHaveFocus();
    fireEvent.keyDown(screen.getByRole('tab', { name: 'C' }), { key: 'ArrowRight' });
    expect(screen.getByRole('tab', { name: 'A' })).toHaveFocus();
    fireEvent.keyDown(screen.getByRole('tab', { name: 'A' }), { key: 'ArrowLeft' });
    expect(screen.getByRole('tab', { name: 'C' })).toHaveFocus();
    fireEvent.keyDown(screen.getByRole('tab', { name: 'C' }), { key: 'Home' });
    expect(screen.getByRole('tab', { name: 'A' })).toHaveFocus();
  });
});

describe('Menu keyboard', () => {
  it('opens, moves focus, Esc closes and returns focus to trigger', () => {
    const sel = vi.fn();
    render(
      <Menu
        label="Actions"
        items={[
          { id: '1', label: 'One', onSelect: sel },
          { id: '2', label: 'Two', onSelect: sel },
        ]}
      />,
    );
    const trigger = screen.getByRole('button', { name: 'Actions' });
    trigger.focus();
    fireEvent.click(trigger);
    expect(screen.getByRole('menuitem', { name: 'One' })).toHaveFocus();
    fireEvent.keyDown(screen.getByRole('menuitem', { name: 'One' }), { key: 'ArrowDown' });
    expect(screen.getByRole('menuitem', { name: 'Two' })).toHaveFocus();
    fireEvent.keyDown(screen.getByRole('menuitem', { name: 'Two' }), { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(trigger).toHaveFocus();
  });
  it('selecting an item runs it and closes', () => {
    const sel = vi.fn();
    render(<Menu label="Actions" items={[{ id: '1', label: 'One', onSelect: sel }]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'One' }));
    expect(sel).toHaveBeenCalledOnce();
    expect(screen.queryByRole('menu')).toBeNull();
  });
});

describe('Menu disabled items', () => {
  it('keeps a disabled item focusable, shows and announces the reason, and does not run it', () => {
    const sel = vi.fn();
    render(
      <Menu
        label="More"
        icon="⋯"
        alignEnd
        items={[
          { id: 'a', label: 'Edit', onSelect: sel, disabledReason: 'Needs the engineer role' },
          { id: 'b', label: 'Open', onSelect: sel },
        ]}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    const edit = screen.getByRole('menuitem', { name: /Edit/ });
    expect(edit).toHaveFocus();
    expect(edit).toHaveAttribute('aria-disabled', 'true');
    expect(edit).toHaveAccessibleDescription('Needs the engineer role');
    expect(screen.getByText('Needs the engineer role')).toBeVisible();
    fireEvent.click(edit);
    expect(sel).not.toHaveBeenCalled();
    expect(screen.getByRole('menu')).toBeInTheDocument();
  });
});

describe('Dialog', () => {
  function H({ onClose }: { onClose: () => void }) {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button onClick={() => setOpen(true)}>Open</button>
        <Dialog
          open={open}
          title="Confirm"
          onClose={() => {
            setOpen(false);
            onClose();
          }}
        >
          <button>First</button>
          <button>Last</button>
        </Dialog>
      </>
    );
  }
  it('focuses first control, traps Tab both ways, Esc closes and restores focus', () => {
    const onClose = vi.fn();
    render(<H onClose={onClose} />);
    const opener = screen.getByRole('button', { name: 'Open' });
    opener.focus();
    fireEvent.click(opener);
    const dlg = screen.getByRole('dialog', { name: 'Confirm' });
    const first = screen.getByRole('button', { name: 'First' });
    const last = screen.getByRole('button', { name: 'Last' });
    expect(first).toHaveFocus();
    last.focus();
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(first).toHaveFocus();
    fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
    expect(last).toHaveFocus();
    fireEvent.keyDown(dlg, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(opener).toHaveFocus();
  });
  const openOne = () => {
    const onClose = vi.fn();
    render(<H onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    const box = screen.getByRole('dialog', { name: 'Confirm' });
    return { onClose, box, backdrop: box.parentElement! };
  };
  it('a single press on the background closes', () => {
    const { onClose, backdrop } = openOne();
    fireEvent.mouseDown(backdrop, { detail: 1 });
    expect(onClose).toHaveBeenCalledOnce();
  });
  it('the second press of a double-click on the background does not close', () => {
    const { onClose, backdrop } = openOne();
    fireEvent.mouseDown(backdrop, { detail: 2 });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
  it('a press inside the box never closes', () => {
    const { onClose, box } = openOne();
    for (const detail of [1, 2]) {
      fireEvent.mouseDown(box, { detail });
      fireEvent.mouseDown(screen.getByRole('button', { name: 'First' }), { detail });
    }
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('Tooltip, Field, Select', () => {
  it('Tooltip shows on focus and hides on Esc', () => {
    render(
      <Tooltip text="Help">
        <button>?</button>
      </Tooltip>,
    );
    const b = screen.getByRole('button', { name: '?' });
    fireEvent.focus(b);
    expect(screen.getByRole('tooltip')).toHaveTextContent('Help');
    fireEvent.keyDown(b, { key: 'Escape' });
    expect(screen.getByRole('tooltip', { hidden: true })).toHaveAttribute('hidden');
  });
  it('Field wires label, hint and error to the control', () => {
    render(
      <Field label="Name" hint="Required" error="Too short">
        <TextInput />
      </Field>,
    );
    const i = screen.getByLabelText('Name');
    expect(i).toHaveAttribute('aria-invalid', 'true');
    expect(i.getAttribute('aria-describedby')).toContain(screen.getByText('Required').id);
    expect(screen.getByRole('alert')).toHaveTextContent('Too short');
  });
  it('Select works inside Field', () => {
    render(
      <Field label="Role">
        <Select defaultValue="b">
          <option value="a">A</option>
          <option value="b">B</option>
        </Select>
      </Field>,
    );
    expect(screen.getByLabelText('Role')).toHaveValue('b');
  });
});
