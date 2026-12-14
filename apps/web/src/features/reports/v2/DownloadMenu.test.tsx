import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DownloadMenu } from './DownloadMenu';

describe('DownloadMenu', () => {
  it('offers only the formats the server lists: CSV alone', () => {
    render(<DownloadMenu formats={['csv']} busy={false} onPick={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Download' }));
    expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['CSV']);
  });

  it('lists PDF, Excel and CSV in that order and reports the pick', () => {
    const pick = vi.fn();
    render(<DownloadMenu formats={['csv', 'xlsx', 'pdf']} busy={false} onPick={pick} />);
    fireEvent.click(screen.getByRole('button', { name: 'Download' }));
    expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual([
      'PDF (A4)',
      'Excel (.xlsx)',
      'CSV',
    ]);
    fireEvent.click(screen.getByRole('menuitem', { name: 'PDF (A4)' }));
    expect(pick).toHaveBeenCalledWith('pdf');
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('shows nothing when the server offers no format', () => {
    render(<DownloadMenu formats={[]} busy={false} onPick={() => {}} />);
    expect(screen.queryByRole('button', { name: 'Download' })).toBeNull();
  });
});
