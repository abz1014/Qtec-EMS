import { useEffect, useId, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { HScroll } from './HScroll';

export interface TabItem {
  id: string;
  label: string;
  content: ReactNode;
}

export interface TabsProps {
  tabs: TabItem[];
  value: string;
  onChange: (id: string) => void;
  'aria-label': string;
}

/** Roving tabindex; Left/Right/Home/End move and activate. */
export function Tabs({ tabs, value, onChange, ...rest }: TabsProps) {
  const base = useId();
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const go = (i: number) => {
    const n = (i + tabs.length) % tabs.length;
    onChange(tabs[n]!.id);
    refs.current[n]?.focus();
  };
  const onKey = (e: KeyboardEvent, i: number) => {
    const map: Record<string, number | undefined> = {
      ArrowRight: i + 1,
      ArrowLeft: i - 1,
      Home: 0,
      End: tabs.length - 1,
    };
    const t = map[e.key];
    if (t !== undefined) {
      e.preventDefault();
      go(t);
    }
  };
  const active = tabs.find((t) => t.id === value) ?? tabs[0]!;
  // On a phone the bar scrolls: bring the active tab into view (horizontally only, never the page).
  useEffect(() => {
    const el = refs.current[tabs.findIndex((t) => t.id === active.id)];
    const bar = el?.parentElement;
    if (!el || !bar) return;
    const left = el.offsetLeft - (bar.clientWidth - el.offsetWidth) / 2;
    if (bar.scrollWidth > bar.clientWidth) bar.scrollLeft = Math.max(0, left);
  }, [active.id, tabs]);
  return (
    <div>
      <HScroll
        ground="ground"
        role="tablist"
        aria-label={rest['aria-label']}
        className="q-tabbar"
      >
        {tabs.map((t, i) => (
          <button
            key={t.id}
            ref={(el) => (refs.current[i] = el)}
            id={`${base}-t-${t.id}`}
            role="tab"
            type="button"
            className="q-tab"
            aria-selected={t.id === active.id}
            aria-controls={`${base}-p-${t.id}`}
            tabIndex={t.id === active.id ? 0 : -1}
            onClick={() => onChange(t.id)}
            onKeyDown={(e) => onKey(e, i)}
          >
            {t.label}
          </button>
        ))}
      </HScroll>
      <div role="tabpanel" id={`${base}-p-${active.id}`} aria-labelledby={`${base}-t-${active.id}`}>
        {active.content}
      </div>
    </div>
  );
}
