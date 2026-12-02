import { cloneElement, useId, useState, type ReactElement } from 'react';

export interface TooltipProps {
  text: string;
  children: ReactElement<{ 'aria-describedby'?: string }>;
}

/** Shows on hover and focus; Esc dismisses. The trigger is described by the tip. */
export function Tooltip({ text, children }: TooltipProps) {
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <span
      className="q-wrap"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={() => setOpen(false)}
      onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}
    >
      {cloneElement(children, { 'aria-describedby': id })}
      <span id={id} role="tooltip" className="q-tip" hidden={!open}>
        {text}
      </span>
    </span>
  );
}
