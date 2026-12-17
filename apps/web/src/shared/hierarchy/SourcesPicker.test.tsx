import { useState } from 'react';
import { render, screen } from '@testing-library/react';
import { setupUser } from './testUser';
import { describe, expect, it } from 'vitest';
import { SourcesPickerView } from './SourcesPicker';
import { testHierarchy } from './fixtures';

function Harness({ initial = [] as string[] }) {
  const [v, setV] = useState<string[]>(initial);
  return <SourcesPickerView hierarchy={testHierarchy()} value={v} onChange={setV} />;
}
const item = (name: string) => screen.getByRole('treeitem', { name: new RegExp(`^${name}$`) });
const focusFirst = (user: ReturnType<typeof setupUser>) => {
  user.tab(); // search box
  user.tab(); // tree
};

describe('SourcesPicker tree keyboard (WAI-ARIA tree)', () => {
  it('has tree semantics with levels and a single tab stop', async () => {
    render(<Harness />);
    const tree = screen.getByRole('tree', { name: 'Sources' });
    expect(tree).toHaveAttribute('aria-multiselectable', 'true');
    expect(item('Plant')).toHaveAttribute('aria-level', '1');
    expect(item('Plant')).toHaveAttribute('aria-expanded', 'true');
    expect(item('Meter One')).toHaveAttribute('aria-level', '4');
    expect(item('Meter One')).not.toHaveAttribute('aria-expanded');
    expect(tree.querySelectorAll('[role="treeitem"][tabindex="0"]')).toHaveLength(1);
  });

  it('Down/Up move focus through visible items; Home/End jump', async () => {
    const user = setupUser();
    render(<Harness />);
    focusFirst(user);
    expect(item('Plant')).toHaveFocus();
    user.keyboard('{ArrowDown}');
    expect(item('Main Total')).toHaveFocus();
    user.keyboard('{ArrowDown}');
    expect(item('Alpha')).toHaveFocus();
    user.keyboard('{ArrowUp}');
    expect(item('Main Total')).toHaveFocus();
    user.keyboard('{End}');
    expect(item('Retired')).toHaveFocus();
    user.keyboard('{Home}');
    expect(item('Plant')).toHaveFocus();
  });

  it('Right expands, then moves to first child; Left collapses, then moves to parent', async () => {
    const user = setupUser();
    render(<Harness />);
    focusFirst(user);
    user.keyboard('{ArrowDown}{ArrowDown}'); // Alpha (expanded)
    user.keyboard('{ArrowLeft}');
    expect(item('Alpha')).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('treeitem', { name: /^Feeder One$/ })).toBeNull();
    user.keyboard('{ArrowRight}');
    expect(item('Alpha')).toHaveAttribute('aria-expanded', 'true');
    user.keyboard('{ArrowRight}');
    expect(item('Feeder One')).toHaveFocus();
    user.keyboard('{ArrowLeft}{ArrowLeft}'); // collapse feeder, then parent
    expect(item('Feeder One')).toHaveAttribute('aria-expanded', 'false');
    expect(item('Alpha')).toHaveFocus();
  });

  it('Right on a leaf does nothing; Left on a leaf moves to parent', async () => {
    const user = setupUser();
    render(<Harness />);
    focusFirst(user);
    user.keyboard('{ArrowDown}'); // Main (leaf)
    user.keyboard('{ArrowRight}');
    expect(item('Main Total')).toHaveFocus();
    user.keyboard('{ArrowLeft}');
    expect(item('Plant')).toHaveFocus();
  });

  it('Space and Enter toggle aria-selected (multi-select)', async () => {
    const user = setupUser();
    render(<Harness />);
    focusFirst(user);
    user.keyboard('{ArrowDown}{ArrowDown} ');
    expect(item('Alpha')).toHaveAttribute('aria-selected', 'true');
    user.keyboard('{ArrowDown}{Enter}');
    expect(item('Feeder One')).toHaveAttribute('aria-selected', 'true');
    expect(item('Alpha')).toHaveAttribute('aria-selected', 'true');
    user.keyboard('{Enter}');
    expect(item('Feeder One')).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByText('1 selected')).toBeInTheDocument();
  });

  it('type-ahead jumps to the next item starting with the typed text', async () => {
    const user = setupUser();
    render(<Harness />);
    focusFirst(user);
    user.keyboard('b');
    expect(item('Beta')).toHaveFocus();
    user.keyboard('{Home}');
    user.keyboard('sp');
    expect(item('Spare Meter')).toHaveFocus();
  });

  it('* expands all siblings at the level', async () => {
    const user = setupUser();
    render(<Harness />);
    focusFirst(user);
    user.keyboard('{End}'); // Retired group (collapsed by default)
    expect(item('Retired')).toHaveAttribute('aria-expanded', 'false');
    user.keyboard('*');
    expect(item('Retired')).toHaveAttribute('aria-expanded', 'true');
  });

  it('shows Unassigned and Retired groups; group headers are not selectable', async () => {
    render(<Harness />);
    expect(item('Unassigned')).not.toHaveAttribute('aria-selected');
    expect(item('Spare Meter')).toBeInTheDocument();
    expect(screen.getAllByText('Retired').length).toBeGreaterThan(0);
  });

  it('search filters, auto-expands and ArrowDown moves into the tree', async () => {
    const user = setupUser();
    render(<Harness />);
    user.type(screen.getByRole('searchbox'), 'beta one');
    expect(screen.queryByRole('treeitem', { name: /^Alpha$/ })).toBeNull();
    expect(item('Beta One')).toBeInTheDocument();
    user.keyboard('{ArrowDown}');
    expect(item('Plant')).toHaveFocus();
    user.clear(screen.getByRole('searchbox'));
    user.type(screen.getByRole('searchbox'), 'zzz');
    expect(screen.getByText('No matches')).toBeInTheDocument();
  });

  it('click selects and Clear empties the selection', async () => {
    const user = setupUser();
    render(<Harness />);
    user.click(item('Meter Two'));
    expect(item('Meter Two')).toHaveAttribute('aria-selected', 'true');
    user.click(screen.getByRole('button', { name: 'Clear' }));
    expect(item('Meter Two')).toHaveAttribute('aria-selected', 'false');
  });
});

describe('SourcesPicker health dots', () => {
  it('each dot has a visible tooltip with the state text', () => {
    render(
      <SourcesPickerView
        hierarchy={testHierarchy()}
        value={[]}
        onChange={() => {}}
        status={(it) =>
          it.kind === 'meter' ? { tone: 'stale', label: 'Stale: no reading for 5 min' } : null
        }
      />,
    );
    const dots = document.querySelectorAll('.q-tree-health[title]');
    expect(dots.length).toBeGreaterThan(0);
    expect(dots[0]!.getAttribute('title')).toBe('Stale: no reading for 5 min');
  });
});
