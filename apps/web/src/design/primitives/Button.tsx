import { forwardRef, type ButtonHTMLAttributes } from 'react';
import { DisabledReason } from './DisabledReason';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'default' | 'primary' | 'ghost' | 'danger';
  size?: 'md' | 'sm';
  /** Disables the button and explains why on hover/focus. */
  disabledReason?: string;
  /**
   * Always render the wrapper that explains a disabled state, even with no reason, so the button is not remounted
   * (and keeps focus) when a reason appears or goes. Use it on a button that is focused while it becomes busy.
   */
  stableTree?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = 'default',
    size = 'md',
    disabledReason,
    stableTree = false,
    className = '',
    type = 'button',
    ...rest
  },
  ref,
) {
  const cls =
    `q-btn ${variant === 'default' ? '' : variant} ${size === 'sm' ? 'sm' : ''} ${className}`
      .replace(/\s+/g, ' ')
      .trim();
  const btn = <button ref={ref} type={type} className={cls} {...rest} />;
  return disabledReason || stableTree ? (
    <DisabledReason reason={disabledReason} keepWrapper={stableTree}>
      {btn}
    </DisabledReason>
  ) : (
    btn
  );
});
