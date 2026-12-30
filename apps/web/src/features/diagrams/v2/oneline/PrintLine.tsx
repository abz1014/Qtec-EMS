import { useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { barClock } from '@/app/shell/clock';
import { useActiveSite } from '@/shared/site';
import './printLine.css';

/**
 * On paper only, where the top bar is left off: the plant's name and the time of printing, in the top bar's words.
 * The time is taken at `beforeprint`; a browser that does not say so gets the time of the latest drawing.
 */
export function PrintLine() {
  const name = useActiveSite().site?.name;
  const [printedAt, setPrintedAt] = useState<number | null>(null);
  useEffect(() => {
    // drawn at once: the page is laid out for the paper as soon as this event returns
    const before = () => flushSync(() => setPrintedAt(Date.now()));
    const after = () => setPrintedAt(null);
    window.addEventListener('beforeprint', before);
    window.addEventListener('afterprint', after);
    return () => {
      window.removeEventListener('beforeprint', before);
      window.removeEventListener('afterprint', after);
    };
  }, []);
  return (
    <p className="dg-printline">
      {name && <span className="dg-printline-site">{name}</span>}
      <span className="dg-printline-time">{barClock(printedAt ?? Date.now())}</span>
    </p>
  );
}
