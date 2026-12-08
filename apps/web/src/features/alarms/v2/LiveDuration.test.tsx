import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LiveDuration } from './LiveDuration';

const START = Date.parse('2026-12-08T13:42:24Z');

describe('LiveDuration (X3Q-P1-07)', () => {
  beforeEach(() => vi.useFakeTimers({ now: START + 13_000 }));
  afterEach(() => vi.useRealTimers());

  it('an active alarm keeps counting without a new `now` from its parent', () => {
    const a = { state: 'active', startedAt: '2026-12-08T13:42:24Z', clearedAt: null } as const;
    render(<LiveDuration alarm={a} now={Date.now()} />);
    expect(screen.getByText('ongoing 13 s')).toBeInTheDocument();
    act(() => void vi.advanceTimersByTime(25_000));
    expect(screen.getByText('ongoing 38 s')).toBeInTheDocument();
  });

  it('a cleared alarm does not change', () => {
    const a = {
      state: 'cleared',
      startedAt: '2026-12-08T13:42:24Z',
      clearedAt: '2026-12-08T13:43:24Z',
      durationS: 60,
    } as const;
    render(<LiveDuration alarm={a} now={Date.now()} />);
    act(() => void vi.advanceTimersByTime(30_000));
    expect(screen.getByText('1 min')).toBeInTheDocument();
  });
});
