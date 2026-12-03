import { render, screen } from '@testing-library/react';
import { setupUser } from '../hierarchy/testUser';
import { describe, expect, it, vi } from 'vitest';
import { LibraryPanel } from './LibraryPanel';

describe('LibraryPanel', () => {
  it('collapses empty Shared and My sections to one line each', () => {
    render(<LibraryPanel />);
    expect(screen.queryByRole('heading', { name: 'Shared' })).not.toBeInTheDocument();
    expect(screen.getByText('Shared').parentElement).toHaveTextContent('Shared none yet');
    expect(screen.getByText('My').parentElement).toHaveTextContent('My none yet');
  });
  it('lists, filters and selects entries', async () => {
    const user = setupUser();
    const onSelect = vi.fn();
    render(
      <LibraryPanel
        shared={[{ id: '1', name: 'Plant Summary' }]}
        mine={[{ id: '2', name: 'Night shift', folder: 'Ops' }]}
        selectedId="2"
        onSelect={onSelect}
      />,
    );
    expect(screen.getByRole('button', { name: /Night shift/ })).toHaveAttribute(
      'aria-current',
      'true',
    );
    user.click(screen.getByRole('button', { name: 'Plant Summary' }));
    expect(onSelect).toHaveBeenCalledWith({ id: '1', name: 'Plant Summary' });
    user.type(screen.getByRole('searchbox'), 'night');
    expect(screen.queryByRole('button', { name: 'Plant Summary' })).toBeNull();
  });
  it('gates Add with a reason', () => {
    const onAdd = vi.fn();
    render(<LibraryPanel onAdd={onAdd} addDisabledReason="Engineers only" />);
    expect(screen.getByRole('button', { name: /New dashboard/ })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
  });
});
