import { cloneElement, useId, useState, type ReactElement } from 'react';

export interface DisabledReasonProps {
  /** Why the control is disabled. When empty/undefined the control is left untouched. */
  reason?: string | null;
  /**
   * Render the same wrapper and tooltip nodes even without a reason, so the control keeps its place in the tree
   * (and its focus) when a reason appears or goes. Without it, no reason means the bare control.
   */
  keepWrapper?: boolean;
  children: ReactElement<{
    disabled?: boolean;
    'aria-disabled'?: boolean;
    'aria-describedby'?: string;
    onClick?: (e: unknown) => void;
  }>;
}

/**
 * Wraps a control and, when a reason is given, disables it (aria-disabled so it stays focusable)
 * and explains why on hover and keyboard focus via aria-describedby.
 */
export function DisabledReason({ reason, keepWrapper = false, children }: DisabledReasonProps) {
  const id = useId();
  const [open, setOpen] = useState(false);
  if (!reason && !keepWrapper) return children;
  const control = reason
    ? cloneElement(children, {
        'aria-disabled': true,
        'aria-describedby': id,
        onClick: (e: unknown) => (e as Event).preventDefault?.(),
      })
    : children;
  return (
    <span
      className="q-wrap"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={() => setOpen(false)}
    >
      {control}
      <span id={id} role="tooltip" className="q-tip" hidden={!open || !reason}>
        {reason}
      </span>
    </span>
  );
}
