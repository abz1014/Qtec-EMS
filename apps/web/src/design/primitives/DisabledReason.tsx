import { cloneElement, useId, useState, type ReactElement } from 'react';

export interface DisabledReasonProps {
  /** Why the control is disabled. When empty/undefined the control is left untouched. */
  reason?: string | null;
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
export function DisabledReason({ reason, children }: DisabledReasonProps) {
  const id = useId();
  const [open, setOpen] = useState(false);
  if (!reason) return children;
  const control = cloneElement(children, {
    'aria-disabled': true,
    'aria-describedby': id,
    onClick: (e: unknown) => (e as Event).preventDefault?.(),
  });
  return (
    <span
      className="q-wrap"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={() => setOpen(false)}
    >
      {control}
      <span id={id} role="tooltip" className="q-tip" hidden={!open}>
        {reason}
      </span>
    </span>
  );
}
