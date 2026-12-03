import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { GadgetFrame, EDIT_DISABLED_REASON, type GadgetFrameProps } from './GadgetFrame';

function frame(over: Partial<GadgetFrameProps> = {}) {
  return render(
    <GadgetFrame
      title="Energy"
      unit="kWh"
      periodLabel="Today over yesterday"
      subtitle="Today 00:00–16:25 · Asia/Karachi"
      status={{ state: 'ready' }}
      onExportCsv={() => {}}
      {...over}
    >
      {(size) => <div data-testid="body">{size}</div>}
    </GadgetFrame>,
  );
}

describe('GadgetFrame chrome', () => {
  it('shows the title with its unit, the period pill and the PKT subtitle', () => {
    frame();
    expect(screen.getByRole('heading', { name: /Energy/ })).toHaveTextContent('kWh');
    expect(screen.getByText('Today over yesterday')).toBeInTheDocument();
    expect(screen.getByText('Today 00:00–16:25 · Asia/Karachi')).toBeInTheDocument();
    expect(screen.getByTestId('body')).toHaveTextContent('normal');
  });

  it('maximize opens a dialog, moves focus inside, traps it, and restores focus on Esc', () => {
    frame();
    const opener = screen.getByRole('button', { name: 'Maximize Energy' });
    opener.focus();
    fireEvent.click(opener);
    const dialog = screen.getByRole('dialog', { name: 'Energy' });
    expect(dialog).toBeInTheDocument();
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    expect(screen.getAllByTestId('body').map((e) => e.textContent)).toEqual(['normal', 'large']);
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(opener).toHaveFocus();
  });

  it('the Close button dismisses the dialog', () => {
    frame();
    fireEvent.click(screen.getByRole('button', { name: 'Maximize Energy' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('menu Maximize opens the dialog and focus returns to the menu trigger afterwards', () => {
    frame();
    fireEvent.click(screen.getByRole('button', { name: 'Energy actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Maximize' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.getByRole('button', { name: 'Energy actions' })).toHaveFocus();
  });

  it('Edit is disabled with a reason until the editor exists', () => {
    frame();
    fireEvent.click(screen.getByRole('button', { name: 'Energy actions' }));
    const edit = screen.getByRole('menuitem', { name: /Edit/ });
    expect(edit).toHaveAttribute('aria-disabled', 'true');
    expect(edit).toHaveAccessibleDescription(EDIT_DISABLED_REASON);
    fireEvent.click(edit);
    expect(screen.getByRole('menu')).toBeInTheDocument(); // not activated, menu stays open
  });

  it('Export CSV runs the handler and closes the menu', () => {
    const onExportCsv = vi.fn();
    frame({ onExportCsv });
    fireEvent.click(screen.getByRole('button', { name: 'Energy actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Export CSV' }));
    expect(onExportCsv).toHaveBeenCalledOnce();
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('Export CSV is disabled while there is nothing to export', () => {
    const onExportCsv = vi.fn();
    frame({ status: { state: 'empty', reason: 'No readings in this period' }, onExportCsv });
    fireEvent.click(screen.getByRole('button', { name: 'Energy actions' }));
    const item = screen.getByRole('menuitem', { name: /Export CSV/ });
    expect(item).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(item);
    expect(onExportCsv).not.toHaveBeenCalled();
  });
});

describe('GadgetFrame period dropdown and freshness', () => {
  it('the period is a real dropdown that reports the choice', () => {
    const onChange = vi.fn();
    frame({ period: { value: 'today_over_yesterday', onChange } });
    const select = screen.getByRole('combobox', { name: 'Period for Energy' });
    expect(select).toHaveValue('today_over_yesterday');
    expect(screen.getAllByRole('option').length).toBeGreaterThanOrEqual(7);
    fireEvent.change(select, { target: { value: 'last_7d' } });
    expect(onChange).toHaveBeenCalledWith('last_7d');
  });

  it('without a period control the pill is a plain label; "Updated" shows with seconds when ready', () => {
    frame({ updatedAt: Date.parse('2026-12-03T06:17:03Z') });
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.getByText('Updated 11:17:03')).toBeInTheDocument();
  });
});

describe('GadgetFrame states', () => {
  it('loading shows a busy skeleton and no body', () => {
    frame({ status: { state: 'loading' } });
    expect(screen.getByLabelText('Loading')).toHaveAttribute('aria-busy', 'true');
    expect(screen.queryByTestId('body')).toBeNull();
  });

  it('empty explains why there is no data', () => {
    frame({ status: { state: 'empty', reason: 'No readings in this period' } });
    expect(screen.getByText('No data')).toBeInTheDocument();
    expect(screen.getByText('No readings in this period')).toBeInTheDocument();
  });

  it('error shows the message and a retry', () => {
    const retry = vi.fn();
    frame({ status: { state: 'error', message: 'HTTP 500', retry } });
    expect(screen.getByRole('alert')).toHaveTextContent('HTTP 500');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(retry).toHaveBeenCalledOnce();
  });
});
