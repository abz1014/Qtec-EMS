import { render, screen } from '@testing-library/react';
import { setupUser } from '../hierarchy/testUser';
import { describe, expect, it, vi } from 'vitest';
import { LibraryPanel } from './LibraryPanel';

describe('LibraryPanel', () => {
  it('shows empty states for Shared and My', () => {
    render(<LibraryPanel />);
    expect(screen.getByRole('heading', { name: 'Shared' })).toBeInTheDocument();
    expect(screen.getByText(/Nothing shared yet/)).toBeInTheDocument();
    expect(screen.getByText(/no saved items yet/)).toBeInTheDocument();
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
