import { useEffect, useRef, useState, type HTMLAttributes, type ReactNode } from 'react';

export interface HScrollProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  children: ReactNode;
  /** Classes for the outer (fade-bearing) wrapper. */
  wrapClassName?: string;
  /** Class for the colour the edge fades blend into (default: panel surface). */
  ground?: 'surface' | 'ground';
}

/**
 * Horizontal scroller with a visible affordance: an edge fade appears on each side that has more
 * content, so a clipped column or tab reads as "swipe for more" instead of as cut-off text.
 */
export function HScroll({
  children,
  wrapClassName = '',
  ground = 'surface',
  className = '',
  ...rest
}: HScrollProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState({ left: false, right: false });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => {
      const left = el.scrollLeft > 2;
      const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
      setMore((m) => (m.left === left && m.right === right ? m : { left, right }));
    };
    update();
    el.addEventListener('scroll', update, { passive: true });
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    ro?.observe(el);
    if (el.firstElementChild) ro?.observe(el.firstElementChild);
    return () => {
      el.removeEventListener('scroll', update);
      ro?.disconnect();
    };
  }, []);
  return (
    <div
      className={`q-hscroll ${ground === 'ground' ? 'on-ground' : ''} ${wrapClassName}`}
      data-more-left={more.left || undefined}
      data-more-right={more.right || undefined}
    >
      <div ref={ref} className={`q-hscroll-body ${className}`} {...rest}>
        {children}
      </div>
    </div>
  );
}
