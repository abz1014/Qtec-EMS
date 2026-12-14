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

describe('DownloadMenu keyboard', () => {
  const open = () => {
    render(
      <>
        <DownloadMenu formats={['pdf', 'xlsx', 'csv']} busy={false} onPick={() => {}} />
        <button type="button">Elsewhere</button>
      </>,
    );
    const b = screen.getByRole('button', { name: 'Download' });
    fireEvent.click(b);
    return b;
  };

  it('moves focus to the first item and walks with the arrows, Home and End', () => {
    open();
    const items = screen.getAllByRole('menuitem');
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(items[0]!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items[1]);
    fireEvent.keyDown(items[1]!, { key: 'End' });
    expect(document.activeElement).toBe(items[2]);
    fireEvent.keyDown(items[2]!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(items[0]!, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(items[2]);
    fireEvent.keyDown(items[2]!, { key: 'Home' });
    expect(document.activeElement).toBe(items[0]);
  });

  it('Escape closes the menu and returns focus to the Download button', () => {
    const b = open();
    fireEvent.keyDown(screen.getAllByRole('menuitem')[1]!, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(b);
  });

  it('Tab away closes the menu', () => {
    open();
    const other = screen.getByRole('button', { name: 'Elsewhere' });
    fireEvent.blur(screen.getAllByRole('menuitem')[0]!, { relatedTarget: other });
    expect(screen.queryByRole('menu')).toBeNull();
  });
});
