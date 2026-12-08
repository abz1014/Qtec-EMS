import { forwardRef, type ButtonHTMLAttributes } from 'react';
import { DisabledReason } from './DisabledReason';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'default' | 'primary' | 'ghost' | 'danger';
  size?: 'md' | 'sm';
  /** Disables the button and explains why on hover/focus. */
  disabledReason?: string;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'default', size = 'md', disabledReason, className = '', type = 'button', ...rest },
  ref,
) {
  const cls =
    `q-btn ${variant === 'default' ? '' : variant} ${size === 'sm' ? 'sm' : ''} ${className}`
      .replace(/\s+/g, ' ')
      .trim();
  const btn = <button ref={ref} type={type} className={cls} {...rest} />;
  return disabledReason ? <DisabledReason reason={disabledReason}>{btn}</DisabledReason> : btn;
});
