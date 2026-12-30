import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { barClock } from '@/app/shell/clock';
import { PrintLine } from './PrintLine';

const q = vi.hoisted(() => ({ site: undefined as { name: string } | undefined }));
vi.mock('@/shared/site', () => ({ useActiveSite: () => ({ site: q.site }) }));

const at = (iso: string) => new Date(iso).getTime();

describe('the printed line of the one-line page', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: at('2026-12-15T07:45:00+05:00') });
    q.site = { name: 'Plant A' };
  });
  afterEach(() => vi.useRealTimers());

  it('says the plant and the time in the words of the top bar', () => {
    const { container } = render(<PrintLine />);
    expect(container.querySelector('.dg-printline-site')!.textContent).toBe('Plant A');
    expect(container.querySelector('.dg-printline-time')!.textContent).toBe(barClock(Date.now()));
  });

  it('takes the time of printing, not the time it was drawn', () => {
    const { container } = render(<PrintLine />);
    vi.setSystemTime(at('2026-12-15T13:05:00+05:00'));
    act(() => void window.dispatchEvent(new Event('beforeprint')));
    expect(container.textContent).toContain('13:05:00 PKT');
  });

  it('shows only the time when no plant name is known', () => {
    q.site = undefined;
    const { container } = render(<PrintLine />);
    expect(container.querySelector('.dg-printline-site')).toBeNull();
    expect(container.textContent).toBe(barClock(Date.now()));
  });
});
