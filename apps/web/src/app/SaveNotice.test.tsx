import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { closeSaveNotice, reportSaveFailure } from '@/shared/lib/saveNotice';
import { SaveNotice } from './SaveNotice';

const auth = vi.hoisted(() => ({ id: 'u1' as string | null }));
vi.mock('./auth', () => ({
  useMaybeAuth: () => ({ me: auth.id === null ? null : { user: { id: auth.id } } }),
}));

beforeEach(() => {
  auth.id = 'u1';
  closeSaveNotice();
});
const report = (userId: string, text: string) => act(() => reportSaveFailure(userId, text));

describe('SaveNotice', () => {
  it('shows nothing until a Save failure is reported', () => {
    render(<SaveNotice />);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('is an alert that is not printed and stays until "Close message"', () => {
    render(<SaveNotice />);
    report('u1', '"A" could not be saved.');
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('"A" could not be saved.');
    expect(alert).toHaveClass('q-noprint', 'fixed');
    fireEvent.click(screen.getByRole('button', { name: 'Close message' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a newer message replaces the old one', () => {
    render(<SaveNotice />);
    report('u1', 'first');
    report('u1', 'second');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getByRole('alert')).toHaveTextContent('second');
    expect(screen.queryByText('first')).toBeNull();
  });

  it('is shown only to the user who saved', () => {
    const view = render(<SaveNotice />);
    report('u1', 'mine');
    for (const other of ['u2', null]) {
      auth.id = other;
      view.rerender(<SaveNotice />);
      expect(screen.queryByRole('alert')).toBeNull();
    }
    auth.id = 'u1';
    view.rerender(<SaveNotice />);
    expect(screen.getByRole('alert')).toHaveTextContent('mine');
  });
});
